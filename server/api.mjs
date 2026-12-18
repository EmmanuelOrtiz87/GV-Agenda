/**
 * kairos-agenda — server/api.mjs
 *
 * Router /api/* . JSON in/out. Validación server-side (D-13). Audit log en cada
 * mutation. Estilo VerifyResult: nunca throw hacia el cliente.
 */
import { createReadStream, existsSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import {
  getDb, writeAudit, undoLast, getSettings, setSetting, nowIso, todayIso, AUDIT_ENTITIES,
  linkedReminders, repairLinkedReminders, LINK_PARENTS,
} from './db.mjs';
import { calendarDates, planMove, readMoves } from '../public/js/core/occurrences.mjs';
import { generateVapidKeys, sendNotification } from './web-push.mjs';
import { buildWaMessage, sendWhatsApp, validateWaConfig } from './wa-reminders.mjs';
import {
  validateContact, validateEvent, validateNote, validateReminder, validateCalculation,
  validateStatus, validateSettings, validateWorkHours, normalizePhone, isOutOfHours,
} from './validate.mjs';
import { evaluate, formatResult } from './calc.mjs';
import { matchSearch } from '../public/js/core/search.mjs';
import {
  MAX_ATTACHMENTS_PER_ENTITY, storeFile, removeFile, safeFilename,
} from './attachments.mjs';

/** Evalúa una expresión sin guardarla (para el display de la calculadora). */
export function evaluateOnly(body, res) {
  const r = evaluate(body?.expression);
  if (!r.ok) return fail(res, 400, 'validation', { errors: { expression: r.error } });
  json(res, 200, { result: formatResult(r.value) });
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function json(res, status, body) {
  const buf = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': buf.length,
  });
  res.end(buf);
}

function fail(res, status, error, extra = {}) {
  json(res, status, { error, ...extra });
}

export async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 2 * 1024 * 1024) return { ok: false, body: null };
    chunks.push(chunk);
  }
  if (!chunks.length) return { ok: true, body: {} };
  try {
    return { ok: true, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  } catch {
    return { ok: false, body: null };
  }
}

const ENTITY_META = {
  contacts: 'contact',
  events: 'event',
  notes: 'note',
  reminders: 'reminder',
  calculations: 'calculation',
};
const ATTACHABLE = { note: 'notes', reminder: 'reminders' };

// ── Sincronía padre ↔ recordatorio (D-SYNC-01) ───────────────────────────────
// El recordatorio derivado vive y muere con su entidad. El estado del PADRE
// manda sobre el vínculo (mapeo abajo); el archivado es bidireccional en el par.
// Los snapshots viajan en el audit para que un solo "Deshacer" revierta todo.
const REMINDER_STATUS_CASCADE = {
  event: { cancelado: 'cancelado', completado: 'resuelto', pendiente: 'activo' },
  note: { cancelada: 'cancelado', resuelta: 'resuelto', activa: 'activo' },
};

export class Api {
  /** D-32: business_id opcional — null = entidad de la vista General. */
  bizId(body) {
    return body.business_id ? Number(body.business_id) : null;
  }

  constructor(dbPath) {
    this.db = getDb(dbPath);
    this.uploadsDir = join(dirname(dbPath), 'uploads');
  }

  businessByKey(key) {
    if (!key || key === 'general') return null;
    return this.db.prepare('SELECT * FROM businesses WHERE key = ?').get(String(key)) || null;
  }

  settings() {
    return getSettings(this.db);
  }

  actor(body) {
    const s = this.settings();
    const v = String(body?.actor ?? '').trim()
      || String(s.active_operator ?? '').trim()
      || String(s.operator_name ?? '').trim()
      || 'Usuario'; // genérico cuando no hay operadores cargados (D-20, no bloqueante)
    return v.slice(0, 60);
  }

  // ── Bootstrap / health ─────────────────────────────────────────────────────

  bootstrap(res) {
    const businesses = this.db.prepare('SELECT * FROM businesses ORDER BY id').all();
    const today = todayIso();
    const counts = {
      contacts: this.db.prepare('SELECT business_id, COUNT(*) AS n FROM contacts GROUP BY business_id').all(),
      eventsWeek: this.db
        .prepare("SELECT business_id, COUNT(*) AS n FROM events WHERE date >= ? AND date <= date(?, '+6 days') AND status != 'cancelado' GROUP BY business_id")
        .all(today, today),
      pendingReminders: this.db
        .prepare("SELECT business_id, COUNT(*) AS n FROM reminders WHERE status = 'activo' AND due_date IS NOT NULL AND due_date <= ? GROUP BY business_id")
        .all(today),
      activeNotes: this.db.prepare("SELECT business_id, COUNT(*) AS n FROM notes WHERE status = 'activa' GROUP BY business_id").all(),
    };
    json(res, 200, { businesses, settings: this.settings(), today, counts });
  }

  health(res) {
    // ok = server vivo y DB consultable (una DB recién instalada con 0 negocios es
    // SANA). Reportar el conteo aparte: si ok dependiera de `businesses > 0`, el
    // cliente con DB vacía caería a modo local y vería todo vacío (bug 2026-10-06,
    // homologado desde kairos-agenda).
    const r = this.db.prepare('SELECT COUNT(*) AS n FROM businesses').get();
    json(res, 200, { ok: true, db: 'ok', businesses: r.n, ts: nowIso() });
  }

  // ── Web Push (RF-56) ──────────────────────────────────────────────────────

  /** Clave pública VAPID para el navegador (auto-generada y persistida al primer pedido). */
  pushVapid(res) {
    const s = this.settings();
    if (!s.push_vapid_key) {
      const keys = generateVapidKeys();
      setSetting(this.db, 'push_vapid_key', keys.publicKey);
      setSetting(this.db, 'push_vapid_private', keys.privateKey);
      return json(res, 200, { publicKey: keys.publicKey });
    }
    return json(res, 200, { publicKey: s.push_vapid_key });
  }

  pushSubscribe(body, res) {
    const sub = body?.subscription;
    if (!sub?.endpoint || !sub?.keys?.p256dh || !sub?.keys?.auth) {
      return fail(res, 400, 'invalid_subscription', { message: 'Suscripción push incompleta.' });
    }
    const subs = JSON.parse(this.settings().push_subscriptions || '[]');
    if (!subs.some((x) => x.endpoint === sub.endpoint)) subs.push(sub);
    setSetting(this.db, 'push_subscriptions', JSON.stringify(subs));
    return json(res, 200, { subscribed: true, total: subs.length });
  }

  pushUnsubscribe(body, res) {
    const endpoint = body?.endpoint;
    const subs = JSON.parse(this.settings().push_subscriptions || '[]')
      .filter((s) => s.endpoint !== endpoint);
    setSetting(this.db, 'push_subscriptions', JSON.stringify(subs));
    return json(res, 200, { unsubscribed: true, total: subs.length });
  }

  /**
   * Dispara push de recordatorios vencidos/vigentes de hoy (scheduler cada 60 s en
   * server.mjs). Marca last_fired_at para no repetir en el día; limpia suscripciones
   * muertas (404/410 del push service). Sin VAPID o sin suscripciones → no-op.
   */
  async dueReminderPush() {
    const s = this.settings();
    if (!s.push_vapid_key || !s.push_vapid_private) return { sent: 0, reason: 'no-vapid' };
    const subs = JSON.parse(s.push_subscriptions || '[]');
    if (!subs.length) return { sent: 0, reason: 'no-subscriptions' };
    const today = todayIso();
    const due = this.db
      .prepare(`SELECT * FROM reminders WHERE due_date IS NOT NULL AND due_date <= ? AND status = 'activo'
                AND archived = 0 AND (last_fired_at IS NULL OR last_fired_at < ?)`)
      .all(today, today);
    if (!due.length) return { sent: 0, due: 0 };

    let sent = 0;
    const dead = [];
    for (const r of due) {
      for (const sub of subs) {
        try {
          const out = await sendNotification(
            sub.endpoint, sub.keys,
            JSON.stringify({ title: 'GV Agenda — recordatorio', body: r.text, url: '/#/recordatorios' }),
            { publicKey: s.push_vapid_key, privateKey: s.push_vapid_private },
          );
          if (out.status === 404 || out.status === 410) dead.push(sub.endpoint);
          else if (out.ok) sent++;
        } catch { /* red/push service: reintenta el próximo ciclo */ }
      }
    }
    const alive = subs.filter((x) => !dead.includes(x.endpoint));
    if (alive.length !== subs.length) setSetting(this.db, 'push_subscriptions', JSON.stringify(alive));
    const now = nowIso();
    for (const r of due) {
      this.db.prepare('UPDATE reminders SET last_fired_at = ? WHERE id = ?').run(now, r.id);
    }
    return { sent, due: due.length, dead: dead.length };
  }

  /** Config del puente WhatsApp (settings key `wa_bridge`) parseada de forma segura. */
  waBridgeConfig() {
    const raw = this.settings().wa_bridge;
    try {
      return JSON.parse(raw || '{}') ?? {};
    } catch {
      return {};
    }
  }

