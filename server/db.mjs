/**
 * kairos-agenda — server/db.mjs
 *
 * SQLite nativo (node:sqlite, D-09). Esquema completo, migraciones incrementales
 * (user_version), seed de emprendimientos y helpers de audit log / undo.
 */
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const SCHEMA_VERSION = 10;

let db = null;

export function nowIso() {
  // Hora local en formato ISO con offset — la clienta trabaja con su hora visible.
  const d = new Date();
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const pad = (n) => String(Math.trunc(Math.abs(n))).padStart(2, '0');
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
    `${sign}${pad(off / 60)}:${pad(off % 60)}`
  );
}

export function todayIso() {
  return nowIso().slice(0, 10);
}

let activeDbPath = '';

export function getDb(dbPath) {
  activeDbPath = dbPath;
  if (db) return db;
  mkdirSync(dirname(dbPath), { recursive: true });
  db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA journal_mode = WAL;');
  migrate(db);
  return db;
}

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS businesses (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      key        TEXT NOT NULL UNIQUE,
      name       TEXT NOT NULL,
      tagline    TEXT DEFAULT '',
      accent     TEXT NOT NULL DEFAULT '#C6A15B',
      logo       TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS contacts (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      business_id INTEGER NOT NULL REFERENCES businesses(id),
      name        TEXT NOT NULL,
      phone       TEXT NOT NULL,
      address     TEXT DEFAULT '',
      category    TEXT NOT NULL DEFAULT 'cliente',
      note        TEXT DEFAULT '',
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_contacts_business ON contacts(business_id, name);

    CREATE TABLE IF NOT EXISTS events (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      business_id   INTEGER NOT NULL REFERENCES businesses(id),
      type          TEXT NOT NULL CHECK (type IN ('evento','reunion','entrega','live','cita','bloque')),
      title         TEXT NOT NULL,
      details       TEXT DEFAULT '',
      date          TEXT NOT NULL,
      start_time    TEXT NOT NULL,
      end_time      TEXT,
      duration_min  INTEGER,
      contact_id    INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
      status        TEXT NOT NULL DEFAULT 'pendiente'
                    CHECK (status IN ('pendiente','confirmado','completado','cancelado')),
      status_reason TEXT DEFAULT '',
      status_at     TEXT,
      created_at    TEXT NOT NULL,
      updated_at    TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_events_date ON events(date, start_time);
    CREATE INDEX IF NOT EXISTS idx_events_business ON events(business_id, date);

    CREATE TABLE IF NOT EXISTS notes (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      business_id   INTEGER NOT NULL REFERENCES businesses(id),
      title         TEXT DEFAULT '',
      body          TEXT NOT NULL,
      contact_id    INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
      date          TEXT,
      status        TEXT NOT NULL DEFAULT 'activa'
                    CHECK (status IN ('activa','resuelta','cancelada')),
      status_reason TEXT DEFAULT '',
      status_at     TEXT,
      created_at    TEXT NOT NULL,
      updated_at    TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_notes_date ON notes(date);
    CREATE INDEX IF NOT EXISTS idx_notes_business ON notes(business_id);

    CREATE TABLE IF NOT EXISTS reminders (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      business_id   INTEGER NOT NULL REFERENCES businesses(id),
      text          TEXT NOT NULL,
      due_date      TEXT,
      contact_id    INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
      entity_type   TEXT CHECK (entity_type IN ('event','note','calculation')),
      entity_id     INTEGER,
      status        TEXT NOT NULL DEFAULT 'activo'
                    CHECK (status IN ('activo','pausado','resuelto','cancelado')),
      status_reason TEXT DEFAULT '',
      status_at     TEXT,
      last_fired_at TEXT,
      created_at    TEXT NOT NULL,
      updated_at    TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_reminders_status ON reminders(status, due_date);
    CREATE INDEX IF NOT EXISTS idx_reminders_business ON reminders(business_id);

    CREATE TABLE IF NOT EXISTS calculations (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      business_id INTEGER NOT NULL REFERENCES businesses(id),
      expression  TEXT NOT NULL,
      result      TEXT NOT NULL,
      label       TEXT DEFAULT '',
      contact_id  INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
      due_date    TEXT,
      reminder_id INTEGER REFERENCES reminders(id) ON DELETE SET NULL,
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_calculations_business ON calculations(business_id);

    CREATE TABLE IF NOT EXISTS audit_log (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      ts          TEXT NOT NULL,
      actor       TEXT NOT NULL DEFAULT '',
      action      TEXT NOT NULL CHECK (action IN ('create','update','delete','status','undo','import')),
      entity_type TEXT NOT NULL,
      entity_id   INTEGER,
      before_json TEXT,
      after_json  TEXT,
      summary     TEXT NOT NULL DEFAULT '',
      undone_by   INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_log(ts DESC);

    CREATE TABLE IF NOT EXISTS settings (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS attachments (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      business_id    INTEGER REFERENCES businesses(id),
      entity_type    TEXT NOT NULL CHECK (entity_type IN ('note','reminder')),
      entity_id      INTEGER NOT NULL,
      stored_name    TEXT NOT NULL,
      original_name  TEXT NOT NULL,
      display_name   TEXT NOT NULL,
      mime           TEXT NOT NULL DEFAULT 'application/octet-stream',
      size           INTEGER NOT NULL DEFAULT 0,
      created_at     TEXT NOT NULL,
      updated_at     TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_attachments_entity ON attachments(entity_type, entity_id);
  `);

  const v = db.prepare('PRAGMA user_version').get().user_version;
  if (v < SCHEMA_VERSION) {
    // Migraciones incrementales (expand → backfill → contract).
    const ensureColumns = (table, cols) => {
      const existing = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
      for (const [name, def] of Object.entries(cols)) {
        if (!existing.includes(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${def};`);
      }
    };
    ensureColumns('businesses', { logo: 'TEXT', emoji: 'TEXT' });
    for (const table of ['contacts', 'events', 'notes', 'reminders', 'calculations']) {
      ensureColumns(table, { archived: 'INTEGER NOT NULL DEFAULT 0', archived_at: 'TEXT' });
    }
    ensureColumns('contacts', { category_detail: 'TEXT' });
    // v5: recurrencia de eventos (RF-55)
    ensureColumns('events', { recurrence: "TEXT NOT NULL DEFAULT 'none'", recurrence_end: 'TEXT' });
    const auditCols = db.prepare('PRAGMA table_info(audit_log)').all().map((c) => c.name);
    if (!auditCols.includes('undone_by')) {
      db.exec('ALTER TABLE audit_log ADD COLUMN undone_by INTEGER;');
    }
    // v6 (D-32): business_id nullable — la agenda es 100% operable sin emprendimientos.
    // SQLite no soporta ALTER COLUMN: recreate con copia de datos (expand-migrate-contract).
    if (v < 6) {
      const nullableBiz = {
        contacts: {
          create: `CREATE TABLE contacts_v6 (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            business_id INTEGER REFERENCES businesses(id),
            name        TEXT NOT NULL,
            phone       TEXT NOT NULL,
            address     TEXT DEFAULT '',
            category    TEXT NOT NULL DEFAULT 'cliente',
            category_detail TEXT,
            note        TEXT DEFAULT '',
            archived    INTEGER NOT NULL DEFAULT 0,
            archived_at TEXT,
            created_at  TEXT NOT NULL,
            updated_at  TEXT NOT NULL
          )`,
          indexes: [
            'CREATE INDEX IF NOT EXISTS idx_contacts_business ON contacts(business_id, name)',
            'CREATE INDEX IF NOT EXISTS idx_contacts_archived ON contacts(archived)',
          ],
        },
        events: {
          create: `CREATE TABLE events_v6 (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            business_id   INTEGER REFERENCES businesses(id),
            type          TEXT NOT NULL CHECK (type IN ('evento','reunion','entrega','live','cita','bloque')),
            title         TEXT NOT NULL,
            details       TEXT DEFAULT '',
            date          TEXT NOT NULL,
            start_time    TEXT NOT NULL,
            end_time      TEXT,
            duration_min  INTEGER,
            contact_id    INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
            status        TEXT NOT NULL DEFAULT 'pendiente'
                          CHECK (status IN ('pendiente','confirmado','completado','cancelado')),
            status_reason TEXT DEFAULT '',
            status_at     TEXT,
            recurrence    TEXT NOT NULL DEFAULT 'none',
            recurrence_end TEXT,
            archived      INTEGER NOT NULL DEFAULT 0,
            archived_at   TEXT,
            created_at    TEXT NOT NULL,
            updated_at    TEXT NOT NULL
          )`,
          indexes: [
            'CREATE INDEX IF NOT EXISTS idx_events_date ON events(date, start_time)',
            'CREATE INDEX IF NOT EXISTS idx_events_business ON events(business_id, date)',
            'CREATE INDEX IF NOT EXISTS idx_events_archived ON events(archived)',
          ],
        },
        notes: {
          create: `CREATE TABLE notes_v6 (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            business_id   INTEGER REFERENCES businesses(id),
            title         TEXT DEFAULT '',
            body          TEXT NOT NULL,
            contact_id    INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
            date          TEXT,
            status        TEXT NOT NULL DEFAULT 'activa'
                          CHECK (status IN ('activa','resuelta','cancelada')),
            status_reason TEXT DEFAULT '',
            status_at     TEXT,
            archived      INTEGER NOT NULL DEFAULT 0,
            archived_at   TEXT,
            created_at    TEXT NOT NULL,
            updated_at    TEXT NOT NULL
          )`,
          indexes: [
            'CREATE INDEX IF NOT EXISTS idx_notes_date ON notes(date)',
            'CREATE INDEX IF NOT EXISTS idx_notes_business ON notes(business_id)',
            'CREATE INDEX IF NOT EXISTS idx_notes_archived ON notes(archived)',
          ],
        },
        reminders: {
          create: `CREATE TABLE reminders_v6 (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            business_id   INTEGER REFERENCES businesses(id),
            text          TEXT NOT NULL,
            due_date      TEXT,
            contact_id    INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
            entity_type   TEXT CHECK (entity_type IN ('event','note','calculation')),
            entity_id     INTEGER,
            status        TEXT NOT NULL DEFAULT 'activo'
                          CHECK (status IN ('activo','pausado','resuelto','cancelado')),
            status_reason TEXT DEFAULT '',
            status_at     TEXT,
            last_fired_at TEXT,
            archived      INTEGER NOT NULL DEFAULT 0,
            archived_at   TEXT,
            created_at    TEXT NOT NULL,
            updated_at    TEXT NOT NULL
          )`,
          indexes: [
            'CREATE INDEX IF NOT EXISTS idx_reminders_status ON reminders(status, due_date)',
            'CREATE INDEX IF NOT EXISTS idx_reminders_business ON reminders(business_id)',
            'CREATE INDEX IF NOT EXISTS idx_reminders_archived ON reminders(archived)',
          ],
        },
        calculations: {
          create: `CREATE TABLE calculations_v6 (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            business_id INTEGER REFERENCES businesses(id),
            expression  TEXT NOT NULL,
            result      TEXT NOT NULL,
            label       TEXT DEFAULT '',
            contact_id  INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
            due_date    TEXT,
            reminder_id INTEGER REFERENCES reminders(id) ON DELETE SET NULL,
            archived    INTEGER NOT NULL DEFAULT 0,
            archived_at TEXT,
            created_at  TEXT NOT NULL,
            updated_at  TEXT NOT NULL
          )`,
          indexes: [
            'CREATE INDEX IF NOT EXISTS idx_calculations_business ON calculations(business_id)',
            'CREATE INDEX IF NOT EXISTS idx_calculations_archived ON calculations(archived)',
          ],
        },
      };
      db.exec('PRAGMA foreign_keys = OFF;');
      for (const [table, def] of Object.entries(nullableBiz)) {
        const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
        db.exec(`DROP TABLE IF EXISTS ${table}_v6; ${def.create};`);
        db.exec(`INSERT INTO ${table}_v6 (${cols.join(', ')}) SELECT ${cols.join(', ')} FROM ${table};`);
        db.exec(`DROP TABLE ${table};`);
        db.exec(`ALTER TABLE ${table}_v6 RENAME TO ${table};`);
        for (const idx of def.indexes) db.exec(idx);
      }
      const fkIssues = db.prepare('PRAGMA foreign_key_check').all();
      db.exec('PRAGMA foreign_keys = ON;');
      if (fkIssues.length) throw new Error(`migración v6: violaciones de integridad: ${fkIssues.length}`);
    }
    // v7: puente WhatsApp de recordatorios — dedupe diario por recordatorio,
    // espejo de last_fired_at (Web Push) para no competir entre canales. Va
    // DESPUÉS del recreate v6: ese bloque recrea la tabla sin columnas nuevas.
    ensureColumns('reminders', { last_wa_at: 'TEXT' });
    // v8 (homologación kairos→gv 2026-10-07): horario de atención POR
    // emprendimiento — JSON {start, end, days}. El aviso fuera-de-horario usa
    // el del emprendimiento destino y cae al global si el negocio no define uno.
    ensureColumns('businesses', { work_hours: 'TEXT' });
    // v9: metadata de adjuntos para notas/recordatorios; archivos en data/uploads.
    // v10: sparse date overrides, NULL on existing series.
    ensureColumns('events', { occurrence_moves: 'TEXT' });
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION};`);
  }

  seedBusinesses(db);
  seedSettings(db);
  repairLinkedReminders(db);
}

// ── Sincronía padre ↔ recordatorio (D-SYNC-01) ───────────────────────────────
// El recordatorio derivado (entity_type/entity_id) nace y muere con su entidad
// (event/note/calculation). Toda mutación del padre se replica en el vínculo y
// los snapshots viajan dentro del audit (__cascade_*) para que UN solo "Deshacer"
// restaure padre + vínculos. Reglas completas: apps/<app>/docs/DECISIONES.md.

export const LINK_PARENTS = { event: 'events', note: 'notes', calculation: 'calculations' };

/** Recordatorios derivados de una entidad. */
export function linkedReminders(dbc, entityType, entityId) {
  return dbc
    .prepare('SELECT * FROM reminders WHERE entity_type = ? AND entity_id = ?')
    .all(entityType, Number(entityId));
}

/**
 * Restaura los vínculos capturados en `before.__cascade_reminders` (filas previas
 * a la operación) y `before.__cascade_parent` {table, row} (cuando la acción vino
 * desde el recordatorio). Inserta si la fila ya no existe, actualiza si existe.
 */
function restoreCascade(dbc, before) {
  const rows = Array.isArray(before?.__cascade_reminders) ? before.__cascade_reminders : [];
  for (const r of rows) {
    if (dbc.prepare('SELECT 1 FROM reminders WHERE id = ?').get(r.id)) restoreUpdate(dbc, 'reminders', r);
    else reinsert(dbc, 'reminders', r);
    rebindCalc(dbc, r);
  }
  const parent = before?.__cascade_parent;
  if (parent?.table && parent?.row && LINK_PARENTS[parent.entityType]) {
    if (dbc.prepare(`SELECT 1 FROM ${parent.table} WHERE id = ?`).get(parent.row.id)) {
      restoreUpdate(dbc, parent.table, parent.row);
    } else {
      reinsert(dbc, parent.table, parent.row);
    }
  }
}

/**
 * Re-vincula calculations.reminder_id tras restaurar un recordatorio: el FK
 * ON DELETE SET NULL lo anuló al borrarlo y el audit del cálculo no lo cubría.
 */
function rebindCalc(dbc, reminder) {
  if (reminder?.entity_type !== 'calculation' || !reminder.entity_id) return;
  dbc.prepare('UPDATE calculations SET reminder_id = ? WHERE id = ?')
    .run(reminder.id, reminder.entity_id);
}

/** Retira los recordatorios derivados de una entidad (borrado o deshacer de alta). */
export function deleteLinkedReminders(dbc, entityType, entityId) {
  const rows = linkedReminders(dbc, entityType, entityId);
  for (const r of rows) dbc.prepare('DELETE FROM reminders WHERE id = ?').run(r.id);
  return rows.length;
}

/**
 * Normalización idempotente de vínculos (sin audit): liquida el residuo del bug
 * previo a la cascada (2026-10-08) sin operaciones manuales.
 *  1. borra recordatorios huérfanos (entity_type apunta a una fila inexistente)
 *  2. dedupe: un solo recordatorio por cálculo (conserva el vinculado o el último)
 *  3. recalcula calculations.reminder_id (colgante → NULL; sin vínculo → re-vincula)
 *  4. replica archivado y estado terminal del padre en el vínculo (solo hacia
 *     cerrado: nunca reabre algo que el usuario cerró a mano)
 * Corre en cada arranque (getDb) y tras cada importación.
 */
export function repairLinkedReminders(db) {
  let changed = 0;
  for (const [type, table] of Object.entries(LINK_PARENTS)) {
    changed += db.prepare(
      `DELETE FROM reminders WHERE entity_type = ?
        AND (entity_id IS NULL OR NOT EXISTS (SELECT 1 FROM ${table} p WHERE p.id = reminders.entity_id))`,
    ).run(type).changes;
  }

  const dupes = db.prepare(
    `SELECT entity_id FROM reminders WHERE entity_type = 'calculation' AND entity_id IS NOT NULL
     GROUP BY entity_id HAVING COUNT(*) > 1`,
  ).all();
  for (const d of dupes) {
    const calc = db.prepare('SELECT reminder_id FROM calculations WHERE id = ?').get(d.entity_id);
    const ids = db.prepare(`SELECT id FROM reminders WHERE entity_type = 'calculation' AND entity_id = ? ORDER BY id`)
      .all(d.entity_id).map((r) => r.id);
    const keep = calc?.reminder_id && ids.includes(calc.reminder_id) ? calc.reminder_id : Math.max(...ids);
    for (const id of ids) {
      if (id !== keep) changed += db.prepare('DELETE FROM reminders WHERE id = ?').run(id).changes;
    }
  }

  changed += db.prepare(
    `UPDATE calculations
        SET reminder_id = (SELECT r.id FROM reminders r WHERE r.entity_type = 'calculation' AND r.entity_id = calculations.id)
      WHERE EXISTS (SELECT 1 FROM reminders r WHERE r.entity_type = 'calculation' AND r.entity_id = calculations.id)
        AND reminder_id IS NOT (SELECT r.id FROM reminders r WHERE r.entity_type = 'calculation' AND r.entity_id = calculations.id)`,
  ).run().changes;
  changed += db.prepare(
    `UPDATE calculations SET reminder_id = NULL
      WHERE reminder_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM reminders r WHERE r.entity_type = 'calculation' AND r.entity_id = calculations.id)`,
  ).run().changes;

  const ts = nowIso();
  for (const [type, table] of Object.entries(LINK_PARENTS)) {
    changed += db.prepare(
      `UPDATE reminders SET archived = 1, archived_at = COALESCE(archived_at, ?), updated_at = ?
        WHERE entity_type = ? AND archived = 0
          AND EXISTS (SELECT 1 FROM ${table} p WHERE p.id = reminders.entity_id AND p.archived = 1)`,
    ).run(ts, ts, type).changes;
    changed += db.prepare(
      `UPDATE reminders SET archived = 0, archived_at = NULL, updated_at = ?
        WHERE entity_type = ? AND archived = 1
          AND EXISTS (SELECT 1 FROM ${table} p WHERE p.id = reminders.entity_id AND p.archived = 0)`,
    ).run(ts, type).changes;
  }
  // Estado terminal del padre → vínculo cerrado (solo hacia cerrado).
  const STATUS_RULES = [
    { type: 'event', table: 'events', col: 'status', pairs: [["cancelado", 'cancelado'], ["completado", 'resuelto']] },
    { type: 'note', table: 'notes', col: 'status', pairs: [["cancelada", 'cancelado'], ["resuelta", 'resuelto']] },
  ];
  for (const rule of STATUS_RULES) {
    for (const [parentStatus, reminderStatus] of rule.pairs) {
      changed += db.prepare(
        `UPDATE reminders SET status = ?, status_at = COALESCE(status_at, ?), updated_at = ?
          WHERE entity_type = ? AND status NOT IN ('resuelto', 'cancelado')
            AND EXISTS (SELECT 1 FROM ${rule.table} p WHERE p.id = reminders.entity_id AND p.${rule.col} = ?)`,
      ).run(reminderStatus, ts, ts, rule.type, parentStatus).changes;
    }
  }
  return changed;
}

function seedBusinesses(db) {
  const row = db.prepare('SELECT COUNT(*) AS n FROM businesses').get();
  if (row.n > 0) return;
  const ins = db.prepare(
    'INSERT INTO businesses (key, name, tagline, accent, emoji, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  );
  const ts = nowIso();
  // D-32: la agenda arranca SIN emprendimientos — la vista General es plenamente
  // operable y crear emprendimientos es opcional. Seed opt-in vía data/seed.json.
  let seed = [];
  try {
    const seedPath = join(dirname(activeDbPath), 'seed.json');
    if (existsSync(seedPath)) {
      const custom = JSON.parse(readFileSync(seedPath, 'utf8'));
      if (Array.isArray(custom) && custom.length) seed = custom;
    }
  } catch { /* seed default */ }
  for (const b of seed) {
    ins.run(b.key, b.name, b.tagline ?? '', b.accent ?? '#B8923F', b.emoji ?? null, ts);
  }
}

function seedSettings(db) {
  const defaults = {
    operator_name: '',
    operators: '[]',
    active_operator: '',
    work_hours: JSON.stringify({ start: '09:00', end: '22:00', days: [1, 2, 3, 4, 5, 6] }),
    wa_default_message: '',
    gv_contact_web: 'https://gentlevanguard.github.io',
    gv_contact_wa: '',
  };
  const ins = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(defaults)) ins.run(k, v);
}

// ── Audit log + undo (D-10) ──────────────────────────────────────────────────

export const AUDIT_ENTITIES = {
  contact: { table: 'contacts', label: 'Contacto' },
  event: { table: 'events', label: 'Evento' },
  note: { table: 'notes', label: 'Nota' },
  reminder: { table: 'reminders', label: 'Recordatorio' },
  calculation: { table: 'calculations', label: 'Cálculo' },
  business: { table: 'businesses', label: 'Emprendimiento' },
};

export function writeAudit(dbc, { actor, action, entityType, entityId, before, after, summary }) {
  return dbc.prepare(
    `INSERT INTO audit_log (ts, actor, action, entity_type, entity_id, before_json, after_json, summary)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    nowIso(),
    actor ?? '',
    action,
    entityType,
    entityId ?? null,
    before ? JSON.stringify(before) : null,
    after ? JSON.stringify(after) : null,
    summary ?? '',
  );
}

/**
 * Deshace la última operación NO-undo registrada en audit_log.
 * Devuelve {undone: true, summary} | {undone: false, reason}.
 */
export function undoLast(dbc) {
  const last = dbc
    .prepare("SELECT * FROM audit_log WHERE action != 'undo' AND undone_by IS NULL ORDER BY id DESC LIMIT 1")
    .get();
  if (!last) return { undone: false, reason: 'No hay cambios para deshacer.' };

  const meta = AUDIT_ENTITIES[last.entity_type];
  if (!meta) return { undone: false, reason: 'Operación no reversible.' };
  const before = last.before_json ? JSON.parse(last.before_json) : null;
  const after = last.after_json ? JSON.parse(last.after_json) : null;

  let restored = null;
  if (last.action === 'create') {
    // El "before" implícito es la inexistencia: deshacer = eliminar la fila creada.
    // Cascada D-SYNC-01: el recordatorio derivado creado junto con la entidad
    // también se retira (si no, quedaría huérfano mintiendo en calendario).
    deleteLinkedReminders(dbc, last.entity_type, last.entity_id);
    dbc.prepare(`DELETE FROM ${meta.table} WHERE id = ?`).run(last.entity_id);
    restored = null;
  } else if (last.action === 'delete') {
    if (!before) return { undone: false, reason: 'Snapshot previo ausente.' };
    // Vínculos primero: el padre puede traer reminder_id que los referencia (FK).
    restoreCascade(dbc, before);
    restored = reinsert(dbc, meta.table, before);
  } else if (last.action === 'update' || last.action === 'status') {
    if (!before) return { undone: false, reason: 'Snapshot previo ausente.' };
    restored = restoreUpdate(dbc, meta.table, before);
    restoreCascade(dbc, before);
  } else if (last.action === 'import') {
    return { undone: false, reason: 'Una importación no puede deshacerse automáticamente.' };
  }

  const undoEntry = writeAudit(dbc, {
    actor: last.actor,
    action: 'undo',
    entityType: last.entity_type,
    entityId: last.entity_id,
    before: after,
    after: restored,
    summary: `Deshecho: ${last.summary}`,
  });
  // Marcar la entrada original como consumida para que no se deshaga dos veces (D-10).
  dbc.prepare('UPDATE audit_log SET undone_by = ? WHERE id = ?').run(undoEntry.lastInsertRowid, last.id);
  return { undone: true, summary: last.summary, entityId: restored?.id ?? null };
}

function columnsOf(dbc, table) {
  return dbc.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
}

function reinsert(dbc, table, row) {
  const cols = columnsOf(dbc, table).filter((c) => row[c] !== undefined);
  const placeholders = cols.map(() => '?').join(', ');
  const info = dbc
    .prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${placeholders})`)
    .run(...cols.map((c) => row[c]));
  return { ...row, id: Number(info.lastInsertRowid) };
}

function restoreUpdate(dbc, table, before) {
  const cols = columnsOf(dbc, table).filter((c) => before[c] !== undefined && c !== 'id');
  const assignments = cols.map((c) => `${c} = ?`).join(', ');
  dbc.prepare(`UPDATE ${table} SET ${assignments} WHERE id = ?`).run(
    ...cols.map((c) => before[c]),
    before.id,
  );
  return before;
}

// ── Settings ─────────────────────────────────────────────────────────────────

export function getSettings(dbc) {
  const rows = dbc.prepare('SELECT key, value FROM settings').all();
  const out = {};
  for (const r of rows) out[r.key] = r.value;
  return out;
}

export function setSetting(dbc, key, value) {
  dbc.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run(key, value);
}
