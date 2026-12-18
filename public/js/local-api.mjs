/**
 * Kairós — local-api.mjs · Modo local-first (D-33): implementación de la MISMA
 * interfaz `/api/*` sobre localStorage, para usar la agenda SIN servidor
 * (PWA pública, cada usuario sus datos en su dispositivo, desde cero).
 *
 * Reutiliza los módulos puros del server (validate/calc/recurrence — copias
 * byte-checkeadas en js/core/) para que las reglas de validación y la
 * expansión de recurrencias sean idénticas en ambos modos.
 *
 * Persistencia: `localStorage[storageKey]` con un snapshot JSON del estado
 * completo. Escritura atómica por operación (load → mutate → save).
 */
import {
  validateContact, validateEvent, validateNote, validateReminder, validateCalculation,
  validateStatus, normalizePhone, isOutOfHours,
} from './core/validate.mjs';
import { evaluate, formatResult } from './core/calc.mjs';
import { calendarDates, planMove, readMoves } from './core/occurrences.mjs';
import { matchSearch } from './core/search.mjs';

const TABLES = ['contacts', 'events', 'notes', 'reminders', 'calculations'];
const ENTITY = {
  contacts: { es: 'contacto', title: (r) => r.name },
  events: { es: 'evento', title: (r) => r.title },
  notes: { es: 'nota', title: (r) => r.title || r.body?.slice(0, 60) },
  reminders: { es: 'recordatorio', title: (r) => r.text },
  calculations: { es: 'cálculo', title: (r) => r.label || r.expression },
};
const STATUS_LABELS = {
  confirmado: 'Confirmó', completado: 'Completó', cancelado: 'Canceló',
  resuelto: 'Resolvió', 'cancelada': 'Canceló', resuelta: 'Resolvió', pausado: 'Pausó',
};

// ── Sincronía padre ↔ recordatorio (D-SYNC-01) ───────────────────────────────
// MISMAS reglas que server/api.mjs: el recordatorio derivado (entity_type/
// entity_id en inglés) nace y muere con su entidad; el estado del padre manda;
// el archivado es bidireccional en el par. Los snapshots __cascade_* viajan en
// el audit para que un solo "Deshacer" revierta padre + vínculos.
const LINK_TYPE = { events: 'event', notes: 'note', calculations: 'calculation' };
// inverso: reminders.entity_type ('event'|'note'|'calculation') → tabla
const LINK_PARENT_TABLE = { event: 'events', note: 'notes', calculation: 'calculations' };
const REMINDER_STATUS_CASCADE = {
  event: { cancelado: 'cancelado', completado: 'resuelto', pendiente: 'activo' },
  note: { cancelada: 'cancelado', resuelta: 'resuelto', activa: 'activo' },
};
const REMINDER_CLOSED = ['resuelto', 'cancelado'];

const linkedReminders = (db, type, id) =>
  db.reminders.filter((r) => r.entity_type === type && Number(r.entity_id) === Number(id));

function nowIso() {
  const d = new Date();
  const pad = (n) => String(Math.trunc(Math.abs(n))).padStart(2, '0');
  const sign = d.getTimezoneOffset() > 0 ? '-' : '+';
  const off = Math.abs(d.getTimezoneOffset());
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
    `${sign}${pad(off / 60)}:${pad(off % 60)}`;
}
const todayIso = () => nowIso().slice(0, 10);
const bizKey = (name) => name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'emprendimiento';

export class LocalApi {
  constructor(storageKey) {
    this.key = storageKey;
  }

  // ── Estado persistente ─────────────────────────────────────────────────────

  load() {
    try {
      const raw = localStorage.getItem(this.key);
      if (raw) {
        const db = JSON.parse(raw);
        // D-SYNC-01: normalización al cargar (idempotente) — liquida huérfanos
        // y vínculos cruzados guardados por versiones anteriores a la cascada.
        if (this.repair(db)) { try { this.save(db); } catch { /* storage lleno: se normaliza en la próxima mutación */ } }
        return db;
      }
    } catch { /* corrupto → reinicia */ }
    return this.fresh();
  }

  /**
   * Réplica local de repairLinkedReminders() del server: borra recordatorios
   * huérfanos, dedupe por cálculo, recalcula reminder_id y replica archivado +
   * estado terminal del padre en el vínculo. Devuelve true si hubo cambios.
   */
  repair(db) {
    let changed = false;
    // 1. huérfanos (entity_type apunta a una fila que ya no existe)
    const before = db.reminders.length;
    db.reminders = db.reminders.filter((r) => {
      if (!r.entity_type || !LINK_PARENT_TABLE[r.entity_type]) return true; // suelto o tipo desconocido: no tocar
      if (r.entity_id == null) return false;
      const table = LINK_PARENT_TABLE[r.entity_type];
      return db[table]?.some((row) => row.id === r.entity_id) ?? false;
    });
    if (db.reminders.length !== before) changed = true;
    // 2. dedupe: un solo recordatorio por cálculo (conserva el vinculado o el último)
    for (const c of db.calculations) {
      const links = db.reminders.filter((r) => r.entity_type === 'calculation' && r.entity_id === c.id);
      if (links.length > 1) {
        const keep = links.find((r) => r.id === c.reminder_id) || links[links.length - 1];
        db.reminders = db.reminders.filter((r) => !links.some((l) => l.id !== keep.id && l.id === r.id));
        changed = true;
      }
    }
    // 3. reminder_id coherente (colgante → NULL; sin vínculo → re-vincula)
    for (const c of db.calculations) {
      const link = db.reminders.find((r) => r.entity_type === 'calculation' && r.entity_id === c.id) || null;
      const want = link ? link.id : null;
      if (c.reminder_id !== want) { c.reminder_id = want; changed = true; }
    }
    // 4. archivado + estado terminal del padre → vínculo (solo hacia cerrado)
    for (const [table, type] of Object.entries(LINK_TYPE)) {
      for (const r of db.reminders) {
        if (r.entity_type !== type || r.entity_id == null) continue;
        const parent = db[table].find((p) => p.id === r.entity_id);
        if (!parent) continue;
        const pArch = parent.archived ? 1 : 0;
        if (Number(r.archived || 0) !== pArch) {
          Object.assign(r, { archived: pArch, archived_at: pArch ? (r.archived_at || nowIso()) : null, updated_at: nowIso() });
          changed = true;
        }
        const target = table === 'events'
          ? ({ cancelado: 'cancelado', completado: 'resuelto' }[parent.status] || null)
          : ({ cancelada: 'cancelado', resuelta: 'resuelto' }[parent.status] || null);
        if (target && !REMINDER_CLOSED.includes(r.status)) {
          Object.assign(r, { status: target, status_at: r.status_at || nowIso(), updated_at: nowIso() });
          changed = true;
        }
      }
    }
    return changed;
  }

