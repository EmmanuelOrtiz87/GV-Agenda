/**
 * GV Agenda — tests/api.test.mjs · Integración end-to-end contra el server real
 * (proceso hijo con DB temporal): CRUD, calendario compuesto, cálculo+recordatorio,
 * estados con motivo, audit/undo, settings, export/import.
 */
import { test, before, after } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { availableLoopbackPort } from './available-port.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
let child;
let base;
let dataDir;

const api = async (path, { method = 'GET', body } = {}) => {
  const res = await fetch(`${base}/api/${path}`, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
};

before(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'kairos-api-test-'));
  const port = await availableLoopbackPort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['server/server.mjs'], {
    cwd: ROOT,
    env: {
      ...process.env,
      KAIROS_PORT: String(port),
      KAIROS_DATA_DIR: join(dataDir, 'data'),
      KAIROS_RUNTIME_DIR: join(dataDir, 'runtime'),
      KAIROS_HOST: '127.0.0.1',
    },
    stdio: 'ignore',
    windowsHide: true,
    windowsHide: true,
  });
  // esperar health
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok) {
        // D-32: seed vacío — los tests crean sus emprendimientos explícitamente.
        await api('businesses', { method: 'POST', body: { name: 'Test Biz', accent: '#123456' } });
        await api('businesses', { method: 'POST', body: { name: 'Cliente Biz', accent: '#654321' } });
        return;
      }
    } catch { /* aún no */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('el server no arrancó');
});

after(() => {
  child?.kill();
  try { rmSync(dataDir, { recursive: true, force: true }); } catch { /* windows lock */ }
});

test('health y bootstrap con seed de emprendimientos', async () => {
  const health = await api('health');
  assert.equal(health.json.ok, true);
  const boot = await api('bootstrap');
  assert.equal(boot.json.businesses.length, 2);
  assert.deepEqual(boot.json.businesses.map((b) => b.key), ['test-biz', 'cliente-biz']);
  assert.ok(boot.json.settings.work_hours);
});

test('CRUD de contactos con validación', async () => {
  const bad = await api('contacts', { method: 'POST', body: { business_id: 1, name: 'X', phone: 'no' } });
  assert.equal(bad.status, 400);
  assert.ok(bad.json.errors.name);

  const ok = await api('contacts', { method: 'POST', body: { business_id: 1, name: 'Boutique Test', phone: '11 5555 4444', category: 'mayorista', actor: 'Tester' } });
  assert.equal(ok.status, 201);
  assert.equal(ok.json.phone, '1155554444');

  const upd = await api(`contacts/${ok.json.id}`, { method: 'PUT', body: { name: 'Boutique Test SA', actor: 'Tester' } });
  assert.equal(upd.json.name, 'Boutique Test SA');

  const list = await api('contacts?business=test-biz');
  assert.ok(list.json.items.some((c) => c.id === ok.json.id));

  const del = await api(`contacts/${ok.json.id}`, { method: 'DELETE', body: {} });
  assert.equal(del.json.deleted, true);
});

test('evento → calendario compuesto → estado con motivo', async () => {
  const ev = await api('events', { method: 'POST', body: { business_id: 1, type: 'entrega', title: 'Entrega test', date: '2026-10-07', start_time: '10:00', end_time: '12:00' } });
  assert.equal(ev.status, 201);

  const cal = await api('calendar?from=2026-10-01&to=2026-10-31&business=test-biz');
  assert.ok(cal.json.items.some((i) => i.kind === 'event' && i.title === 'Entrega test'));

  const noMotivo = await api(`events/${ev.json.id}/status`, { method: 'POST', body: { status: 'cancelado', reason: '' } });
  assert.equal(noMotivo.status, 400);

  const cancelado = await api(`events/${ev.json.id}/status`, { method: 'POST', body: { status: 'cancelado', reason: 'se reprogramó', actor: 'Tester' } });
  assert.equal(cancelado.json.status, 'cancelado');
  assert.ok(cancelado.json.status_at);
});

