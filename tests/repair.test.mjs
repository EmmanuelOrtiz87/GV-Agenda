/**
 * GV Agenda — tests/repair.test.mjs · D-SYNC-01
 * repairLinkedReminders(): normalización idempotente de vínculos huérfanos,
 * recordatorios duplicados, reminder_id colgante y archivado/estado del padre.
 * Son los residuos que dejó el bug previo a la cascada (2026-10-08): liquida
 * datos existentes sin operaciones manuales.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'gv-repair-'));
const { getDb, repairLinkedReminders, nowIso } = await import('../server/db.mjs');
const db = getDb(join(dir, 'repair.db'));

after(() => {
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows lock */ }
});

const ts = nowIso();

test('liquida recordatorios huérfanos (entity_type apunta a fila inexistente)', () => {
  db.prepare(`INSERT INTO reminders (business_id, text, due_date, entity_type, entity_id, status, created_at, updated_at)
              VALUES (NULL, 'Huérfano sin dueño', '2026-10-01', 'calculation', 424242, 'activo', ?, ?)`)
    .run(ts, ts);
  const orphanId = db.prepare("SELECT id FROM reminders WHERE text = 'Huérfano sin dueño'").get().id;
  const changed = repairLinkedReminders(db);
  assert.ok(changed >= 1);
  assert.equal(db.prepare('SELECT 1 FROM reminders WHERE id = ?').get(orphanId), undefined);
});

test('re-vincula reminder_id colgante y limpia el que apunta a otra entidad', () => {
  const calc = db.prepare(`INSERT INTO calculations (business_id, expression, result, label, due_date, created_at, updated_at)
                           VALUES (NULL, '100+10', '110', 'Repair re-link', '2026-10-25', ?, ?)`).run(ts, ts);
  const calcId = Number(calc.lastInsertRowid);
  const rem = db.prepare(`INSERT INTO reminders (business_id, text, due_date, entity_type, entity_id, status, created_at, updated_at)
                          VALUES (NULL, 'Cobro repair', '2026-10-25', 'calculation', ?, 'activo', ?, ?)`)
    .run(calcId, ts, ts);
  const remId = Number(rem.lastInsertRowid);
  // reminder_id colgante (apunta a un recordatorio inexistente) — se fuerza con
  // FKs apagadas porque en operación normal el propio FK lo anula al borrar.
  db.exec('PRAGMA foreign_keys = OFF');
  db.prepare('UPDATE calculations SET reminder_id = 999999 WHERE id = ?').run(calcId);
  db.exec('PRAGMA foreign_keys = ON');
  assert.equal(db.prepare('SELECT reminder_id FROM calculations WHERE id = ?').get(calcId).reminder_id, 999999);

  repairLinkedReminders(db);
  assert.equal(db.prepare('SELECT reminder_id FROM calculations WHERE id = ?').get(calcId).reminder_id, remId);

  // y si se borra el recordatorio, el vínculo queda en NULL (no mintiendo)
  db.prepare('DELETE FROM reminders WHERE id = ?').run(remId);
  repairLinkedReminders(db);
  assert.equal(db.prepare('SELECT reminder_id FROM calculations WHERE id = ?').get(calcId).reminder_id, null);
});

test('dedupe: un solo recordatorio por cálculo (conserva el vinculado)', () => {
  const calc = db.prepare(`INSERT INTO calculations (business_id, expression, result, label, due_date, reminder_id, created_at, updated_at)
                           VALUES (NULL, '50*2', '100', 'Repair dedupe', '2026-10-25', NULL, ?, ?)`).run(ts, ts);
  const calcId = Number(calc.lastInsertRowid);
  const ids = [];
  for (const text of ['Duplicado A', 'Duplicado B']) {
    const info = db.prepare(`INSERT INTO reminders (business_id, text, due_date, entity_type, entity_id, status, created_at, updated_at)
                             VALUES (NULL, ?, '2026-10-25', 'calculation', ?, 'activo', ?, ?)`).run(text, calcId, ts, ts);
    ids.push(Number(info.lastInsertRowid));
  }
  repairLinkedReminders(db);
  const remaining = db.prepare("SELECT id FROM reminders WHERE entity_type = 'calculation' AND entity_id = ?").all(calcId);
  assert.equal(remaining.length, 1);
  // el que sobrevive es coherente con calculations.reminder_id
  assert.equal(db.prepare('SELECT reminder_id FROM calculations WHERE id = ?').get(calcId).reminder_id, remaining[0].id);
});

test('replica archivado y estado terminal del padre en el vínculo', () => {
  const ts2 = nowIso();
  const biz = db.prepare(`INSERT INTO businesses (key, name, created_at) VALUES ('repair-biz', 'Repair Biz', ?)`).run(ts2);
  const bizId = Number(biz.lastInsertRowid);

  // cálculo archivado con recordatorio activo → el vínculo se archiva
  const calc = db.prepare(`INSERT INTO calculations (business_id, expression, result, label, due_date, archived, created_at, updated_at)
                           VALUES (?, '7+3', '10', 'Repair archive', '2026-10-25', 1, ?, ?)`).run(bizId, ts2, ts2);
  const calcId = Number(calc.lastInsertRowid);
  db.prepare(`INSERT INTO reminders (business_id, text, due_date, entity_type, entity_id, status, archived, created_at, updated_at)
              VALUES (?, 'Vínculo activo', '2026-10-25', 'calculation', ?, 'activo', 0, ?, ?)`).run(bizId, calcId, ts2, ts2);

  // evento cancelado con recordatorio activo → el vínculo se cierra
  const ev = db.prepare(`INSERT INTO events (business_id, type, title, date, start_time, status, created_at, updated_at)
                         VALUES (?, 'cita', 'Cita repair', '2026-10-25', '10:00', 'cancelado', ?, ?)`).run(bizId, ts2, ts2);
  db.prepare(`INSERT INTO reminders (business_id, text, due_date, entity_type, entity_id, status, created_at, updated_at)
              VALUES (?, 'Vínculo de cita', '2026-10-25', 'event', ?, 'activo', ?, ?)`).run(bizId, Number(ev.lastInsertRowid), ts2, ts2);

  repairLinkedReminders(db);

  const calcRem = db.prepare("SELECT * FROM reminders WHERE entity_type = 'calculation' AND entity_id = ?").get(calcId);
  assert.equal(calcRem.archived, 1);
  const evRem = db.prepare("SELECT * FROM reminders WHERE entity_type = 'event' AND entity_id = ?").get(Number(ev.lastInsertRowid));
  assert.equal(evRem.status, 'cancelado');
});