  fresh() {
    const db = {
      schema: 1,
      seq: { businesses: 0, contacts: 0, events: 0, notes: 0, reminders: 0, calculations: 0, audit_log: 0 },
      businesses: [], contacts: [], events: [], notes: [], reminders: [], calculations: [],
      audit_log: [],
      settings: { work_hours: '{"start":"09:00","end":"22:00","days":[1,2,3,4,5,6]}', wa_default_message: '' },
    };
    this.save(db);
    return db;
  }

  save(db) {
    try {
      localStorage.setItem(this.key, JSON.stringify(db));
    } catch (e) {
      throw { status: 500, payload: { error: 'storage_full', message: 'El almacenamiento del dispositivo está lleno.' } };
    }
  }

  // ── Router ─────────────────────────────────────────────────────────────────

  async handle(method, path, body = {}) {
    const [route, query = ''] = path.split('?');
    const q = new URLSearchParams(query);
    const seg = route.split('/').filter(Boolean);
    const db = this.load();

    // Rutas sin cuerpo
    if (method === 'GET') {
      if (route === 'bootstrap') return this.bootstrap(db);
      if (route === 'health') return this.ok({ ok: true, mode: 'local', ts: nowIso() });
      if (route === 'push/vapid') return this.ok({ publicKey: null }); // push requiere server
      if (route === 'calendar') return this.calendar(db, q);
      if (route === 'search') return this.search(db, q);
      if (route === 'reminders/due-today') return this.dueToday(db, q);
      if (route === 'audit') return this.audit(db, q);
      if (route === 'export') return this.export(db, q);
      if (TABLES.includes(seg[0])) {
        if (seg.length === 1) return this.list(db, seg[0], q);
        if (seg.length === 2) {
          const row = db[seg[0]].find((r) => r.id === Number(seg[1]));
          if (!row) return this.fail(404, 'not_found');
          return this.ok(row);
        }
      }
      if (route === 'businesses') return this.ok(db.businesses);
    }

    if (method === 'POST' || method === 'PUT' || method === 'DELETE') {
      if (method === 'POST' && route === 'undo') return this.undo(db);
      if (method === 'POST' && route === 'audit/delete') return this.ok(this.auditDelete(db, body));
      if (method === 'POST' && route === 'calc/evaluate') {
        const r = evaluate(body?.expression);
        if (!r.ok) return this.fail(400, 'validation', { errors: { expression: r.error } });
        return this.ok({ result: formatResult(r.value) });
      }
      if (method === 'POST' && route === 'import') return this.ok(this.import(db, body));
      if (method === 'POST' && route === 'import/csv') return this.ok(this.importCsv(db, body));
      if (method === 'PUT' && route === 'settings') {
        for (const [k, v] of Object.entries(body)) db.settings[k] = String(v);
        this.save(db);
        return this.ok({ saved: true });
      }

      // Emprendimientos
      if (seg[0] === 'businesses') {
        if (seg.length === 1 && method === 'POST') return this.createBusiness(db, body);
        if (seg.length === 2 && method === 'PUT') return this.updateBusiness(db, seg[1], body);
        if (seg.length === 2 && method === 'DELETE') return this.deleteBusiness(db, seg[1]);
      }

      // CRUD de entidades
      const table = seg[0];
      if (TABLES.includes(table)) {
        if (seg.length === 1 && method === 'POST') return this.create(db, table, body);
        if (seg.length === 2 && method === 'PUT') return this.update(db, table, seg[1], body);
        if (seg.length === 2 && method === 'DELETE') return this.remove(db, table, seg[1], body);
        if (table === 'events' && seg.length === 3 && seg[2] === 'occurrence' && method === 'POST')
          return this.moveOccurrence(db, Number(seg[1]), body);
        if (seg.length === 3 && seg[2] === 'status' && method === 'POST') return this.setStatus(db, table, seg[1], body);
        if (seg.length === 3 && (seg[2] === 'archive' || seg[2] === 'unarchive') && method === 'POST') {
          return this.setArchived(db, table, seg[1], seg[2] === 'archive');
        }
        if (seg.length === 3 && seg[2] === 'clone' && method === 'POST') return this.clone(db, table, seg[1], body);
      }
    }
    return this.fail(404, 'not_found', { message: `Ruta local desconocida: ${method} /${route}` });
  }

  ok(payload) { return { status: 200, payload }; }
  fail(status, error, extra = {}) { return { status, payload: { error, ...extra } }; }

  // ── Bootstrap ──────────────────────────────────────────────────────────────

  bootstrap(db) {
    const today = todayIso();
    const weekStart = new Date(`${today}T00:00:00`);
    weekStart.setDate(weekStart.getDate() - ((weekStart.getDay() + 6) % 7));
    const weekEnd = new Date(weekStart);
    weekEnd.setDate(weekEnd.getDate() + 6);
    const fmt = (d) => d.toISOString().slice(0, 10);
    const groupCount = (rows) => {
      const m = new Map();
      for (const r of rows) m.set(r.business_id, (m.get(r.business_id) || 0) + 1);
      return [...m.entries()].map(([bid, n]) => ({ business_id: bid, n }));
    };
    const counts = {
      contacts: groupCount(db.contacts.filter((c) => !c.archived)),
      eventsWeek: groupCount(db.events.filter((e) => !e.archived && e.date >= fmt(weekStart) && e.date <= fmt(weekEnd))),
      pendingReminders: groupCount(db.reminders.filter((r) => r.status === 'activo' && !r.archived)),
      activeNotes: groupCount(db.notes.filter((n) => n.status === 'activa' && !n.archived)),
    };
    return this.ok({ businesses: db.businesses, settings: db.settings, today, counts });
  }

  // ── CRUD de entidades ──────────────────────────────────────────────────────