  /**
   * Dispara recordatorios vencidos/vigentes por WhatsApp vía Twilio (scheduler
   * cada 60 s en server.mjs). Gating honesto: sin config completa o deshabilitado
   * → no-op estructurado. Dedupe diario por reminders.last_wa_at (migración v7),
   * independiente de last_fired_at (Web Push) para no pisar canales. Errores
   * transitorios de red NO marcan last_wa_at: el ciclo siguiente reintenta.
   */
  async dueReminderWhatsApp() {
    const cfg = this.waBridgeConfig();
    if (!cfg.enabled) return { sent: 0, reason: 'disabled' };
    if (!cfg.accountSid || !cfg.authToken || !cfg.from || !cfg.to) {
      return { sent: 0, reason: 'no-config' };
    }
    const today = todayIso();
    const due = this.db
      .prepare(`SELECT * FROM reminders WHERE due_date IS NOT NULL AND due_date <= ? AND status = 'activo'
                AND archived = 0 AND (last_wa_at IS NULL OR last_wa_at < ?)`)
      .all(today, today);
    if (!due.length) return { sent: 0, due: 0, reason: 'nothing-due' };

    const operator = String(this.settings().active_operator ?? '').trim();
    let sent = 0;
    const failed = [];
    for (const r of due) {
      const msg = buildWaMessage(r, { operatorName: operator });
      if (!msg.ok) {
        failed.push({ id: r.id, error: msg.error });
        continue;
      }
      const out = await sendWhatsApp(cfg, msg.body);
      if (out.ok) {
        sent++;
        this.db.prepare('UPDATE reminders SET last_wa_at = ? WHERE id = ?').run(nowIso(), r.id);
      } else if (out.status === 404 || out.status === 401 || out.status === 400) {
        // Permanente (credenciales/destino): marcar para no reintentar hoy.
        this.db.prepare('UPDATE reminders SET last_wa_at = ? WHERE id = ?').run(nowIso(), r.id);
        failed.push({ id: r.id, error: out.error, status: out.status });
      } else {
        // Transitorio (red/5xx): sin marca → reintenta el próximo ciclo.
        failed.push({ id: r.id, error: out.error, transient: true });
      }
    }
    return { sent, due: due.length, failed };
  }

  /** POST /api/wa/test — envía un mensaje de prueba con la config guardada. */
  async waTest(body, res) {
    const cfgRaw = body?.wa_bridge !== undefined ? body.wa_bridge : this.settings().wa_bridge;
    const parsed = validateWaConfig(cfgRaw);
    if (!parsed.ok) return fail(res, 400, 'validation', { errors: parsed.errors });
    const cfg = { ...parsed.config, enabled: true };
    const out = await sendWhatsApp(cfg, 'GV Agenda — mensaje de prueba ✓ El puente WhatsApp está operativo.');
    if (!out.ok) return fail(res, 502, 'wa-send-failed', { detail: out.error, status: out.status ?? null });
    return json(res, 200, { ok: true, sid: out.sid });
  }

  // ── CRUD genérico ──────────────────────────────────────────────────────────

  list(table, req, res, url) {
    const biz = this.businessByKey(url.searchParams.get('business'));
    const q = (url.searchParams.get('q') || '').trim().toLowerCase();
    const category = url.searchParams.get('category');
    const archived = url.searchParams.get('archived') === '1';
    const limit = Math.min(Number(url.searchParams.get('limit')) || 500, 1000);
    const ARCH = archived ? 'archived = 1' : 'archived = 0';

    let sql = '';
    const params = [];
    if (table === 'contacts') {
      sql = `SELECT c.*, b.key AS business_key, b.name AS business_name FROM contacts c LEFT JOIN businesses b ON b.id = c.business_id WHERE ${ARCH}`;
      if (biz) { sql += ' AND c.business_id = ?'; params.push(biz.id); }
      if (category) { sql += ' AND c.category = ?'; params.push(category); }
      if (q) {
        sql += ' AND (lower(c.name) LIKE ? OR c.phone LIKE ? OR lower(c.address) LIKE ? OR lower(c.note) LIKE ?)';
        const like = `%${q}%`;
        params.push(like, like, like, like);
      }
      sql += ' ORDER BY c.name COLLATE NOCASE';
    } else if (table === 'events') {
      sql = `SELECT e.*, b.key AS business_key, c.name AS contact_name, c.phone AS contact_phone
             FROM events e LEFT JOIN businesses b ON b.id = e.business_id
             LEFT JOIN contacts c ON c.id = e.contact_id WHERE e.${ARCH}`;
      const { from, to } = url.searchParams;
      if (biz) { sql += ' AND e.business_id = ?'; params.push(biz.id); }
      if (from) { sql += ' AND e.date >= ?'; params.push(from); }
      if (to) { sql += ' AND e.date <= ?'; params.push(to); }
      if (q) { sql += ' AND lower(e.title) LIKE ?'; params.push(`%${q}%`); }
      sql += ' ORDER BY e.date, e.start_time';
    } else if (table === 'notes') {
      sql = `SELECT n.*, b.key AS business_key, c.name AS contact_name,
             (SELECT COUNT(*) FROM attachments a WHERE a.entity_type = 'note' AND a.entity_id = n.id) AS attachment_count
             FROM notes n LEFT JOIN businesses b ON b.id = n.business_id
             LEFT JOIN contacts c ON c.id = n.contact_id WHERE n.${ARCH}`;
      if (biz) { sql += ' AND n.business_id = ?'; params.push(biz.id); }
      if (q) { sql += ' AND (lower(n.body) LIKE ? OR lower(n.title) LIKE ?)'; params.push(`%${q}%`, `%${q}%`); }
      sql += ' ORDER BY COALESCE(n.date, n.created_at) DESC';
    } else if (table === 'reminders') {
      sql = `SELECT r.*, b.key AS business_key, c.name AS contact_name,
             (SELECT COUNT(*) FROM attachments a WHERE a.entity_type = 'reminder' AND a.entity_id = r.id) AS attachment_count
             FROM reminders r LEFT JOIN businesses b ON b.id = r.business_id
             LEFT JOIN contacts c ON c.id = r.contact_id WHERE r.${ARCH}`;
      const status = url.searchParams.get('status');
      if (biz) { sql += ' AND r.business_id = ?'; params.push(biz.id); }
      if (status) { sql += ' AND r.status = ?'; params.push(status); }
      if (q) { sql += ' AND lower(r.text) LIKE ?'; params.push(`%${q}%`); }
      sql += ` ORDER BY CASE r.status WHEN 'activo' THEN 0 WHEN 'pausado' THEN 1 ELSE 2 END, r.due_date IS NULL, r.due_date, r.id DESC`;
    } else if (table === 'calculations') {
      sql = `SELECT k.*, b.key AS business_key, c.name AS contact_name, c.phone AS contact_phone
             FROM calculations k LEFT JOIN businesses b ON b.id = k.business_id
             LEFT JOIN contacts c ON c.id = k.contact_id WHERE k.${ARCH}`;
      if (biz) { sql += ' AND k.business_id = ?'; params.push(biz.id); }
      if (q) { sql += ' AND (lower(k.label) LIKE ? OR k.expression LIKE ?)'; params.push(`%${q}%`, `%${q}%`); }
      sql += ' ORDER BY k.id DESC';
    } else {
      return fail(res, 404, 'not_found');
    }
    sql += ' LIMIT ?';
    params.push(limit);
    json(res, 200, { items: this.db.prepare(sql).all(...params) });
  }

  /** Archivar / desarchivar (gestión completa, RF-45): acción de estado auditable.
   *  D-SYNC-01: el archivado del par es bidireccional — archivar el recordatorio
   *  archiva su entidad madre y viceversa, para que ninguna sección quede mostrando
   *  una mitad del acuerdo. */
  setArchived(table, id, body, res, archived) {
    const db = this.db;
    const entityType = ENTITY_META[table];
    const before = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(Number(id));
    if (!before) return fail(res, 404, 'not_found');
    const ts = nowIso();
    const target = archived ? 1 : 0;
    let beforeSnap = before;
    let cascaded = 0;

    if (entityType === 'reminder' && LINK_PARENTS[before.entity_type] && before.entity_id) {
      // Vino desde el recordatorio → la entidad madre sigue el archival.
      const parentTable = LINK_PARENTS[before.entity_type];
      const parent = db.prepare(`SELECT * FROM ${parentTable} WHERE id = ?`).get(before.entity_id);
      if (parent && Number(parent.archived || 0) !== target) {
        db.prepare(`UPDATE ${parentTable} SET archived = ?, archived_at = ?, updated_at = ? WHERE id = ?`)
          .run(target, archived ? ts : null, ts, parent.id);
        beforeSnap = { ...before, __cascade_parent: { table: parentTable, entityType: before.entity_type, row: parent } };
        cascaded = 1;
      }
    } else if (entityType !== 'reminder') {
      // Vino desde la entidad → sus recordatorios derivados siguen el archival.
      for (const r of linkedReminders(db, entityType, before.id)) {
        if (Number(r.archived || 0) === target) continue;
        db.prepare('UPDATE reminders SET archived = ?, archived_at = ?, updated_at = ? WHERE id = ?')
          .run(target, archived ? ts : null, ts, r.id);
        if (cascaded === 0) beforeSnap = { ...before, __cascade_reminders: [] };
        beforeSnap.__cascade_reminders.push(r);
        cascaded++;
      }
    }

    db.prepare(`UPDATE ${table} SET archived = ?, archived_at = ?, updated_at = ? WHERE id = ?`)
      .run(target, archived ? ts : null, ts, before.id);
    const after = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(before.id);
    writeAudit(db, {
      actor: this.actor(body), action: 'status', entityType, entityId: before.id, before: beforeSnap, after,
      summary: `${archived ? 'Archivó' : 'Restauró'} ${AUDIT_ENTITIES[entityType].label.toLowerCase()} "${rowTitle(entityType, after)}"`
        + (cascaded ? ` (+${cascaded} vínculo(s) sincronizado(s))` : ''),
    });
    json(res, 200, { ...after, cascaded_reminders: cascaded });
  }