test('cálculo con porcentaje → recordatorio vinculado (RF-21/22)', async () => {
  const bad = await api('calculations', { method: 'POST', body: { business_id: 1, expression: '2++', label: 'x' } });
  assert.equal(bad.status, 400);

  const ok = await api('calculations', {
    method: 'POST',
    body: { business_id: 1, expression: '(1500+21%)*2', label: 'Venta test', due_date: '2026-10-10', create_reminder: true, actor: 'Tester' },
  });
  assert.equal(ok.json.result, '3630');
  assert.ok(ok.json.reminder_id);

  const rem = await api(`reminders/${ok.json.reminder_id}`);
  assert.equal(rem.json.status, 'activo');
  assert.equal(rem.json.entity_type, 'calculation');

  const due = await api('reminders/due-today');
  const all = [...due.json.overdue, ...due.json.now, ...due.json.upcoming, ...due.json.undated];
  assert.ok(all.some((r) => r.id === ok.json.reminder_id));
});

test('búsqueda global tipada (RF-23/24)', async () => {
  await api('contacts', { method: 'POST', body: { business_id: 1, name: 'María Pérez', phone: '1155512345' } });
  const s = await api('search?q=venta');
  const kinds = s.json.items.map((i) => i.entity);
  assert.ok(kinds.includes('calculation'));
  assert.ok(kinds.includes('reminder'));
  const typoSearch = await api('search?q=marai');
  assert.equal(typoSearch.json.items[0].approximate, true);
});

test('audit + deshacer último cambio (RF-25/26, D-10)', async () => {
  const audit = await api('audit?limit=5');
  assert.ok(audit.json.items.length >= 3);
  const undoable = audit.json.undoableId;

  const undo = await api('undo', { method: 'POST', body: {} });
  assert.equal(undo.json.undone, true);
  // el nuevo último accionable es distinto del anterior
  const audit2 = await api('audit?limit=1');
  assert.notEqual(audit2.json.undoableId, undoable);
});

test('settings: horario laboral configurable (RF-44)', async () => {
  const bad = await api('settings', { method: 'PUT', body: { work_hours: JSON.stringify({ start: '22:00', end: '09:00', days: [1] }) } });
  assert.equal(bad.status, 400);
  const ok = await api('settings', { method: 'PUT', body: { operator_name: 'Tester', work_hours: JSON.stringify({ start: '08:00', end: '20:00', days: [1, 2, 3] }) } });
  assert.equal(ok.json.operator_name, 'Tester');
  // restaurar default para otros tests
  await api('settings', { method: 'PUT', body: { work_hours: JSON.stringify({ start: '09:00', end: '22:00', days: [1, 2, 3, 4, 5, 6] }) } });
});

test('export → import roundtrip (RF-40)', async () => {
  const exp = await api('export');
  assert.ok(exp.json.contacts.length >= 0);
  assert.ok(exp.json.businesses.length === 2);
  const imp = await api('import', { method: 'POST', body: { data: exp.json, actor: 'Tester' } });
  assert.equal(imp.json.imported, true);
  const after = await api('contacts');
  assert.ok(after.json.items.length >= 0);
});

test('estáticos: index y recursos de marca', async () => {
  const index = await fetch(`${base}/`);
  assert.equal(index.status, 200);
  const logo = await fetch(`${base}/assets/brand/gv/gv-icon-official.png`);
  assert.equal(logo.status, 200);
  // path traversal bloqueado
  const trav = await fetch(`${base}/..%2f..%2fserver%2fserver.mjs`);
  assert.ok([200, 403, 404].includes(trav.status));
  const body = trav.status === 200 ? await trav.text() : '';
  assert.ok(!body.includes('createServer'));
});

// ── D-SYNC-01: sincronía padre ↔ recordatorio ────────────────────────────────