  bizId(body) { return body.business_id ? Number(body.business_id) : null; }

  auditWrite(db, { action, entityType, entityId, before, after, summary }) {
    db.audit_log.push({
      id: ++db.seq.audit_log, ts: nowIso(), actor: String(after?.actor || before?.actor || ''),
      action, entity_type: entityType, entity_id: entityId,
      before_json: before ? JSON.stringify(before) : null,
      after_json: after ? JSON.stringify(after) : null,
      summary: summary || '', undone_by: null,
    });
  }

  create(db, table, body) {
    const ts = nowIso();
    const bizId = this.bizId(body);
    let row;
    if (table === 'contacts') {
      const v = validateContact(body);
      if (!v.ok) return this.fail(400, 'validation', { errors: v.errors, warnings: v.warnings });
      row = { id: ++db.seq.contacts, business_id: bizId, name: String(body.name).trim(),
        phone: normalizePhone(body.phone).digits || String(body.phone).trim(), address: String(body.address ?? '').trim(),
        category: String(body.category ?? 'cliente').trim() || 'cliente', category_detail: String(body.category_detail ?? '').trim() || null,
        note: String(body.note ?? '').trim(), archived: 0, archived_at: null, created_at: ts, updated_at: ts };
    } else if (table === 'events') {
      const v = validateEvent(body);
      if (!v.ok) return this.fail(400, 'validation', { errors: v.errors, warnings: v.warnings });
      row = { id: ++db.seq.events, business_id: bizId, type: String(body.type), title: String(body.title).trim(),
        details: String(body.details ?? '').trim(), date: body.date, start_time: body.start_time,
        end_time: body.end_time || null, duration_min: body.duration_min ? Number(body.duration_min) : null,
        contact_id: body.contact_id ? Number(body.contact_id) : null,
        recurrence: String(body.recurrence || 'none'), recurrence_end: body.recurrence_end || null,
        status: 'pendiente', status_reason: '', status_at: null, archived: 0, archived_at: null, created_at: ts, updated_at: ts };
    } else if (table === 'notes') {
      const v = validateNote(body);
      if (!v.ok) return this.fail(400, 'validation', { errors: v.errors });
      row = { id: ++db.seq.notes, business_id: bizId, title: String(body.title ?? '').trim(), body: String(body.body).trim(),
        contact_id: body.contact_id ? Number(body.contact_id) : null, date: body.date || null,
        status: 'activa', status_reason: '', status_at: null, archived: 0, archived_at: null, created_at: ts, updated_at: ts };
    } else if (table === 'reminders') {
      const v = validateReminder(body);
      if (!v.ok) return this.fail(400, 'validation', { errors: v.errors });
      row = { id: ++db.seq.reminders, business_id: bizId, text: String(body.text).trim(), due_date: body.due_date || null,
        contact_id: body.contact_id ? Number(body.contact_id) : null, entity_type: body.entity_type || null,
        entity_id: body.entity_id ? Number(body.entity_id) : null, status: 'activo', status_reason: '', status_at: null,
        last_fired_at: null, archived: 0, archived_at: null, created_at: ts, updated_at: ts };
    } else {
      const evaluated = evaluate(body.expression);
      const v = validateCalculation(body, evaluated);
      if (!v.ok) return this.fail(400, 'validation', { errors: v.errors });
      row = { id: ++db.seq.calculations, business_id: bizId, expression: String(body.expression).trim(),
        result: formatResult(evaluated.value), label: String(body.label ?? '').trim(),
        contact_id: body.contact_id ? Number(body.contact_id) : null, due_date: body.due_date || null,
        reminder_id: null, archived: 0, archived_at: null, created_at: ts, updated_at: ts };
      // Recordatorio automático del acuerdo (RF-22)
      if (body.create_reminder && body.due_date) {
        const rem = { id: ++db.seq.reminders, business_id: bizId, text: `Cobro/acuerdo: ${row.label || 'Cálculo'} — $${row.result}`,
          due_date: body.due_date, contact_id: row.contact_id, entity_type: 'calculation', entity_id: row.id,
          status: 'activo', status_reason: '', status_at: null, last_fired_at: null, archived: 0, archived_at: null, created_at: ts, updated_at: ts };
        db.reminders.push(rem);
        row.reminder_id = rem.id;
      }
    }
    db[table].push(row);
    const meta = ENTITY[table];
    this.auditWrite(db, { action: 'create', entityType: meta.es, entityId: row.id, after: row,
      summary: `Creó ${meta.es} "${meta.title(row)}"` });
    this.save(db);
    return { status: 201, payload: row };
  }

  moveOccurrence(db, id, body) {
    const row = db.events.find(e => e.id === id);
    if (!row) return this.fail(404, 'not_found');
    const plan = planMove(row,body,linkedReminders(db,'event',id));
    if (plan.error) return this.fail(plan.error,'occurrence',{message:plan.message});
    const before = {...row, __cascade_reminders:plan.reminders.map(r => ({...r}))};
    const ts = nowIso();
    Object.assign(row,{occurrence_moves:plan.moves,updated_at:ts});
    for (const reminder of plan.reminders) Object.assign(reminder,{due_date:body.to,updated_at:ts});
    this.auditWrite(db,{action:'update',entityType:'evento',entityId:id,before,after:row,
      summary:`Movió una cita del ${body.from} al ${body.to}`});
    this.save(db);
    return this.ok({date:body.to,reminders:plan.reminders.length});
  }