  getOne(table, id, res) {
    const joins = {
      contacts: 'SELECT c.*, b.key AS business_key FROM contacts c LEFT JOIN businesses b ON b.id=c.business_id WHERE c.id=?',
      events: 'SELECT e.*, b.key AS business_key, c.name AS contact_name FROM events e LEFT JOIN businesses b ON b.id=e.business_id LEFT JOIN contacts c ON c.id=e.contact_id WHERE e.id=?',
      notes: 'SELECT n.*, b.key AS business_key, c.name AS contact_name FROM notes n LEFT JOIN businesses b ON b.id=n.business_id LEFT JOIN contacts c ON c.id=n.contact_id WHERE n.id=?',
      reminders: 'SELECT r.*, b.key AS business_key, c.name AS contact_name FROM reminders r LEFT JOIN businesses b ON b.id=r.business_id LEFT JOIN contacts c ON c.id=r.contact_id WHERE r.id=?',
      calculations: 'SELECT k.*, b.key AS business_key, c.name AS contact_name FROM calculations k LEFT JOIN businesses b ON b.id=k.business_id LEFT JOIN contacts c ON c.id=k.contact_id WHERE k.id=?',
    };
    const row = this.db.prepare(joins[table]).get(Number(id));
    if (!row) return fail(res, 404, 'not_found');
    json(res, 200, row);
  }