test('D-SYNC-01: borrar el cálculo elimina su recordatorio de TODAS las secciones', async () => {
  const calc = await api('calculations', {
    method: 'POST',
    body: { business_id: 1, expression: '2000+10%', label: 'Cascada borrar', due_date: '2026-10-20', create_reminder: true, actor: 'Tester' },
  });
  assert.equal(calc.status, 201);
  const remId = calc.json.reminder_id;
  assert.ok(remId);

  // estaba en pendientes y en el calendario
  const due1 = await api('reminders/due-today');
  const all1 = [...due1.json.overdue, ...due1.json.now, ...due1.json.upcoming, ...due1.json.undated];
  assert.ok(all1.some((r) => r.id === remId));

  const del = await api(`calculations/${calc.json.id}`, { method: 'DELETE', body: {} });
  assert.equal(del.json.cascaded_reminders, 1);

  // ya no existe en ninguna parte
  const gone = await api(`reminders/${remId}`);
  assert.equal(gone.status, 404);
  const due2 = await api('reminders/due-today');
  const all2 = [...due2.json.overdue, ...due2.json.now, ...due2.json.upcoming, ...due2.json.undated];
  assert.ok(!all2.some((r) => r.id === remId));
  const cal = await api('calendar?from=2026-10-01&to=2026-10-31');
  assert.ok(!cal.json.items.some((i) => i.kind === 'reminder' && i.id === remId));
  assert.ok(!cal.json.items.some((i) => i.kind === 'calculation' && i.id === calc.json.id));

  // un UNICO deshacer restaura cálculo + recordatorio con el vínculo intacto
  const undo = await api('undo', { method: 'POST', body: {} });
  assert.equal(undo.json.undone, true);
  const remBack = await api(`reminders/${remId}`);
  assert.equal(remBack.status, 200);
  assert.equal(remBack.json.status, 'activo');
  const calcBack = await api(`calculations/${calc.json.id}`);
  assert.equal(calcBack.status, 200);
  assert.equal(calcBack.json.reminder_id, remId);
});

test('D-SYNC-01: archivar es bidireccional en el par cálculo ↔ recordatorio', async () => {
  const calc = await api('calculations', {
    method: 'POST',
    body: { business_id: 1, expression: '500*2', label: 'Cascada archivar', due_date: '2026-10-21', create_reminder: true, actor: 'Tester' },
  });
  const remId = calc.json.reminder_id;

  await api(`calculations/${calc.json.id}/archive`, { method: 'POST', body: { actor: 'Tester' } });
  const remArch = await api(`reminders/${remId}`);
  assert.equal(remArch.json.archived, 1);

  // se restaura desde el recordatorio y el cálculo vuelve
  await api(`reminders/${remId}/unarchive`, { method: 'POST', body: { actor: 'Tester' } });
  const calcBack = await api(`calculations/${calc.json.id}`);
  assert.equal(calcBack.json.archived, 0);

  // y al revés: archivar desde el recordatorio archiva el cálculo
  await api(`reminders/${remId}/archive`, { method: 'POST', body: { actor: 'Tester' } });
  const calcArch = await api(`calculations/${calc.json.id}`);
  assert.equal(calcArch.json.archived, 1);
  await api(`calculations/${calc.json.id}/unarchive`, { method: 'POST', body: { actor: 'Tester' } });
});