  update(db, table, id, body) {
    id = Number(id);
    const row = db[table].find((r) => r.id === id);
    if (!row) return this.fail(404, 'not_found');
    const before = { ...row };
    const merged = { ...row, ...body };
    const ts = nowIso();
    if (table === 'contacts') {
      const v = validateContact(merged);
      if (!v.ok) return this.fail(400, 'validation', { errors: v.errors });
      Object.assign(row, { name: String(merged.name).trim(), phone: normalizePhone(merged.phone).digits || String(merged.phone).trim(),
        address: String(merged.address ?? '').trim(), category: String(merged.category ?? 'cliente').trim() || 'cliente',
        category_detail: String(merged.category_detail ?? '').trim() || null, note: String(merged.note ?? '').trim(), updated_at: ts });
    } else if (table === 'events') {
      if (!readMoves({...merged, occurrence_moves:before.occurrence_moves}))
        return this.fail(409,'occurrence',{message:'La serie tiene fechas reprogramadas incompatibles con este cambio.'});
      const v = validateEvent(merged);
      if (!v.ok) return this.fail(400, 'validation', { errors: v.errors });
      Object.assign(row, { type: String(merged.type), title: String(merged.title).trim(), details: String(merged.details ?? '').trim(),
        date: merged.date, start_time: merged.start_time, end_time: merged.end_time || null,
        duration_min: merged.duration_min == null || merged.duration_min === '' ? null : Number(merged.duration_min),
        contact_id: merged.contact_id ? Number(merged.contact_id) : null,
        recurrence: String(merged.recurrence || 'none'), recurrence_end: merged.recurrence_end || null, updated_at: ts });
    } else if (table === 'notes') {
      const v = validateNote(merged);
      if (!v.ok) return this.fail(400, 'validation', { errors: v.errors });
      Object.assign(row, { title: String(merged.title ?? '').trim(), body: String(merged.body).trim(),
        contact_id: merged.contact_id ? Number(merged.contact_id) : null, date: merged.date || null, updated_at: ts });
    } else if (table === 'reminders') {
      const v = validateReminder(merged);
      if (!v.ok) return this.fail(400, 'validation', { errors: v.errors });
      Object.assign(row, { text: String(merged.text).trim(), due_date: merged.due_date || null,
        contact_id: merged.contact_id ? Number(merged.contact_id) : null, updated_at: ts });
    } else {
      const evaluated = evaluate(merged.expression);
      const v = validateCalculation(merged, evaluated);
      if (!v.ok) return this.fail(400, 'validation', { errors: v.errors });
      Object.assign(row, { expression: String(merged.expression).trim(), result: formatResult(evaluated.value),
        label: String(merged.label ?? '').trim(), contact_id: merged.contact_id ? Number(merged.contact_id) : null,
        due_date: merged.due_date || null, updated_at: ts });
      const wantsReminder = Boolean(merged.create_reminder) && Boolean(merged.due_date);
      if (wantsReminder && row.reminder_id) {
        const reminder = db.reminders.find((r) => r.id === row.reminder_id && r.entity_type === 'calculation' && r.entity_id === row.id);
        if (reminder) Object.assign(reminder, { text: `Cobro/acuerdo: ${row.label || row.expression} — $${row.result}`, due_date: merged.due_date, contact_id: merged.contact_id ? Number(merged.contact_id) : null, updated_at: ts });
      } else if (wantsReminder) {
        const rem = { id: ++db.seq.reminders, business_id: row.business_id, text: `Cobro/acuerdo: ${row.label || row.expression} — $${row.result}`,
          due_date: merged.due_date, contact_id: merged.contact_id ? Number(merged.contact_id) : null, entity_type: 'calculation', entity_id: row.id,
          status: 'activo', status_reason: '', status_at: null, last_fired_at: null, archived: 0, archived_at: null, created_at: ts, updated_at: ts };
        db.reminders.push(rem);
        row.reminder_id = rem.id;
      } else if (row.reminder_id) {
        db.reminders = db.reminders.filter((r) => !(r.id === row.reminder_id && r.entity_type === 'calculation' && r.entity_id === row.id));
        row.reminder_id = null;
      }
    }
    const meta = ENTITY[table];
    this.auditWrite(db, { action: 'update', entityType: meta.es, entityId: id, before, after: { ...row },
      summary: `Editó ${meta.es} "${meta.title(row)}"` });
    this.save(db);
    return this.ok(row);
  }

  remove(db, table, id, body = {}) {
    id = Number(id);
    const idx = db[table].findIndex((r) => r.id === id);
    if (idx < 0) return this.fail(404, 'not_found');
    const before = { ...db[table][idx] };
    // D-SYNC-01: los recordatorios derivados mueren con su entidad; si se borra
    // el recordatorio, solo se despega el vínculo del cálculo (no su historial).
    const type = LINK_TYPE[table];
    const cascade = type ? linkedReminders(db, type, id).map((r) => ({ ...r })) : [];
    for (const r of cascade) db.reminders = db.reminders.filter((x) => x.id !== r.id);
    if (table === 'reminders') {
      for (const c of db.calculations) if (c.reminder_id === id) c.reminder_id = null;
    }
    db[table].splice(idx, 1);
    const meta = ENTITY[table];
    const snap = cascade.length ? { ...before, __cascade_reminders: cascade } : before;
    this.auditWrite(db, { action: 'delete', entityType: meta.es, entityId: id, before: snap,
      summary: `Eliminó ${meta.es} "${meta.title(before)}"${cascade.length ? ` (+${cascade.length} recordatorio(s) vinculado(s))` : ''}` });
    this.save(db);
    return this.ok({ deleted: true, id, cascaded_reminders: cascade.length });
  }

  setStatus(db, table, id, body) {
    id = Number(id);
    const row = db[table].find((r) => r.id === id);
    if (!row) return this.fail(404, 'not_found');
    const v = validateStatus(table.replace(/s$/, ''), String(body.status), String(body.reason ?? ''));
    if (!v.ok) return this.fail(400, 'validation', { errors: v.errors });
    const status = String(body.status);
    const before = { ...row };
    const ts = nowIso();
    Object.assign(row, { status, status_reason: String(body.reason ?? '').trim(),
      status_at: ['pendiente', 'activo', 'activa'].includes(status) ? null : ts, updated_at: ts });
    // D-SYNC-01: el estado del padre manda sobre sus recordatorios derivados.
    const type = LINK_TYPE[table];
    const target = type ? REMINDER_STATUS_CASCADE[type]?.[status] : null;
    const cascade = target
      ? linkedReminders(db, type, id).filter((r) => r.status !== target).map((r) => ({ ...r }))
      : [];
    for (const snap of cascade) {
      const r = db.reminders.find((x) => x.id === snap.id);
      if (!r) continue;
      Object.assign(r, { status: target, status_reason: snap.status_reason,
        status_at: ['pendiente', 'activo', 'activa'].includes(target) ? null : ts, updated_at: ts });
    }
    const meta = ENTITY[table];
    this.auditWrite(db, { action: 'status', entityType: meta.es, entityId: id,
      before: cascade.length ? { ...before, __cascade_reminders: cascade } : before, after: { ...row },
      summary: `${STATUS_LABELS[status] || status} "${meta.title(row)}"${body.reason ? ` — ${body.reason}` : ''}`
        + (cascade.length ? ` (+${cascade.length} recordatorio(s) sincronizado(s))` : '') });
    this.save(db);
    return this.ok({ ...row, cascaded_reminders: cascade.length });
  }