  create(table, body, res) {
    const entityType = ENTITY_META[table];
    const actor = this.actor(body);
    const ts = nowIso();
    const db = this.db;
    let row;
    let rowWarnings = [];

    if (table === 'contacts') {
      const v = validateContact(body);
      if (!v.ok) return fail(res, 400, 'validation', { errors: v.errors, warnings: v.warnings });
      const wa = normalizePhone(body.phone);
      const info = db
        .prepare(`INSERT INTO contacts (business_id, name, phone, address, category, category_detail, note, created_at, updated_at)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(this.bizId(body), String(body.name).trim(), wa.digits || String(body.phone).trim(),
             String(body.address ?? '').trim(), String(body.category ?? 'cliente').trim() || 'cliente',
             String(body.category_detail ?? '').trim() || null,
             String(body.note ?? '').trim(), ts, ts);
      row = db.prepare('SELECT * FROM contacts WHERE id = ?').get(info.lastInsertRowid);
    } else if (table === 'events') {
      const v = validateEvent(body);
      if (!v.ok) return fail(res, 400, 'validation', { errors: v.errors, warnings: v.warnings });
      // El aviso fuera-de-horario respeta el horario de atención del emprendimiento destino.
      const bizRow = this.bizId(body) ? this.db.prepare('SELECT work_hours FROM businesses WHERE id = ?').get(this.bizId(body)) : null;
      const whSource = bizRow?.work_hours ? { work_hours: bizRow.work_hours } : this.settings();
      if (isOutOfHours(whSource, body.date, body.start_time)) {
        rowWarnings.push({ code: 'out_of_hours', message: 'Estás agendando fuera del horario de atención del emprendimiento.' });
      }
      const info = db
        .prepare(`INSERT INTO events (business_id, type, title, details, date, start_time, end_time, duration_min, contact_id, recurrence, recurrence_end, status, created_at, updated_at)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pendiente', ?, ?)`)
        .run(this.bizId(body), String(body.type), String(body.title).trim(), String(body.details ?? '').trim(),
             body.date, body.start_time, body.end_time || null,
             body.duration_min === '' || body.duration_min == null ? null : Number(body.duration_min),
             body.contact_id ? Number(body.contact_id) : null,
             String(body.recurrence || 'none'), body.recurrence_end || null, ts, ts);
      row = db.prepare('SELECT * FROM events WHERE id = ?').get(info.lastInsertRowid);
    } else if (table === 'notes') {
      const v = validateNote(body);
      if (!v.ok) return fail(res, 400, 'validation', { errors: v.errors });
      const info = db
        .prepare(`INSERT INTO notes (business_id, title, body, contact_id, date, status, created_at, updated_at)
                  VALUES (?, ?, ?, ?, ?, 'activa', ?, ?)`)
        .run(this.bizId(body), String(body.title ?? '').trim(), String(body.body).trim(),
             body.contact_id ? Number(body.contact_id) : null, body.date || null, ts, ts);
      row = db.prepare('SELECT * FROM notes WHERE id = ?').get(info.lastInsertRowid);
    } else if (table === 'reminders') {
      const v = validateReminder(body);
      if (!v.ok) return fail(res, 400, 'validation', { errors: v.errors });
      const info = db
        .prepare(`INSERT INTO reminders (business_id, text, due_date, contact_id, entity_type, entity_id, status, created_at, updated_at)
                  VALUES (?, ?, ?, ?, ?, ?, 'activo', ?, ?)`)
        .run(this.bizId(body), String(body.text).trim(), body.due_date || null,
             body.contact_id ? Number(body.contact_id) : null,
             body.entity_type || null, body.entity_id ? Number(body.entity_id) : null, ts, ts);
      row = db.prepare('SELECT * FROM reminders WHERE id = ?').get(info.lastInsertRowid);
    } else if (table === 'calculations') {
      const evaluated = evaluate(body.expression);
      const v = validateCalculation(body, evaluated);
      if (!v.ok) return fail(res, 400, 'validation', { errors: v.errors });
      const resultStr = formatResult(evaluated.value);
      const info = db
        .prepare(`INSERT INTO calculations (business_id, expression, result, label, contact_id, due_date, created_at, updated_at)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(this.bizId(body), String(body.expression).trim(), resultStr,
             String(body.label ?? '').trim(), body.contact_id ? Number(body.contact_id) : null,
             body.due_date || null, ts, ts);
      row = db.prepare('SELECT * FROM calculations WHERE id = ?').get(info.lastInsertRowid);
      // Recordatorio automático del acuerdo de pago (RF-22)
      if (body.create_reminder && body.due_date) {
        const rinfo = db
          .prepare(`INSERT INTO reminders (business_id, text, due_date, contact_id, entity_type, entity_id, status, created_at, updated_at)
                    VALUES (?, ?, ?, ?, 'calculation', ?, 'activo', ?, ?)`)
          .run(this.bizId(body),
               `Cobro/acuerdo: ${String(body.label || body.expression).trim()} — $${resultStr}`,
               body.due_date, body.contact_id ? Number(body.contact_id) : null,
               Number(row.id), ts, ts);
        db.prepare('UPDATE calculations SET reminder_id = ? WHERE id = ?').run(rinfo.lastInsertRowid, row.id);
        row.reminder_id = Number(rinfo.lastInsertRowid);
      }
    }

    writeAudit(db, {
      actor, action: 'create', entityType, entityId: Number(row.id), after: row,
      summary: `Creó ${AUDIT_ENTITIES[entityType].label.toLowerCase()} "${rowTitle(entityType, row)}"`,
    });
    json(res, 201, { ...row, warnings: rowWarnings });
  }

  moveOccurrence(id, body, res) {
    const db = this.db;
    let result;
    db.exec('BEGIN IMMEDIATE');
    try {
      const before = db.prepare('SELECT * FROM events WHERE id=?').get(Number(id));
      const plan = before ? planMove(before, body, linkedReminders(db,'event',before.id))
        : {error:404, message:'Cita no encontrada.'};
      if (plan.error) {
        db.exec('ROLLBACK');
        return fail(res, plan.error, 'occurrence', {message:plan.message});
      }
      const ts = nowIso();
      db.prepare('UPDATE events SET occurrence_moves=?, updated_at=? WHERE id=?').run(plan.moves,ts,before.id);
      for (const r of plan.reminders)
        db.prepare('UPDATE reminders SET due_date=?, updated_at=? WHERE id=?').run(body.to,ts,r.id);
      const after = db.prepare('SELECT * FROM events WHERE id=?').get(before.id);
      writeAudit(db, {
        actor:this.actor(body), action:'update', entityType:'event', entityId:before.id,
        before:{...before,__cascade_reminders:plan.reminders}, after,
        summary:`Movió una cita del ${body.from} al ${body.to}`,
      });
      result = {date:body.to,reminders:plan.reminders.length};
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    return json(res,200,result);
  }

  update(table, id, body, res) {
    const db = this.db;
    const entityType = ENTITY_META[table];
    const before = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(Number(id));
    if (!before) return fail(res, 404, 'not_found');
    const merged = { ...before, ...body, id: before.id };
    const ts = nowIso();

    let v = { ok: true, errors: {}, warnings: [] };
    if (table === 'contacts') v = validateContact(merged);
    else if (table === 'events') {
      if (!readMoves({...merged, occurrence_moves:before.occurrence_moves}))
        return fail(res,409,'occurrence',{message:'La serie tiene fechas reprogramadas incompatibles con este cambio.'});
      v = validateEvent(merged);
      if (v.ok) {
        const bizRow = this.bizId(merged) ? this.db.prepare('SELECT work_hours FROM businesses WHERE id = ?').get(this.bizId(merged)) : null;
        const whSource = bizRow?.work_hours ? { work_hours: bizRow.work_hours } : this.settings();
        if (isOutOfHours(whSource, merged.date, merged.start_time)) {
          v.warnings.push({ code: 'out_of_hours', message: 'El evento queda fuera del horario de atención del emprendimiento.' });
        }
      }
    }
    else if (table === 'notes') v = validateNote(merged);
    else if (table === 'reminders') v = validateReminder(merged);
    else if (table === 'calculations') v = validateCalculation(merged, evaluate(merged.expression));
    if (!v.ok) return fail(res, 400, 'validation', { errors: v.errors });

    if (table === 'contacts') {
      const wa = normalizePhone(merged.phone);
      db.prepare(`UPDATE contacts SET name=?, phone=?, address=?, category=?, category_detail=?, note=?, updated_at=? WHERE id=?`)
        .run(String(merged.name).trim(), wa.digits || String(merged.phone).trim(),
             String(merged.address ?? '').trim(), String(merged.category ?? 'cliente').trim() || 'cliente',
             String(merged.category_detail ?? '').trim() || null,
             String(merged.note ?? '').trim(), ts, before.id);
    } else if (table === 'events') {
      db.prepare(`UPDATE events SET type=?, title=?, details=?, date=?, start_time=?, end_time=?, duration_min=?, contact_id=?, recurrence=?, recurrence_end=?, updated_at=? WHERE id=?`)
        .run(String(merged.type), String(merged.title).trim(), String(merged.details ?? '').trim(),
             merged.date, merged.start_time, merged.end_time || null,
             merged.duration_min == null || merged.duration_min === '' ? null : Number(merged.duration_min),
             merged.contact_id ? Number(merged.contact_id) : null,
             String(merged.recurrence || 'none'), merged.recurrence_end || null, ts, before.id);
    } else if (table === 'notes') {
      db.prepare(`UPDATE notes SET title=?, body=?, contact_id=?, date=?, updated_at=? WHERE id=?`)
        .run(String(merged.title ?? '').trim(), String(merged.body).trim(),
             merged.contact_id ? Number(merged.contact_id) : null, merged.date || null, ts, before.id);
    } else if (table === 'reminders') {
      db.prepare(`UPDATE reminders SET text=?, due_date=?, contact_id=?, updated_at=? WHERE id=?`)
        .run(String(merged.text).trim(), merged.due_date || null,
             merged.contact_id ? Number(merged.contact_id) : null, ts, before.id);
    } else if (table === 'calculations') {
      db.prepare(`UPDATE calculations SET expression=?, result=?, label=?, contact_id=?, due_date=?, updated_at=? WHERE id=?`)
        .run(String(merged.expression).trim(), formatResult(evaluate(merged.expression).value),
             String(merged.label ?? '').trim(), merged.contact_id ? Number(merged.contact_id) : null,
             merged.due_date || null, ts, before.id);
      const wantsReminder = Boolean(merged.create_reminder) && Boolean(merged.due_date);
      if (wantsReminder && before.reminder_id) {
        db.prepare(`UPDATE reminders SET text=?, due_date=?, contact_id=?, updated_at=? WHERE id=? AND entity_type='calculation' AND entity_id=?`)
          .run(`Cobro/acuerdo: ${String(merged.label || merged.expression).trim()} — $${formatResult(evaluate(merged.expression).value)}`,
               merged.due_date, merged.contact_id ? Number(merged.contact_id) : null, ts, before.reminder_id, before.id);
      } else if (wantsReminder) {
        const rinfo = db.prepare(`INSERT INTO reminders (business_id, text, due_date, contact_id, entity_type, entity_id, status, created_at, updated_at)
                                  VALUES (?, ?, ?, ?, 'calculation', ?, 'activo', ?, ?)`).run(
          this.bizId(merged), `Cobro/acuerdo: ${String(merged.label || merged.expression).trim()} — $${formatResult(evaluate(merged.expression).value)}`,
          merged.due_date, merged.contact_id ? Number(merged.contact_id) : null, before.id, ts, ts);
        db.prepare('UPDATE calculations SET reminder_id=? WHERE id=?').run(rinfo.lastInsertRowid, before.id);
      } else if (before.reminder_id) {
        db.prepare(`DELETE FROM reminders WHERE id=? AND entity_type='calculation' AND entity_id=?`).run(before.reminder_id, before.id);
        db.prepare('UPDATE calculations SET reminder_id=NULL WHERE id=?').run(before.id);
      }
    }

    const after = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(before.id);
    writeAudit(db, {
      actor: this.actor(body), action: 'update', entityType, entityId: before.id,
      before, after,
      summary: `Editó ${AUDIT_ENTITIES[entityType].label.toLowerCase()} "${rowTitle(entityType, after)}"`,
    });
    json(res, 200, after);
  }

  remove(table, id, body, res) {
    const db = this.db;
    const entityType = ENTITY_META[table];
    const before = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(Number(id));
    if (!before) return fail(res, 404, 'not_found');
    // D-SYNC-01: los recordatorios derivados mueren con su entidad — si no,
    // siguen apareciendo en Recordatorios/Calendario sin nada que los limpie.
    const cascade = linkedReminders(db, entityType, before.id);
    db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(before.id);
    for (const r of cascade) db.prepare('DELETE FROM reminders WHERE id = ?').run(r.id);
    let removedAttachments = 0;
    if (entityType === 'note' || entityType === 'reminder') {
      for (const attachment of this.attachmentsOf(entityType, before.id)) {
        removeFile(this.uploadsDir, attachment.stored_name);
        db.prepare('DELETE FROM attachments WHERE id = ?').run(attachment.id);
        removedAttachments++;
      }
    }
    const beforeSnap = cascade.length ? { ...before, __cascade_reminders: cascade } : before;
    writeAudit(db, {
      actor: this.actor(body), action: 'delete', entityType, entityId: before.id, before: beforeSnap,
      summary: `Eliminó ${AUDIT_ENTITIES[entityType].label.toLowerCase()} "${rowTitle(entityType, before)}"`
        + (cascade.length ? ` (+${cascade.length} recordatorio(s) vinculado(s))` : ''),
    });
    json(res, 200, {
      deleted: true, id: before.id, cascaded_reminders: cascade.length,
      removed_attachments: removedAttachments,
    });
  }

  setStatus(table, id, body, res) {
    const db = this.db;
    const entityType = ENTITY_META[table];
    const status = String(body.status ?? '');
    const reason = String(body.reason ?? '').trim();
    const v = validateStatus(entityType, status, reason);
    if (!v.ok) return fail(res, 400, 'validation', { errors: v.errors });
    const before = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(Number(id));
    if (!before) return fail(res, 404, 'not_found');
    const ts = nowIso();
    db.prepare(`UPDATE ${table} SET status=?, status_reason=?, status_at=?, updated_at=? WHERE id=?`)
      .run(status, reason, ts, ts, before.id);
    // D-SYNC-01: el estado del padre manda — cancelar/completar/reabrir una
    // entidad cierra, resuelve o reactiva sus recordatorios derivados.
    const target = REMINDER_STATUS_CASCADE[entityType]?.[status];
    const cascade = target
      ? linkedReminders(db, entityType, before.id).filter((r) => r.status !== target)
      : [];
    for (const r of cascade) {
      db.prepare('UPDATE reminders SET status=?, status_reason=?, status_at=?, updated_at=? WHERE id=?')
        .run(target, reason, ['pendiente', 'activo', 'activa'].includes(target) ? null : ts, ts, r.id);
    }
    const after = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(before.id);
    const beforeSnap = cascade.length ? { ...before, __cascade_reminders: cascade } : before;
    writeAudit(db, {
      actor: this.actor(body), action: 'status', entityType, entityId: before.id, before: beforeSnap, after,
      summary: `${labelForStatus(entityType, status)} "${rowTitle(entityType, after)}"${reason ? ` — ${reason}` : ''}`
        + (cascade.length ? ` (+${cascade.length} recordatorio(s) sincronizado(s))` : ''),
    });
    json(res, 200, { ...after, cascaded_reminders: cascade.length });
  }

  // ── Calendario compuesto (D-16) ────────────────────────────────────────────

  calendar(res, url) {
    const from = url.searchParams.get('from');
    const to = url.searchParams.get('to');
    const biz = this.businessByKey(url.searchParams.get('business'));
    if (!from || !to) return fail(res, 400, 'missing_range', { message: 'from y to son obligatorios' });
    const items = [];
    const bizParam = biz ? [biz.id] : [];

    const events = this.db
      .prepare(`SELECT e.*, b.key AS business_key, c.name AS contact_name FROM events e
                LEFT JOIN businesses b ON b.id = e.business_id LEFT JOIN contacts c ON c.id = e.contact_id
                WHERE (e.recurrence IS NULL OR e.recurrence = 'none') AND date >= ? AND date <= ? AND e.archived = 0${biz ? ' AND e.business_id = ?' : ''} ORDER BY date, start_time`)
      .all(from, to, ...bizParam);
    for (const e of events) {
      items.push({
        kind: 'event', id: e.id, business_key: e.business_key, date: e.date,
        start_time: e.start_time, end_time: e.end_time, duration_min: e.duration_min,
        type: e.type, title: e.title, status: e.status, status_reason: e.status_reason,
        contact_name: e.contact_name, contact_id: e.contact_id,
      });
    }

    // Series recurrentes (RF-55): expansión VIRTUAL dentro del rango visible —
    // También se incluyen excepciones fuera del rango de la serie original.
    const recurring = this.db
      .prepare(`SELECT e.*, b.key AS business_key, c.name AS contact_name FROM events e
                LEFT JOIN businesses b ON b.id = e.business_id LEFT JOIN contacts c ON c.id = e.contact_id
                WHERE e.recurrence IS NOT NULL AND e.recurrence != 'none' AND e.archived = 0
                  AND ((e.date <= ? AND (e.recurrence_end IS NULL OR e.recurrence_end >= ?))
                    OR e.occurrence_moves IS NOT NULL)${biz ? ' AND e.business_id = ?' : ''}`)
      .all(to, from, ...bizParam);
    for (const e of recurring) {
      for (const occ of calendarDates(e, from, to)) {
        items.push({
          kind: 'event', id: e.id, business_key: e.business_key, business_id:e.business_id,
          date: occ.date, original_date:occ.original,
          start_time: e.start_time, end_time: e.end_time, duration_min: e.duration_min,
          type: e.type, title: e.title, status: e.status, status_reason: e.status_reason,
          contact_name: e.contact_name, contact_id: e.contact_id,
          recurrence: e.recurrence, recurring: true,
        });
      }
    }
    items.sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.start_time || '').localeCompare(b.start_time || ''));

    const notes = this.db
      .prepare(`SELECT n.*, b.key AS business_key FROM notes n LEFT JOIN businesses b ON b.id = n.business_id
                WHERE date >= ? AND date <= ? AND status IN ('activa','resuelta') AND n.archived = 0${biz ? ' AND n.business_id = ?' : ''}`)
      .all(from, to, ...bizParam);
    for (const n of notes) {
      items.push({ kind: 'note', id: n.id, business_key: n.business_key, date: n.date, start_time: null,
        title: n.title || n.body.slice(0, 60), status: n.status, status_reason: n.status_reason });
    }

    const reminders = this.db
      .prepare(`SELECT r.*, b.key AS business_key FROM reminders r LEFT JOIN businesses b ON b.id = r.business_id
                WHERE due_date >= ? AND due_date <= ? AND status IN ('activo','pausado') AND r.archived = 0${biz ? ' AND r.business_id = ?' : ''}`)
      .all(from, to, ...bizParam);
    for (const r of reminders) {
      items.push({ kind: 'reminder', id: r.id, business_key: r.business_key, date: r.due_date,
        start_time: null, title: r.text, status: r.status });
    }

    const calcs = this.db
      .prepare(`SELECT k.*, b.key AS business_key FROM calculations k LEFT JOIN businesses b ON b.id = k.business_id
                WHERE due_date >= ? AND due_date <= ? AND k.archived = 0
                  AND (k.reminder_id IS NULL OR NOT EXISTS (
                    SELECT 1 FROM reminders r WHERE r.id = k.reminder_id AND (r.archived = 1 OR r.status IN ('resuelto','cancelado'))
                  ))${biz ? ' AND k.business_id = ?' : ''}`)
      .all(from, to, ...bizParam);
    for (const k of calcs) {
      items.push({ kind: 'calculation', id: k.id, business_key: k.business_key, date: k.due_date,
        start_time: null, title: `${k.label || 'Cálculo'}: $${k.result}`, status: 'pendiente' });
    }

    json(res, 200, { items, from, to });
  }

  dueToday(res, url) {
    const today = todayIso();
    const biz = this.businessByKey(url.searchParams.get('business'));
    // Recordatorio diario (RF-16): todo recordatorio activo está "pendiente" desde
    // que se crea hasta que se resuelve — se agrupa por ventana de tiempo.
    const rows = this.db
      .prepare(`SELECT r.*, b.key AS business_key, b.name AS business_name, c.name AS contact_name
                FROM reminders r LEFT JOIN businesses b ON b.id = r.business_id
                LEFT JOIN contacts c ON c.id = r.contact_id
                WHERE r.status = 'activo' AND r.archived = 0${biz ? ' AND r.business_id = ?' : ''}
                ORDER BY CASE WHEN r.due_date IS NULL THEN 1 ELSE 0 END, r.due_date, r.id`)
      .all(...(biz ? [biz.id] : []));
    const overdue = rows.filter((r) => r.due_date && r.due_date < today);
    const now = rows.filter((r) => r.due_date === today);
    const upcoming = rows.filter((r) => r.due_date && r.due_date > today);
    const undated = rows.filter((r) => !r.due_date);
    json(res, 200, { today, overdue, now, upcoming, undated, total: rows.length });
  }

  // ── Búsqueda global (RF-23/24) ─────────────────────────────────────────────

  search(res, url) {
    const q = (url.searchParams.get('q') || '').trim();
    if (q.length < 2) return json(res, 200, { items: [] });
    const biz = this.businessByKey(url.searchParams.get('business'));
    const condition = biz ? ' AND business_id = ?' : '';
    const params = biz ? [biz.id] : [];
    const run = (sql) => this.db.prepare(sql.replace('WHERE archived = 0', `WHERE archived = 0${condition}`)).all(...params);
    const candidates = [];
    for (const r of run(`SELECT c.id, c.name AS title, c.phone AS subtitle, c.category, c.name AS search_name,
      c.phone, c.address, c.note, b.key AS business_key FROM contacts c LEFT JOIN businesses b ON b.id=c.business_id WHERE archived = 0`)) {
      candidates.push({ entity: 'contact', id: r.id, title: r.title, subtitle: r.subtitle,
        badge: r.category || 'contacto', business_key: r.business_key, searchText: `${r.search_name} ${r.phone} ${r.address} ${r.note}` });
    }
    for (const r of run(`SELECT e.id, e.title, e.details, e.date, e.start_time, e.type, e.status, b.key AS business_key
      FROM events e LEFT JOIN businesses b ON b.id=e.business_id WHERE archived = 0`)) {
      candidates.push({ entity: 'event', id: r.id, title: r.title,
        subtitle: `${r.date}${r.start_time ? ` ${r.start_time}` : ''} · ${r.status}`,
        badge: r.type, business_key: r.business_key, searchText: `${r.title} ${r.details || ''}` });
    }
    for (const r of run(`SELECT n.id, n.title, n.body, n.date, n.status, b.key AS business_key
      FROM notes n LEFT JOIN businesses b ON b.id=n.business_id WHERE archived = 0`)) {
      candidates.push({ entity: 'note', id: r.id, title: r.title || r.body.slice(0, 60),
        subtitle: r.date ? `${r.date} · ${r.status}` : r.status, badge: 'nota', business_key: r.business_key,
        searchText: `${r.title || ''} ${r.body}` });
    }
    for (const r of run(`SELECT r.id, r.text, r.due_date, r.status, b.key AS business_key
      FROM reminders r LEFT JOIN businesses b ON b.id=r.business_id WHERE archived = 0`)) {
      candidates.push({ entity: 'reminder', id: r.id, title: r.text,
        subtitle: r.due_date ? `${r.due_date} · ${r.status}` : r.status, badge: r.status,
        business_key: r.business_key, searchText: r.text });
    }
    for (const r of run(`SELECT k.id, k.expression, k.result, k.label, b.key AS business_key
      FROM calculations k LEFT JOIN businesses b ON b.id=k.business_id WHERE archived = 0`)) {
      candidates.push({ entity: 'calculation', id: r.id, title: r.label || r.expression,
        subtitle: `${r.expression} = $${r.result}`, badge: 'cálculo', business_key: r.business_key,
        searchText: `${r.label || ''} ${r.expression}` });
    }
    const items = candidates
      .map((item) => ({ item, match: matchSearch(q, item.searchText) }))
      .filter(({ match }) => match)
      .map(({ item, match }) => {
        const { searchText, ...result } = item;
        return { ...result, approximate: match.approximate };
      })
      .sort((a, b) => Number(a.approximate) - Number(b.approximate));
    json(res, 200, { items });
  }

  /** Duplica un ítem (RF-54): útil para agenda repetitiva. Nunca copia estado de cierre. */
  clone(table, id, body, res) {
    const db = this.db;
    const entityType = ENTITY_META[table];
    const src = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(Number(id));
    if (!src) return fail(res, 404, 'not_found');
    const ts = nowIso();
    const actor = this.actor(body);
    let row = null;
    if (table === 'events') {
      const info = db.prepare(`INSERT INTO events (business_id, type, title, details, date, start_time, end_time, duration_min, contact_id, recurrence, recurrence_end, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pendiente', ?, ?)`)
        .run(src.business_id, src.type, `${src.title} (copia)`, src.details, src.date, src.start_time,
             src.end_time, src.duration_min, src.contact_id, src.recurrence || 'none', src.recurrence_end || null, ts, ts);
      row = db.prepare('SELECT * FROM events WHERE id = ?').get(info.lastInsertRowid);
    } else if (table === 'notes') {
      const info = db.prepare(`INSERT INTO notes (business_id, title, body, contact_id, date, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, NULL, 'activa', ?, ?)`)
        .run(src.business_id, src.title ? `${src.title} (copia)` : '', src.body, src.contact_id, ts, ts);
      row = db.prepare('SELECT * FROM notes WHERE id = ?').get(info.lastInsertRowid);
    } else if (table === 'reminders') {
      const info = db.prepare(`INSERT INTO reminders (business_id, text, due_date, contact_id, status, created_at, updated_at)
        VALUES (?, ?, NULL, ?, 'activo', ?, ?)`)
        .run(src.business_id, src.text, src.contact_id, ts, ts);
      row = db.prepare('SELECT * FROM reminders WHERE id = ?').get(info.lastInsertRowid);
    } else if (table === 'calculations') {
      const info = db.prepare(`INSERT INTO calculations (business_id, expression, result, label, contact_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(src.business_id, src.expression, src.result, src.label ? `${src.label} (copia)` : '', src.contact_id, ts, ts);
      row = db.prepare('SELECT * FROM calculations WHERE id = ?').get(info.lastInsertRowid);
    } else if (table === 'contacts') {
      const info = db.prepare(`INSERT INTO contacts (business_id, name, phone, address, category, category_detail, note, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(src.business_id, `${src.name} (copia)`, src.phone, src.address, src.category, src.category_detail, src.note, ts, ts);
      row = db.prepare('SELECT * FROM contacts WHERE id = ?').get(info.lastInsertRowid);
    }
    writeAudit(db, {
      actor, action: 'create', entityType, entityId: Number(row.id), after: row,
      summary: `Clonó ${AUDIT_ENTITIES[entityType].label.toLowerCase()} "${rowTitle(entityType, src)}"`,
    });
    json(res, 201, row);
  }

  // ── Emprendimientos (gestión desde pantalla, RF-47) ────────────────────────

  listBusinesses(res) {
    json(res, 200, { items: this.db.prepare('SELECT * FROM businesses ORDER BY id').all() });
  }

  createBusiness(body, res) {
    const db = this.db;
    const name = String(body.name ?? '').trim();
    if (name.length < 2) return fail(res, 400, 'validation', { errors: { name: 'El nombre es obligatorio (mínimo 2 caracteres).' } });
    if (String(body.tagline ?? '').length > 60) return fail(res, 400, 'validation', { errors: { tagline: 'Máximo 60 caracteres.' } });
    const accent = String(body.accent ?? '#B8923F').trim();
    if (!/^#[0-9a-fA-F]{6}$/.test(accent)) return fail(res, 400, 'validation', { errors: { accent: 'Color inválido (formato #RRGGBB).' } });
    const logo = body.logo ? String(body.logo) : null;
    if (logo && !(logo.startsWith('data:image/') && logo.length <= 500_000)) {
      return fail(res, 400, 'validation', { errors: { logo: 'La imagen debe ser menor a 400 KB.' } });
    }
    const emojiErr = validateEmoji(body.emoji);
    if (emojiErr) return fail(res, 400, 'validation', { errors: { emoji: emojiErr } });
    let workHours = null;
    if (body.work_hours) {
      const whErr = validateWorkHours(body.work_hours);
      if (whErr) return fail(res, 400, 'validation', { errors: { work_hours: whErr } });
      workHours = String(body.work_hours);
    }
    let key = slugify(name);
    let n = 1;
    while (db.prepare('SELECT 1 FROM businesses WHERE key = ?').get(key)) {
      key = `${slugify(name)}-${++n}`;
    }
    const info = db.prepare('INSERT INTO businesses (key, name, tagline, accent, logo, emoji, work_hours, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(key, name, String(body.tagline ?? '').trim(), accent, logo, strEmoji(body.emoji), workHours, nowIso());
    const row = db.prepare('SELECT * FROM businesses WHERE id = ?').get(info.lastInsertRowid);
    writeAudit(db, {
      actor: this.actor(body), action: 'create', entityType: 'business', entityId: Number(row.id), after: row,
      summary: `Creó emprendimiento "${row.name}"`,
    });
    json(res, 201, row);
  }

  updateBusiness(id, body, res) {
    const db = this.db;
    const before = db.prepare('SELECT * FROM businesses WHERE id = ?').get(Number(id));
    if (!before) return fail(res, 404, 'not_found');
    const name = String(body.name ?? before.name).trim();
    if (name.length < 2) return fail(res, 400, 'validation', { errors: { name: 'El nombre es obligatorio.' } });
    const accent = String(body.accent ?? before.accent).trim();
    if (!/^#[0-9a-fA-F]{6}$/.test(accent)) return fail(res, 400, 'validation', { errors: { accent: 'Color inválido.' } });
    let logo = body.logo === undefined ? before.logo : body.logo; // null = quitar logo
    if (logo && !(String(logo).startsWith('data:image/') && String(logo).length <= 500_000)) {
      return fail(res, 400, 'validation', { errors: { logo: 'La imagen debe ser menor a 400 KB.' } });
    }
    let emoji = body.emoji === undefined ? before.emoji : body.emoji;
    const emojiErr = validateEmoji(emoji);
    if (emojiErr) return fail(res, 400, 'validation', { errors: { emoji: emojiErr } });
    let workHours = before.work_hours ?? null;
    if (body.work_hours !== undefined) {
      if (body.work_hours) {
        const whErr = validateWorkHours(body.work_hours);
        if (whErr) return fail(res, 400, 'validation', { errors: { work_hours: whErr } });
        workHours = String(body.work_hours);
      } else workHours = null;
    }
    db.prepare('UPDATE businesses SET name=?, tagline=?, accent=?, logo=?, emoji=?, work_hours=? WHERE id=?')
      .run(name, String(body.tagline ?? before.tagline).trim(), accent, logo, strEmoji(emoji), workHours, before.id);
    const after = db.prepare('SELECT * FROM businesses WHERE id = ?').get(before.id);
    writeAudit(db, {
      actor: this.actor(body), action: 'update', entityType: 'business', entityId: before.id, before, after,
      summary: `Editó emprendimiento "${after.name}"`,
    });
    json(res, 200, after);
  }

  deleteBusiness(id, body, res) {
    const db = this.db;
    const before = db.prepare('SELECT * FROM businesses WHERE id = ?').get(Number(id));
    if (!before) return fail(res, 404, 'not_found');
    // D-32: se permite eliminar TODOS los emprendimientos — la agenda queda en General.
    const counts = {
      contacts: db.prepare('SELECT COUNT(*) AS n FROM contacts WHERE business_id = ?').get(before.id).n,
      events: db.prepare('SELECT COUNT(*) AS n FROM events WHERE business_id = ?').get(before.id).n,
      notes: db.prepare('SELECT COUNT(*) AS n FROM notes WHERE business_id = ?').get(before.id).n,
      reminders: db.prepare('SELECT COUNT(*) AS n FROM reminders WHERE business_id = ?').get(before.id).n,
      calculations: db.prepare('SELECT COUNT(*) AS n FROM calculations WHERE business_id = ?').get(before.id).n,
    };
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    if (total > 0) {
      return fail(res, 409, 'conflict', {
        message: `"${before.name}" tiene datos asociados (${total} ítems). Archivalos o eliminalos antes de borrar el emprendimiento.`,
      });
    }
    db.prepare('DELETE FROM businesses WHERE id = ?').run(before.id);
    writeAudit(db, {
      actor: this.actor(body), action: 'delete', entityType: 'business', entityId: before.id, before,
      summary: `Eliminó emprendimiento "${before.name}"`,
    });
    json(res, 200, { deleted: true, id: before.id });
  }

  // ── Audit + undo ───────────────────────────────────────────────────────────

  audit(res, url) {
    const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 20, 5), 100);
    const page = Math.max(Number(url.searchParams.get('page')) || 1, 1);
    const total = this.db.prepare('SELECT COUNT(*) AS n FROM audit_log').get().n;
    const rows = this.db
      .prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT ? OFFSET ?')
      .all(limit, (page - 1) * limit);
    const lastActionable = this.db
      .prepare("SELECT id FROM audit_log WHERE action != 'undo' AND undone_by IS NULL ORDER BY id DESC LIMIT 1")
      .get();
    json(res, 200, { items: rows, total, page, limit, undoableId: lastActionable?.id ?? null });
  }

  /** Borra registros del historial por selección (solo admin en la UI, D-26). */
  deleteAudit(body, res) {
    const ids = Array.isArray(body?.ids) ? body.ids.map(Number).filter(Number.isInteger) : [];
    if (!ids.length) return fail(res, 400, 'validation', { errors: { ids: 'Indicá los registros a eliminar.' } });
    const info = this.db.prepare(
      `DELETE FROM audit_log WHERE id IN (${ids.map(() => '?').join(',')})`,
    ).run(...ids);
    writeAudit(this.db, {
      actor: this.actor(body), action: 'delete', entityType: 'system', entityId: null,
      summary: `Eliminó ${info.changes} registro(s) del historial`,
    });
    json(res, 200, { deleted: info.changes });
  }

  undo(body, res) {
    this.db.exec('BEGIN IMMEDIATE');
    let result;
    try {
      result = undoLast(this.db);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    if (!result.undone) return fail(res, 409, 'nothing_to_undo', { message: result.reason });
    json(res, 200, result);
  }

  // ── Settings ───────────────────────────────────────────────────────────────

  getSettingsRoute(res) {
    json(res, 200, this.settings());
  }

  putSettings(body, res) {
    const v = validateSettings(body);
    if (!v.ok) return fail(res, 400, 'validation', { errors: v.errors });
    for (const key of ['operator_name', 'operators', 'active_operator', 'work_hours', 'wa_default_message', 'wa_templates', 'wa_templates_default', 'gv_contact_web', 'gv_contact_wa']) {
      if (body[key] != null) setSetting(this.db, key, String(body[key]));
    }
    // wa_bridge llega como string JSON (UI) o como objeto (API directa): se
    // normaliza a string para que getSettings/JSON.parse siempre lo entiendan.
    if (body.wa_bridge != null) {
      setSetting(this.db, 'wa_bridge',
        typeof body.wa_bridge === 'string' ? body.wa_bridge : JSON.stringify(body.wa_bridge));
    }
    json(res, 200, this.settings());
  }

  // ── Export / import (RF-40, rev: multi-formato + selección de partes) ──────

  EXPORT_PARTS = ['businesses', 'contacts', 'events', 'notes', 'reminders', 'calculations'];

  exportAll(res, url) {
    const format = (url.searchParams.get('format') || 'json').toLowerCase();
    const partsParam = (url.searchParams.get('parts') || '').split(',').filter(Boolean);
    const parts = partsParam.length ? partsParam.filter((p) => this.EXPORT_PARTS.includes(p)) : [...this.EXPORT_PARTS];
    if (!parts.length) return fail(res, 400, 'validation', { errors: { parts: 'No hay partes seleccionadas.' } });

    const data = {};
    for (const table of parts) data[table] = this.db.prepare(`SELECT * FROM ${table}`).all();

    if (format === 'json') {
      json(res, 200, { exported_at: nowIso(), version: 2, ...data });
      return;
    }

    if (format === 'csv') {
      // CSV: una sola parte (la UI fuerza selección única)
      if (parts.length > 1) return fail(res, 400, 'validation', { errors: { parts: 'CSV exporta una sola parte por archivo.' } });
      const part = parts[0];
      const csv = toCsv(data[part]);
      res.writeHead(200, {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="kairos-${part}.csv"`,
        'cache-control': 'no-store',
      });
      res.end(`\uFEFF${csv}`); // BOM para Excel
      return;
    }

    if (format === 'xml') {
      if (parts.length > 1) return fail(res, 400, 'validation', { errors: { parts: 'XML exporta una sola parte por archivo.' } });
      const part = parts[0];
      const xml = toXml(part, data[part]);
      res.writeHead(200, {
        'content-type': 'application/xml; charset=utf-8',
        'content-disposition': `attachment; filename="kairos-${part}.xml"`,
        'cache-control': 'no-store',
      });
      res.end(xml);
      return;
    }
    fail(res, 400, 'validation', { errors: { format: 'Formato no soportado (json | csv | xml).' } });
  }

  importAll(body, res) {
    const data = body?.data;
    const parts = Array.isArray(body?.parts) && body.parts.length
      ? body.parts.filter((p) => this.EXPORT_PARTS.includes(p))
      : [...this.EXPORT_PARTS];
    if (!data || typeof data !== 'object') return fail(res, 400, 'validation', { errors: { data: 'Falta el payload de importación.' } });
    for (const t of parts) {
      if (!Array.isArray(data[t])) return fail(res, 400, 'validation', { errors: { [t]: 'Estructura inválida.' } });
    }
    const db = this.db;
    if (parts.includes('events') && data.events.some(e => !e || !readMoves(e)))
      return fail(res,400,'validation',{message:'Hay fechas reprogramadas inválidas.'});
    // Dependencias: borrar primero lo que referencia.
    const wipeOrder = ['calculations', 'reminders', 'notes', 'events', 'contacts', 'businesses'];
    const ordered = wipeOrder.filter((t) => parts.includes(t));
    db.exec('BEGIN');
    try {
      for (const t of ordered) {
        db.exec(`DELETE FROM ${t};`);
        if (t !== 'businesses') db.prepare("DELETE FROM sqlite_sequence WHERE name = ?").run(t);
      }
      const insert = (table, cols, rows) => {
        const stmt = db.prepare(
          `INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`,
        );
        for (const r of rows || []) stmt.run(...cols.map((c) => r[c] ?? null));
      };
      if (parts.includes('businesses')) insert('businesses', ['id', 'key', 'name', 'tagline', 'accent', 'logo', 'created_at'], data.businesses);
      if (parts.includes('contacts')) insert('contacts', ['id', 'business_id', 'name', 'phone', 'address', 'category', 'category_detail', 'note', 'archived', 'archived_at', 'created_at', 'updated_at'], data.contacts);
      if (parts.includes('events')) insert('events', ['id', 'business_id', 'type', 'title', 'details', 'date', 'start_time', 'end_time', 'duration_min', 'contact_id', 'recurrence', 'recurrence_end', 'occurrence_moves', 'status', 'status_reason', 'status_at', 'archived', 'archived_at', 'created_at', 'updated_at'], data.events);
      if (parts.includes('notes')) insert('notes', ['id', 'business_id', 'title', 'body', 'contact_id', 'date', 'status', 'status_reason', 'status_at', 'archived', 'archived_at', 'created_at', 'updated_at'], data.notes);
      if (parts.includes('reminders')) insert('reminders', ['id', 'business_id', 'text', 'due_date', 'contact_id', 'entity_type', 'entity_id', 'status', 'status_reason', 'status_at', 'last_fired_at', 'archived', 'archived_at', 'created_at', 'updated_at'], data.reminders);
      if (parts.includes('calculations')) insert('calculations', ['id', 'business_id', 'expression', 'result', 'label', 'contact_id', 'due_date', 'reminder_id', 'archived', 'archived_at', 'created_at', 'updated_at'], data.calculations);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      return fail(res, 400, 'import_failed', { message: String(err?.message || err) });
    }
    // D-SYNC-01: la importación puede traer vínculos cruzados o recordatorios
    // huérfanos (partes seleccionadas a medias) → se normaliza de entrada.
    const repaired = repairLinkedReminders(db);
    writeAudit(db, {
      actor: this.actor(body), action: 'import', entityType: 'system', entityId: null,
      summary: `Importación de datos (${parts.join(', ')})`
        + (repaired ? ` — ${repaired} vínculo(s) normalizado(s)` : ''),
    });
    json(res, 200, { imported: true, parts });
  }

  /** Import CSV de una entidad: filas validadas, las inválidas se reportan. */
  importCsv(body, res) {
    const entity = String(body?.entity || '');
    const text = String(body?.text || '');
    const businessId = Number(body?.business_id || 0);
    const MAP = {
      contacts: ['name', 'phone', 'address', 'category', 'note'],
      events: ['type', 'title', 'date', 'start_time', 'end_time', 'duration_min', 'details'],
      notes: ['title', 'body', 'date'],
      reminders: ['text', 'due_date'],
    };
    if (!MAP[entity]) return fail(res, 400, 'validation', { errors: { entity: 'Entidad no importable por CSV.' } });
    if (!businessId && entity !== 'contacts') {
      return fail(res, 400, 'validation', { errors: { business_id: 'Indicá el emprendimiento destino.' } });
    }
    let rows;
    try {
      rows = parseCsv(text);
    } catch (err) {
      return fail(res, 400, 'validation', { errors: { text: `CSV inválido: ${err.message}` } });
    }
    if (!rows.length) return fail(res, 400, 'validation', { errors: { text: 'CSV vacío.' } });
    const header = rows[0].map((h) => h.trim().toLowerCase());
    const imported = [];
    const errors = [];
    let bizFallback = businessId;
    if (entity === 'contacts') {
      const bizCount = this.db.prepare('SELECT COUNT(*) AS n FROM businesses').get().n;
      if (bizCount === 1) bizFallback = this.db.prepare('SELECT id FROM businesses LIMIT 1').get().id;
    }
    rows.slice(1).forEach((raw, i) => {
      const item = {};
      header.forEach((h, j) => { item[h] = (raw[j] ?? '').trim(); });
      const payload = { business_id: bizFallback || null, actor: this.actor(body) };
      for (const col of MAP[entity]) {
        if (item[col] !== undefined && item[col] !== '') payload[col] = item[col];
      }
      if (entity === 'contacts') {
        // Soporta columna business (nombre o key) además del fallback
        const bcol = item.business || item.emprendimiento;
        if (bcol) {
          const b = this.db.prepare('SELECT id FROM businesses WHERE key = ? OR lower(name) = lower(?)').get(bcol, bcol);
          if (b) payload.business_id = b.id;
        }
        if (!payload.business_id) {
          errors.push({ line: i + 2, error: 'sin emprendimiento válido' });
          return;
        }
      }
      const v = entity === 'contacts' ? validateContact(payload)
        : entity === 'events' ? validateEvent(payload)
        : entity === 'notes' ? validateNote(payload)
        : validateReminder(payload);
      if (!v.ok) {
        errors.push({ line: i + 2, error: Object.values(v.errors).join('; ') });
        return;
      }
      const table = entity;
      const ts = nowIso();
      if (entity === 'contacts') {
        const wa = normalizePhone(payload.phone);
        const info = this.db.prepare(`INSERT INTO contacts (business_id, name, phone, address, category, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(payload.business_id, payload.name, wa.digits, payload.address ?? '', payload.category ?? 'cliente', payload.note ?? '', ts, ts);
        imported.push(info.lastInsertRowid);
      } else if (entity === 'events') {
        const info = this.db.prepare(`INSERT INTO events (business_id, type, title, details, date, start_time, end_time, duration_min, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pendiente', ?, ?)`)
          .run(payload.business_id, payload.type || 'evento', payload.title, payload.details ?? '', payload.date, payload.start_time, payload.end_time || null, payload.duration_min || null, ts, ts);
        imported.push(info.lastInsertRowid);
      } else if (entity === 'notes') {
        const info = this.db.prepare(`INSERT INTO notes (business_id, title, body, date, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'activa', ?, ?)`)
          .run(payload.business_id, payload.title ?? '', payload.body, payload.date || null, ts, ts);
        imported.push(info.lastInsertRowid);
      } else if (entity === 'reminders') {
        const info = this.db.prepare(`INSERT INTO reminders (business_id, text, due_date, status, created_at, updated_at) VALUES (?, ?, ?, 'activo', ?, ?)`)
          .run(payload.business_id, payload.text, payload.due_date || null, ts, ts);
        imported.push(info.lastInsertRowid);
      }
    });
    writeAudit(this.db, {
      actor: this.actor(body), action: 'import', entityType: 'system', entityId: null,
      summary: `Importación CSV de ${entity} (${imported.length} filas, ${errors.length} con error)`,
    });
    json(res, 200, { imported: imported.length, errors });
  }

  attachEntityRow(entityType, entityId) {
    const table = ATTACHABLE[entityType];
    if (!table) return null;
    return this.db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(Number(entityId)) || null;
  }

  attachmentRow(id) {
    return this.db.prepare('SELECT * FROM attachments WHERE id = ?').get(Number(id)) || null;
  }

  attachmentsOf(entityType, entityId) {
    return this.db.prepare('SELECT * FROM attachments WHERE entity_type = ? AND entity_id = ? ORDER BY id')
      .all(String(entityType), Number(entityId));
  }

  createAttachment(multipart, res) {
    if (!multipart?.ok) {
      return fail(res, 400, 'invalid_upload', { message: 'No se pudo leer la subida (multipart inválido, vacío o demasiado grande).' });
    }
    const { fields, files } = multipart;
    const entityType = String(fields.entity_type || '').trim();
    const entityId = Number(fields.entity_id);
    if (!ATTACHABLE[entityType]) {
      return fail(res, 400, 'validation', { errors: { entity_type: 'Debe ser "note" o "reminder".' } });
    }
    const entity = this.attachEntityRow(entityType, entityId);
    if (!entity) return fail(res, 404, 'not_found', { message: 'La entidad a adjuntar no existe.' });
    if (this.attachmentsOf(entityType, entityId).length >= MAX_ATTACHMENTS_PER_ENTITY) {
      return fail(res, 409, 'limit', { message: 'La entidad ya tiene un adjunto. Eliminalo primero para reemplazarlo.' });
    }
    if (files.length !== 1) {
      return fail(res, 400, 'validation', { errors: { file: 'Adjuntá un solo archivo.' } });
    }
    const stored = storeFile(this.uploadsDir, files[0]);
    if (!stored.ok) return fail(res, 400, 'validation', { errors: { file: stored.error } });

    const ts = nowIso();
    const originalName = safeFilename(files[0].filename);
    const displayName = (String(fields.display_name || '').trim() || originalName).slice(0, 120);
    const info = this.db.prepare(
      `INSERT INTO attachments
       (business_id, entity_type, entity_id, stored_name, original_name, display_name, mime, size, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      entity.business_id ?? null, entityType, entityId, stored.meta.stored_name, originalName,
      displayName, stored.meta.mime, stored.meta.size, ts, ts,
    );
    const row = this.attachmentRow(info.lastInsertRowid);
    writeAudit(this.db, {
      actor: this.actor(fields), action: 'create', entityType: 'attachment', entityId: row.id,
      before: null, after: row,
      summary: `Adjuntó "${row.display_name}" a ${entityType === 'note' ? 'la nota' : 'el recordatorio'} "${rowTitle(entityType, entity)}"`,
    });
    json(res, 200, row);
  }

  listAttachments(res, url) {
    const entityType = url.searchParams.get('entity_type');
    const entityId = url.searchParams.get('entity_id');
    if (entityType && entityId) {
      if (!ATTACHABLE[entityType]) {
        return fail(res, 400, 'validation', { errors: { entity_type: 'Debe ser "note" o "reminder".' } });
      }
      const parent = this.attachEntityRow(entityType, entityId);
      if (!parent) return fail(res, 404, 'not_found');
      const contact = parent.contact_id
        ? this.db.prepare('SELECT name, phone FROM contacts WHERE id = ?').get(parent.contact_id) || null
        : null;
      return json(res, 200, {
        items: this.attachmentsOf(entityType, entityId),
        max: MAX_ATTACHMENTS_PER_ENTITY,
        parent,
        contact,
      });
    }
    json(res, 200, { items: this.db.prepare('SELECT * FROM attachments ORDER BY id DESC').all() });
  }

  attachmentFile(id, res) {
    const row = this.attachmentRow(id);
    if (!row) return fail(res, 404, 'not_found');
    const path = join(this.uploadsDir, row.stored_name);
    if (!existsSync(path)) return fail(res, 404, 'not_found', { message: 'El archivo ya no está en disco.' });
    res.writeHead(200, {
      'content-type': row.mime,
      'content-length': statSync(path).size,
      'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(row.display_name)}`,
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store',
    });
    createReadStream(path).pipe(res);
  }

  removeAttachment(id, body, res) {
    const before = this.attachmentRow(id);
    if (!before) return fail(res, 404, 'not_found');
    removeFile(this.uploadsDir, before.stored_name);
    this.db.prepare('DELETE FROM attachments WHERE id = ?').run(before.id);
    writeAudit(this.db, {
      actor: this.actor(body), action: 'delete', entityType: 'attachment', entityId: before.id,
      before, after: null,
      summary: `Eliminó el adjunto "${before.display_name}" (de ${before.entity_type} #${before.entity_id})`,
    });
    json(res, 200, { deleted: true, id: before.id });
  }
}

function rowTitle(entityType, row) {
  return row?.title || row?.name || row?.text || row?.label || row?.body?.slice(0, 40) || `#${row?.id}`;
}

function labelForStatus(entityType, status) {
  const verbs = {
    event: { confirmado: 'Confirmó', completado: 'Completó', cancelado: 'Canceló', pendiente: 'Reabrió' },
    note: { resuelta: 'Resolvió', cancelada: 'Canceló', activa: 'Reabrió' },
    reminder: { pausado: 'Pausó', resuelto: 'Resolvió', cancelado: 'Canceló', activo: 'Reactivó' },
  };
  return verbs[entityType]?.[status] ?? `Cambió estado a ${status} en`;
}

function strEmoji(v) {
  const s = String(v ?? '').trim();
  return s ? s : null;
}

function validateEmoji(v) {
  if (v == null || v === '') return null; // opcional
  const s = String(v).trim();
  if (!s) return null;
  const len = [...s].length;
  if (len > 8) return 'Máximo 8 caracteres (un emoji o dos).';
  if (s.startsWith('data:') || /[<>]/.test(s)) return 'Valor no válido para emoji.';
  return null;
}

function slugify(text) {
  return String(text).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'emprendimiento';
}

function csvEscape(value) {
  const s = value == null ? '' : String(value);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function toCsv(rows) {
  if (!rows.length) return '';
  const cols = Object.keys(rows[0]);
  const lines = [cols.join(',')];
  for (const r of rows) lines.push(cols.map((c) => csvEscape(r[c])).join(','));
  return lines.join('\r\n');
}

/** Parser CSV mínimo RFC-4180 (comillas, comas y saltos dentro de comillas). */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.length > 1 || row[0] !== '') rows.push(row);
  return rows;
}

function xmlEscape(value) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function toXml(part, rows) {
  const SINGULAR = { businesses: 'business', contacts: 'contact', events: 'event', notes: 'note', reminders: 'reminder', calculations: 'calculation' };
  const singular = SINGULAR[part] || part.replace(/s$/, '');
  const lines = [`<?xml version="1.0" encoding="UTF-8"?>`, `<kairos part="${part}" count="${rows.length}">`];
  for (const r of rows) {
    lines.push(`  <${singular}>`);
    for (const [k, v] of Object.entries(r)) {
      if (v == null) continue;
      lines.push(`    <${k}>${xmlEscape(v)}</${k}>`);
    }
    lines.push(`  </${singular}>`);
  }
  lines.push('</kairos>');
  return lines.join('\n');
}