test('D-SYNC-01: el estado del padre cierra y reabre su recordatorio (+ undo)', async () => {
  const ev = await api('events', {
    method: 'POST',
    body: { business_id: 1, type: 'cita', title: 'Cita con vínculo', date: '2026-10-22', start_time: '11:00', actor: 'Tester' },
  });
  const rem = await api('reminders', {
    method: 'POST',
    body: { business_id: 1, text: 'Preparar la cita con vínculo', due_date: '2026-10-22', entity_type: 'event', entity_id: ev.json.id, actor: 'Tester' },
  });
  assert.equal(rem.status, 201);

  // cancelar el evento cancela el vínculo (motivo obligatorio)
  const cancel = await api(`events/${ev.json.id}/status`, { method: 'POST', body: { status: 'cancelado', reason: 'se reprogramó', actor: 'Tester' } });
  assert.equal(cancel.status, 200);
  assert.equal(cancel.json.cascaded_reminders, 1);
  const r1 = await api(`reminders/${rem.json.id}`);
  assert.equal(r1.json.status, 'cancelado');

  // completar no aplica (ya cancelado) → reabrir con undo
  const undo = await api('undo', { method: 'POST', body: {} });
  assert.equal(undo.json.undone, true);
  const r2 = await api(`reminders/${rem.json.id}`);
  assert.equal(r2.json.status, 'activo');
  const evBack = await api(`events/${ev.json.id}`);
  assert.equal(evBack.json.status, 'pendiente');

  // limpieza: borrar el evento retira también el vínculo
  const del = await api(`events/${ev.json.id}`, { method: 'DELETE', body: {} });
  assert.equal(del.json.cascaded_reminders, 1);
  assert.equal((await api(`reminders/${rem.json.id}`)).status, 404);
});

test('D-SYNC-01: borrar el recordatorio despega el cálculo y cerrarlo lo oculta del calendario', async () => {
  const calc = await api('calculations', {
    method: 'POST',
    body: { business_id: 1, expression: '100+5%', label: 'Cascada unlink', due_date: '2026-10-23', create_reminder: true, actor: 'Tester' },
  });
  const remId = calc.json.reminder_id;

  // resolver el recordatorio → el ítem del cálculo desaparece del calendario
  await api(`reminders/${remId}/status`, { method: 'POST', body: { status: 'resuelto', actor: 'Tester' } });
  const cal1 = await api('calendar?from=2026-10-01&to=2026-10-31');
  assert.ok(!cal1.json.items.some((i) => i.kind === 'calculation' && i.id === calc.json.id));
  assert.ok(!cal1.json.items.some((i) => i.kind === 'reminder' && i.id === remId));

  // borrar el recordatorio desde Recordatorios → el cálculo queda sin vínculo
  const del = await api(`reminders/${remId}`, { method: 'DELETE', body: {} });
  assert.equal(del.json.deleted, true);
  const calcAfter = await api(`calculations/${calc.json.id}`);
  assert.equal(calcAfter.json.reminder_id, null);
  const cal2 = await api('calendar?from=2026-10-01&to=2026-10-31');
  assert.ok(cal2.json.items.some((i) => i.kind === 'calculation' && i.id === calc.json.id));

  await api(`calculations/${calc.json.id}`, { method: 'DELETE', body: {} });
});

test('mover una ocurrencia y deshacer conserva serie, contexto, contacto y aviso', async () => {
  const { checkOccurrence } = await import('./occurrence-contract.mjs');
  const {backup,dates,reminders,rid,move,before,id} = await checkOccurrence(api);
  const fixture = new DatabaseSync(join(dataDir,'data','gv-agenda.db'));
  try {
    fixture.exec("CREATE TRIGGER reject_move BEFORE INSERT ON audit_log BEGIN SELECT RAISE(ABORT, 'simulated audit failure'); END");
    assert.equal((await api('events/'+id+'/occurrence',{method:'POST',body:move})).status,500);
  } finally {
    fixture.exec('DROP TRIGGER IF EXISTS reject_move');
    fixture.close();
  }
  assert.deepEqual(await dates(),before);
  assert.deepEqual(await reminders(),[[rid,move.from]]);
  const bad = structuredClone(backup);
  bad.events.at(-1).occurrence_moves = '{"invalid":"2030-01-08"}';
  assert.equal((await api('import',{method:'POST',body:{data:bad}})).status,400);
  assert.deepEqual(await dates(),before);
  assert.equal((await api('import',{method:'POST',body:{data:backup}})).status,200);
  assert.deepEqual(await dates(),[before[0],move.to,...before.slice(2)]);
  assert.deepEqual(await reminders(),[[rid,move.to]]);
});