  setArchived(db, table, id, archived) {
    id = Number(id);
    const row = db[table].find((r) => r.id === id);
    if (!row) return this.fail(404, 'not_found');
    const before = { ...row };
    const ts = nowIso();
    const target = archived ? 1 : 0;
    const type = LINK_TYPE[table];
    let snap = before;
    let cascaded = 0;
    if (table === 'reminders' && row.entity_type && LINK_PARENT_TABLE[row.entity_type] && row.entity_id != null) {
      // Desde el recordatorio → la entidad madre sigue el archival (par bidireccional).
      const parentTable = LINK_PARENT_TABLE[row.entity_type];
      const parent = db[parentTable].find((p) => p.id === row.entity_id);
      if (parent && Number(parent.archived || 0) !== target) {
        const parentPrev = { ...parent };
        Object.assign(parent, { archived: target, archived_at: archived ? ts : null, updated_at: ts });
        snap = { ...before, __cascade_parent: { table: parentTable, entityType: row.entity_type, row: parentPrev } };
        cascaded = 1;
      }
    } else if (type) {
      // Desde la entidad → sus recordatorios derivados siguen el archival.
      for (const r of linkedReminders(db, type, id)) {
        if (Number(r.archived || 0) === target) continue;
        const prev = { ...r };
        Object.assign(r, { archived: target, archived_at: archived ? ts : null, updated_at: ts });
        if (cascaded === 0) snap = { ...before, __cascade_reminders: [] };
        snap.__cascade_reminders.push(prev);
        cascaded++;
      }
    }
    Object.assign(row, { archived: target, archived_at: archived ? ts : null, updated_at: ts });
    const meta = ENTITY[table];
    this.auditWrite(db, { action: 'status', entityType: meta.es, entityId: id, before: snap, after: { ...row },
      summary: `${archived ? 'Archivó' : 'Restauró'} ${meta.es} "${meta.title(row)}"${cascaded ? ` (+${cascaded} vínculo(s) sincronizado(s))` : ''}` });
    this.save(db);
    return this.ok({ archived: target, archived_at: row.archived_at, cascaded_reminders: cascaded });
  }

  clone(db, table, id, body = {}) {
    id = Number(id);
    const src = db[table].find((r) => r.id === id);
    if (!src) return this.fail(404, 'not_found');
    const ts = nowIso();
    const copy = { ...src, id: ++db.seq[table], created_at: ts, updated_at: ts };
    if (table === 'events') { copy.status = 'pendiente'; copy.status_reason = ''; copy.status_at = null; copy.title = `${src.title} (copia)`; }
    else if (table === 'notes') { copy.status = 'activa'; copy.title = src.title ? `${src.title} (copia)` : ''; }
    else if (table === 'reminders') { copy.status = 'activo'; copy.text = `${src.text} (copia)`; }
    else if (table === 'calculations') { copy.label = src.label ? `${src.label} (copia)` : ''; copy.due_date = null; copy.reminder_id = null; }
    else if (table === 'contacts') { copy.name = `${src.name} (copia)`; }
    db[table].push(copy);
    const meta = ENTITY[table];
    this.auditWrite(db, { action: 'create', entityType: meta.es, entityId: copy.id, after: copy,
      summary: `Clonó ${meta.es} "${meta.title(src)}"` });
    this.save(db);
    return { status: 201, payload: copy };
  }

  // ── Listado / calendario / búsqueda / pendientes ──────────────────────────

  list(db, table, q) {
    const bizId = q.get('business') ? (db.businesses.find((b) => b.key === q.get('business'))?.id ?? -1) : null;
    const search = (q.get('q') || '').trim().toLowerCase();
    const category = q.get('category');
    const archived = q.get('archived') === '1' ? 1 : 0;
    const limit = Math.min(Number(q.get('limit')) || 500, 1000);
    let rows = db[table].filter((r) => (r.archived || 0) === archived);
    if (bizId !== null) rows = rows.filter((r) => r.business_id === bizId);
    if (search) {
      rows = rows.filter((r) => {
        const hay = table === 'contacts' ? `${r.name} ${r.phone} ${r.address} ${r.note}`
          : table === 'events' ? r.title
          : table === 'notes' ? `${r.title} ${r.body}`
          : table === 'reminders' ? r.text
          : `${r.label} ${r.expression}`;
        return hay.toLowerCase().includes(search);
      });
    }
    if (category) rows = rows.filter((r) => r.category === category);
    if (table === 'reminders') {
      rows.sort((a, b) => {
        const order = (s) => (s === 'activo' ? 0 : s === 'pausado' ? 1 : 2);
        return order(a.status) - order(b.status) || (a.due_date || 'z').localeCompare(b.due_date || 'z') || b.id - a.id;
      });
    } else {
      rows = rows.slice().reverse(); // más recientes primero (LIKE id DESC)
    }
    const withBiz = rows.map((r) => {
      const contact = r.contact_id ? db.contacts.find((c) => c.id === r.contact_id) : null;
      return {
        ...r,
        business_key: db.businesses.find((b) => b.id === r.business_id)?.key ?? null,
        contact_name: contact?.name ?? null,
        contact_phone: contact?.phone ?? null,
      };
    });
    return this.ok({ items: withBiz.slice(0, limit) });
  }

  calendar(db, q) {
    const from = q.get('from');
    const to = q.get('to');
    if (!from || !to) return this.fail(400, 'missing_range', { message: 'from y to son obligatorios' });
    const bizId = q.get('business') ? (db.businesses.find((b) => b.key === q.get('business'))?.id ?? -1) : null;
    const inRange = (d) => d >= from && d <= to;
    const items = [];
    for (const e of db.events.filter((e) => !e.archived && (bizId === null || e.business_id === bizId))) {
      const base = { kind: 'event', id: e.id,
        business_key: db.businesses.find((b) => b.id === e.business_id)?.key ?? null,
        start_time: e.start_time, end_time: e.end_time, duration_min: e.duration_min, type: e.type,
        title: e.title, status: e.status, status_reason: e.status_reason,
        contact_name: e.contact_id ? db.contacts.find((c) => c.id === e.contact_id)?.name ?? null : null,
        contact_id: e.contact_id };
      if ((e.recurrence || 'none') === 'none') {
        if (inRange(e.date)) items.push({ ...base, date: e.date });
      } else {
        for (const occ of calendarDates(e, from, to)) items.push({ ...base, date:occ.date,
          original_date:occ.original, business_id:e.business_id, recurrence:e.recurrence, recurring:true });
      }
    }
    for (const n of db.notes.filter((n) => !n.archived && ['activa', 'resuelta'].includes(n.status) && n.date && inRange(n.date) && (bizId === null || n.business_id === bizId))) {
      items.push({ kind: 'note', id: n.id, business_key: db.businesses.find((b) => b.id === n.business_id)?.key ?? null,
        date: n.date, start_time: null, title: n.title || n.body.slice(0, 60), status: n.status, status_reason: n.status_reason });
    }
    for (const r of db.reminders.filter((r) => !r.archived && ['activo', 'pausado'].includes(r.status) && r.due_date && inRange(r.due_date) && (bizId === null || r.business_id === bizId))) {
      items.push({ kind: 'reminder', id: r.id, business_key: db.businesses.find((b) => b.id === r.business_id)?.key ?? null,
        date: r.due_date, start_time: null, title: r.text, status: r.status, status_reason: r.status_reason });
    }
    for (const k of db.calculations.filter((k) => !k.archived && k.due_date && inRange(k.due_date) && (bizId === null || k.business_id === bizId))) {
      // D-SYNC-01: el ítem del cálculo desaparece del calendario cuando su
      // recordatorio está cerrado o archivado (ya no debe "seguir apareciendo").
      const link = k.reminder_id != null ? db.reminders.find((r) => r.id === k.reminder_id) : null;
      if (link && (link.archived || REMINDER_CLOSED.includes(link.status))) continue;
      items.push({ kind: 'calculation', id: k.id, business_key: db.businesses.find((b) => b.id === k.business_id)?.key ?? null,
        date: k.due_date, start_time: null, title: k.label || `Pago ${k.result}`, status: 'pendiente', status_reason: '' });
    }
    items.sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.start_time || '').localeCompare(b.start_time || ''));
    return this.ok({ items });
  }

  search(db, q) {
    const term = (q.get('q') || '').trim();
    if (term.length < 2) return this.ok({ items: [] });
    const bizId = q.get('business') ? (db.businesses.find((b) => b.key === q.get('business'))?.id ?? -1) : null;
    const candidates = [];
    const businessKey = (id) => db.businesses.find((b) => b.id === id)?.key ?? null;
    for (const c of db.contacts.filter((c) => !c.archived && (bizId === null || c.business_id === bizId))) {
      candidates.push({ entity: 'contact', id: c.id, title: c.name, subtitle: c.phone,
        badge: c.category || 'contacto', business_key: businessKey(c.business_id),
        searchText: `${c.name} ${c.phone} ${c.address} ${c.note}` });
    }
    for (const e of db.events.filter((e) => !e.archived && (bizId === null || e.business_id === bizId))) {
      candidates.push({ entity: 'event', id: e.id, title: e.title, subtitle: `${e.date} ${e.start_time}`,
        badge: e.type, business_key: businessKey(e.business_id), searchText: `${e.title} ${e.details}` });
    }
    for (const n of db.notes.filter((n) => !n.archived && (bizId === null || n.business_id === bizId))) {
      candidates.push({ entity: 'note', id: n.id, title: n.title || n.body.slice(0, 60), subtitle: n.date || '',
        badge: 'nota', business_key: businessKey(n.business_id), searchText: `${n.title} ${n.body}` });
    }
    for (const r of db.reminders.filter((r) => !r.archived && (bizId === null || r.business_id === bizId))) {
      candidates.push({ entity: 'reminder', id: r.id, title: r.text, subtitle: r.due_date || '', badge: 'recordatorio',
        business_key: businessKey(r.business_id), searchText: r.text });
    }
    for (const k of db.calculations.filter((k) => !k.archived && (bizId === null || k.business_id === bizId))) {
      candidates.push({ entity: 'calculation', id: k.id, title: k.label || k.expression,
        subtitle: `${k.expression} = $${k.result}`, badge: 'cálculo',
        business_key: businessKey(k.business_id), searchText: `${k.label || ''} ${k.expression}` });
    }
    const items = candidates
      .map((item) => ({ item, match: matchSearch(term, item.searchText) }))
      .filter(({ match }) => match)
      .map(({ item, match }) => {
        const { searchText, ...result } = item;
        return { ...result, approximate: match.approximate };
      })
      .sort((a, b) => Number(a.approximate) - Number(b.approximate));
    return this.ok({ items });
  }

  dueToday(db, q) {
    const today = todayIso();
    const bizId = q.get('business') ? (db.businesses.find((b) => b.key === q.get('business'))?.id ?? -1) : null;
    const rows = db.reminders
      .filter((r) => r.status === 'activo' && !r.archived && (bizId === null || r.business_id === bizId))
      .sort((a, b) => (a.due_date || 'z').localeCompare(b.due_date || 'z') || a.id - b.id)
      .map((r) => ({ ...r,
        business_key: db.businesses.find((b) => b.id === r.business_id)?.key ?? null,
        business_name: db.businesses.find((b) => b.id === r.business_id)?.name ?? null,
        contact_name: r.contact_id ? db.contacts.find((c) => c.id === r.contact_id)?.name ?? null : null }));
    const overdue = rows.filter((r) => r.due_date && r.due_date < today);
    const now = rows.filter((r) => r.due_date === today);
    const upcoming = rows.filter((r) => r.due_date && r.due_date > today);
    const undated = rows.filter((r) => !r.due_date);
    return this.ok({ today, overdue, now, upcoming, undated, total: rows.length });
  }

  // ── Audit / undo ───────────────────────────────────────────────────────────

  audit(db, q) {
    const limit = Math.min(Math.max(Number(q.get('limit')) || 20, 5), 150);
    const page = Math.max(Number(q.get('page')) || 1, 1);
    const sorted = [...db.audit_log].sort((a, b) => b.id - a.id);
    const last = sorted.find((a) => a.action !== 'undo' && a.undone_by == null);
    const start = (page - 1) * limit;
    return this.ok({ items: sorted.slice(start, start + limit), total: sorted.length, page, limit, undoableId: last?.id ?? null });
  }

  auditDelete(db, body) {
    const ids = (body.ids || []).map(Number);
    if (!ids.length) return this.fail(400, 'validation', { errors: { ids: 'Seleccioná registros.' } });
    let removed = 0;
    for (const id of ids) {
      const idx = db.audit_log.findIndex((a) => a.id === id);
      if (idx >= 0) { db.audit_log.splice(idx, 1); removed++; }
    }
    this.save(db);
    return this.ok({ removed });
  }

  /**
   * Restaura los vínculos capturados en el snapshot del audit (D-SYNC-01):
   * __cascade_reminders (filas previas del recordatorio) y __cascade_parent
   * {table, row} (cuando la acción vino desde el recordatorio).
   */
  restoreCascade(db, snap) {
    for (const r of Array.isArray(snap?.__cascade_reminders) ? snap.__cascade_reminders : []) {
      const i = db.reminders.findIndex((x) => x.id === r.id);
      if (i >= 0) db.reminders[i] = { ...db.reminders[i], ...r };
      else db.reminders.push({ ...r });
      if (r.entity_type === 'calculation' && r.entity_id != null) {
        const c = db.calculations.find((x) => x.id === r.entity_id);
        if (c) c.reminder_id = r.id;
      }
    }
    const p = snap?.__cascade_parent;
    if (p?.table && p?.row && Array.isArray(db[p.table])) {
      const i = db[p.table].findIndex((x) => x.id === p.row.id);
      if (i >= 0) db[p.table][i] = { ...db[p.table][i], ...p.row };
      else db[p.table].push({ ...p.row });
    }
  }

  undo(db) {
    const sorted = [...db.audit_log].sort((a, b) => b.id - a.id);
    const entry = sorted.find((a) => a.action !== 'undo' && a.action !== 'import' && a.undone_by == null);
    if (!entry) return this.fail(400, 'nothing_to_undo', { message: 'No hay cambios para deshacer.' });
    const table = { contacto: 'contacts', evento: 'events', nota: 'notes', recordatorio: 'reminders', cálculo: 'calculations' }[entry.entity_type]
      || TABLES.find((t) => ENTITY[t].es === entry.entity_type);
    const before = entry.before_json ? JSON.parse(entry.before_json) : null;
    const after = entry.after_json ? JSON.parse(entry.after_json) : null;
    let summary = '';
    if (entry.action === 'create' && after) {
      const idx = db[table]?.findIndex((r) => r.id === after.id);
      if (idx >= 0) db[table].splice(idx, 1);
      // D-SYNC-01: deshacer el alta retira también el recordatorio derivado.
      const type = LINK_TYPE[table];
      if (type) {
        db.reminders = db.reminders.filter((r) => !(r.entity_type === type && Number(r.entity_id) === after.id));
      }
      if (table === 'reminders') {
        for (const c of db.calculations) if (c.reminder_id === after.id) c.reminder_id = null;
      }
      summary = `Deshecho: ${entry.summary}`;
    } else if (entry.action === 'delete' && before) {
      // Vínculos primero, después la entidad (puede referenciarlos).
      this.restoreCascade(db, before);
      db[table].push(before);
      if (table === 'reminders' && before.entity_type === 'calculation' && before.entity_id != null) {
        const c = db.calculations.find((x) => x.id === before.entity_id);
        if (c) c.reminder_id = before.id;
      }
      summary = `Deshecho: ${entry.summary}`;
    } else if (before) {
      const idx = db[table]?.findIndex((r) => r.id === before.id);
      const { __cascade_reminders, __cascade_parent, ...restored } = before;
      if (idx >= 0) db[table][idx] = restored;
      this.restoreCascade(db, before);
      summary = `Deshecho: ${entry.summary}`;
    }
    entry.undone_by = ++db.seq.audit_log;
    this.auditWrite(db, { action: 'undo', entityType: entry.entity_type, entityId: entry.entity_id,
      before: null, after: { undone: entry.id }, summary });
    this.save(db);
    return this.ok({ undone: true, summary });
  }

  // ── Export / import ────────────────────────────────────────────────────────

  export(db, q) {
    const format = q.get('format') || 'json';
    const parts = (q.get('parts') || '').split(',').filter(Boolean);
    const all = {
      businesses: db.businesses, contacts: db.contacts, events: db.events,
      notes: db.notes, reminders: db.reminders, calculations: db.calculations,
    };
    if (format === 'json') {
      if (!parts.length) return this.ok({ ...all, exported_at: nowIso(), version: 1 });
      const out = {};
      for (const p of parts) if (all[p]) out[p] = all[p];
      return this.ok(out);
    }
    if (format === 'csv') {
      if (parts.length !== 1) return this.fail(400, 'validation', { message: 'CSV exige una sola parte.' });
      const rows = all[parts[0]] || [];
      if (!rows.length) return this.ok('');
      const headers = Object.keys(rows[0]);
      const esc = (v) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
      return this.ok([headers.join(','), ...rows.map((r) => headers.map((h) => esc(r[h])).join(','))].join('\n'));
    }
    if (format === 'xml') {
      if (parts.length !== 1) return this.fail(400, 'validation', { message: 'XML exige una sola parte.' });
      const rows = all[parts[0]] || [];
      const esc = (v) => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const xml = [`<?xml version="1.0" encoding="UTF-8"?>`, `<${parts[0]}>`];
      for (const r of rows) {
        xml.push(`  <${parts[0].replace(/s$/, '')}>`);
        for (const [k, v] of Object.entries(r)) xml.push(`    <${k}>${esc(v)}</${k}>`);
        xml.push(`  </${parts[0].replace(/s$/, '')}>`);
      }
      xml.push(`</${parts[0]}>`);
      return this.ok(xml.join('\n'));
    }
    return this.fail(400, 'validation', { message: 'Formato no soportado.' });
  }

  import(db, body) {
    const data = body?.data || {};
    const parts = body?.parts || Object.keys(TABLES);
    if (parts.includes('events') && Array.isArray(data.events) && data.events.some(e => !e || !readMoves(e)))
      return this.fail(400,'validation',{message:'Hay fechas reprogramadas inválidas.'});
    const ts = nowIso();
    let imported = 0;
    for (const table of parts) {
      if (!TABLES.includes(table) || !Array.isArray(data[table])) continue;
      for (const row of data[table]) {
        const copy = { ...row, id: ++db.seq[table], created_at: ts, updated_at: ts };
        db[table].push(copy);
        imported++;
      }
    }
    this.auditWrite(db, { action: 'import', entityType: 'datos', entityId: null, before: null,
      after: { parts }, summary: `Importó ${imported} registro(s)` });
    this.save(db);
    return this.ok({ imported: true, imported_count: imported, parts });
  }

  importCsv(db, body) {
    const entity = body?.entity;
    const text = String(body?.text || '');
    if (!TABLES.includes(entity)) return this.fail(400, 'validation', { message: 'Entidad no soportada.' });
    const lines = text.split(/\r?\n/).filter((l) => l.trim());
    if (lines.length < 2) return this.fail(400, 'validation', { message: 'CSV vacío.' });
    const headers = lines[0].split(',').map((h) => h.trim());
    const errors = [];
    const imported = [];
    const ts = nowIso();
    for (let i = 1; i < lines.length; i++) {
      const cells = lines[i].split(',').map((c) => c.trim());
      const item = {};
      headers.forEach((h, j) => { item[h] = cells[j] ?? ''; });
      if (entity === 'contacts') {
        const bcol = item.business || item.emprendimiento;
        let bid = null;
        if (bcol) {
          const b = db.businesses.find((x) => x.key === bcol || x.name.toLowerCase() === bcol.toLowerCase());
          if (b) bid = b.id;
        }
        if (bcol && !bid) { errors.push({ line: i + 1, error: 'sin emprendimiento válido' }); continue; }
        const payload = { business_id: bid, name: item.name, phone: item.phone, address: item.address || '',
          category: item.category || 'cliente', note: item.note || '' };
        const v = validateContact(payload);
        if (!v.ok) { errors.push({ line: i + 1, error: Object.values(v.errors).join('; ') }); continue; }
        const wa = normalizePhone(payload.phone);
        db.contacts.push({ id: ++db.seq.contacts, business_id: bid, name: String(payload.name).trim(), phone: wa.digits,
          address: payload.address, category: payload.category, category_detail: null, note: payload.note,
          archived: 0, archived_at: null, created_at: ts, updated_at: ts });
        imported.push(1);
      }
    }
    this.auditWrite(db, { action: 'import', entityType: 'datos', entityId: null, before: null,
      after: { entity, imported: imported.length }, summary: `Import CSV ${entity}: ${imported.length} fila(s)` });
    this.save(db);
    return this.ok({ imported: imported.length, errors });
  }

  // ── Emprendimientos ────────────────────────────────────────────────────────

  createBusiness(db, body) {
    const name = String(body?.name ?? '').trim();
    const accent = String(body?.accent ?? '').trim();
    if (name.length < 2 || name.length > 60) return this.fail(400, 'validation', { errors: { name: 'El nombre es obligatorio (2-60 caracteres).' } });
    if (!/^#[0-9a-fA-F]{6}$/.test(accent)) return this.fail(400, 'validation', { errors: { accent: 'Color inválido (#RRGGBB).' } });
    let key = bizKey(name);
    let n = 2;
    while (db.businesses.some((b) => b.key === key)) key = `${bizKey(name)}-${n++}`;
    const row = { id: ++db.seq.businesses, key, name, tagline: String(body?.tagline ?? '').trim(),
      accent, logo: body?.logo || null, emoji: body?.emoji || null, work_hours: body?.work_hours || null, created_at: nowIso() };
    db.businesses.push(row);
    this.auditWrite(db, { action: 'create', entityType: 'emprendimiento', entityId: row.id, after: row, summary: `Creó emprendimiento "${name}"` });
    this.save(db);
    return { status: 201, payload: row };
  }

  updateBusiness(db, id, body) {
    id = Number(id);
    const row = db.businesses.find((b) => b.id === id);
    if (!row) return this.fail(404, 'not_found');
    const before = { ...row };
    if (body.name !== undefined) {
      const name = String(body.name).trim();
      if (name.length < 2 || name.length > 60) return this.fail(400, 'validation', { errors: { name: 'El nombre es obligatorio (2-60 caracteres).' } });
      row.name = name;
    }
    if (body.accent !== undefined) {
      if (!/^#[0-9a-fA-F]{6}$/.test(String(body.accent))) return this.fail(400, 'validation', { errors: { accent: 'Color inválido.' } });
      row.accent = String(body.accent);
    }
    if (body.tagline !== undefined) row.tagline = String(body.tagline).trim();
    if (body.logo !== undefined) row.logo = body.logo;
    if (body.emoji !== undefined) {
      if (body.emoji && String(body.emoji).length > 8) return this.fail(400, 'validation', { errors: { emoji: 'Máximo 8 caracteres.' } });
      row.emoji = body.emoji || null;
    }
    if (body.work_hours !== undefined) row.work_hours = body.work_hours || null;
    this.auditWrite(db, { action: 'update', entityType: 'emprendimiento', entityId: id, before, after: { ...row },
      summary: `Editó emprendimiento "${row.name}"` });
    this.save(db);
    return this.ok(row);
  }

  deleteBusiness(db, id) {
    id = Number(id);
    const idx = db.businesses.findIndex((b) => b.id === id);
    if (idx < 0) return this.fail(404, 'not_found');
    const row = db.businesses[idx];
    // D-32: se puede eliminar TODOS — solo se bloquea si tiene contenido cargado.
    for (const table of TABLES) {
      const n = db[table].filter((r) => r.business_id === id).length;
      if (n) return this.fail(409, 'conflict', { message: `"${row.name}" tiene ${n} registro(s). Vacialo antes de eliminarlo.` });
    }
    db.businesses.splice(idx, 1);
    this.auditWrite(db, { action: 'delete', entityType: 'emprendimiento', entityId: id, before: row,
      summary: `Eliminó emprendimiento "${row.name}"` });
    this.save(db);
    return this.ok({ deleted: true, id });
  }
}

export const localApi = new LocalApi('gvag-local-db-v1');
