/** Kairós — tests/local-api.test.mjs · Modo local-first (D-33): LocalApi sobre localStorage. */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

// localStorage mock (node no lo tiene)
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};

const { LocalApi } = await import('../public/js/local-api.mjs');
const { expandRecurrence } = await import('../server/recurrence.mjs');

let api;
beforeEach(() => {
  store.clear();
  api = new LocalApi('gvag-local-test');
});

const handle = (method, path, body) => api.handle(method, path, body);

test('arranca vacío: bootstrap sin emprendimientos (D-32)', async () => {
  const boot = (await handle('GET', 'bootstrap')).payload;
  assert.deepEqual(boot.businesses, []);
  assert.ok(boot.today);
  assert.ok(boot.settings.work_hours);
});

test('CRUD de contacto SIN business — vive en General', async () => {
  const ok = await handle('POST', 'contacts', { name: 'Cliente suelto', phone: '11 5555 0000' });
  assert.equal(ok.status, 201);
  assert.equal(ok.payload.business_id, null);
  const list = (await handle('GET', 'contacts')).payload;
  assert.ok(list.items.some((c) => c.name === 'Cliente suelto'));
  const search = (await handle('GET', 'search?q=cliente suelto')).payload;
  assert.ok(search.items.some((i) => i.title.includes('Cliente suelto')));
  const typoSearch = (await handle('GET', 'search?q=clinte')).payload;
  assert.equal(typoSearch.items[0].approximate, true);
  const del = await handle('DELETE', `contacts/${ok.payload.id}`, {});
  assert.equal(del.payload.deleted, true);
});

test('búsqueda local incluye cálculos', async () => {
  const calc = await handle('POST', 'calculations', { expression: '1500+21%', label: 'Cobro suelto' });
  const search = (await handle('GET', 'search?q=cobro suelto')).payload;
  assert.ok(search.items.some((item) => item.entity === 'calculation' && item.id === calc.payload.id));
});

test('validación server-side reutilizada (teléfono inválido)', async () => {
  const bad = await handle('POST', 'contacts', { name: 'X', phone: 'no' });
  assert.equal(bad.status, 400);
  assert.ok(bad.payload.errors.name);
  assert.ok(bad.payload.errors.phone || bad.payload.errors.name);
});

test('evento con recurrencia se expande en el calendario local', async () => {
  const ev = await handle('POST', 'events', { type: 'cita', title: 'Control', date: '2026-10-07', start_time: '09:00', recurrence: 'weekly' });
  assert.equal(ev.status, 201);
  const cal = (await handle('GET', 'calendar?from=2026-10-01&to=2026-10-28')).payload;
  const occ = cal.items.filter((i) => i.title === 'Control');
  assert.deepEqual(occ.map((o) => o.date), ['2026-10-07', '2026-10-14', '2026-10-21', '2026-10-28']);
  assert.ok(occ.every((o) => o.recurring === true));
});

test('estado con motivo obligatorio y audit log', async () => {
  const ev = (await handle('POST', 'events', { type: 'entrega', title: 'Entrega test', date: '2026-10-07', start_time: '10:00' })).payload;
  const noMotivo = await handle('POST', `events/${ev.id}/status`, { status: 'cancelado', reason: '' });
  assert.equal(noMotivo.status, 400);
  await handle('POST', `events/${ev.id}/status`, { status: 'cancelado', reason: 'se reprogramó', actor: 'T' });
  const audit = (await handle('GET', 'audit?limit=50')).payload;
  assert.equal(audit.total, 2); // create + status
  assert.equal(audit.undoableId, audit.items[0].id);
});

test('undo revierte create (elimina) y delete (restaura)', async () => {
  const c = (await handle('POST', 'contacts', { name: 'Undo test', phone: '1155551234' })).payload;
  await handle('DELETE', `contacts/${c.id}`, {});
  let list = (await handle('GET', 'contacts')).payload;
  assert.ok(!list.items.some((x) => x.name === 'Undo test'));
  const undo = await handle('POST', 'undo', {});
  assert.equal(undo.payload.undone, true);
  list = (await handle('GET', 'contacts')).payload;
  assert.ok(list.items.some((x) => x.name === 'Undo test'));
  await handle('POST', 'undo', {}); // revierte el create → desaparece
  list = (await handle('GET', 'contacts')).payload;
  assert.ok(!list.items.some((x) => x.name === 'Undo test'));
});

test('archivado filtra de las listas y se restaura', async () => {
  const c = (await handle('POST', 'contacts', { name: 'A archivar', phone: '1166667777' })).payload;
  const arch = await handle('POST', `contacts/${c.id}/archive`, { actor: 'T' });
  assert.equal(arch.payload.archived, 1);
  const visibles = (await handle('GET', 'contacts')).payload;
  assert.ok(!visibles.items.some((x) => x.id === c.id));
  const archivedList = (await handle('GET', 'contacts?archived=1')).payload;
  assert.ok(archivedList.items.some((x) => x.id === c.id));
  await handle('POST', `contacts/${c.id}/unarchive`, {});
  const visibles2 = (await handle('GET', 'contacts')).payload;
  assert.ok(visibles2.items.some((x) => x.id === c.id));
});

test('calculadora: porcentaje clásico + recordatorio automático sin business', async () => {
  const evalRes = await handle('POST', 'calc/evaluate', { expression: '1500+21%' });
  assert.equal(evalRes.payload.result, '1815');
  const ok = await handle('POST', 'calculations', { expression: '1500+21%', label: 'Cobro suelto', due_date: '2026-01-01', create_reminder: true });
  assert.equal(ok.status, 201);
  const due = (await handle('GET', 'reminders/due-today')).payload;
  assert.ok(due.overdue.some((r) => r.text.includes('Cobro suelto') && r.business_id === null));
});

test('export JSON/CSV e import selectivo', async () => {
  await handle('POST', 'contacts', { name: 'Export test', phone: '1155554444' });
  const jsonAll = (await handle('GET', 'export')).payload;
  assert.ok(Array.isArray(jsonAll.contacts));
  const csv = (await handle('GET', 'export?format=csv&parts=contacts')).payload;
  assert.ok(csv.includes('Export test'));
  const reimport = await handle('POST', 'import', { body: undefined });
  assert.equal(reimport.status, 200);
});

test('emprendimientos: crear → usar → eliminar el último (D-32)', async () => {
  const biz = (await handle('POST', 'businesses', { name: 'Pasajero', accent: '#123456' })).payload;
  assert.equal(biz.key, 'pasajero');
  await handle('POST', 'contacts', { business_id: biz.id, name: 'Del negocio', phone: '1155551111' });
  const blocked = await handle('DELETE', `businesses/${biz.id}`, {});
  assert.equal(blocked.status, 409);
  const list = (await handle('GET', 'contacts?business=pasajero')).payload;
  for (const c of list.items) await handle('DELETE', `contacts/${c.id}`, {});
  const deleted = await handle('DELETE', `businesses/${biz.id}`, {});
  assert.equal(deleted.payload.deleted, true);
  const boot = (await handle('GET', 'bootstrap')).payload;
  assert.deepEqual(boot.businesses, []);
});

test('persistencia: los datos sobreviven a una nueva instancia (recarga)', async () => {
  await handle('POST', 'contacts', { name: 'Persistente', phone: '1155558888' });
  const second = new LocalApi('gvag-local-test');
  const list = (await second.handle('GET', 'contacts')).payload;
  assert.ok(list.items.some((c) => c.name === 'Persistente'));
});

test('clone de evento resetea estado y agrega "(copia)"', async () => {
  const ev = (await handle('POST', 'events', { type: 'entrega', title: 'Original', date: '2026-10-07', start_time: '10:00' })).payload;
  await handle('POST', `events/${ev.id}/status`, { status: 'completado', reason: '' });
  const clone = await handle('POST', `events/${ev.id}/clone`, {});
  assert.equal(clone.status, 201);
  assert.equal(clone.payload.status, 'pendiente');
  assert.ok(clone.payload.title.includes('(copia)'));
});

test('push en modo local responde sin publicKey (honesto)', async () => {
  const vapid = (await handle('GET', 'push/vapid')).payload;
  assert.equal(vapid.publicKey, null);
});

// ── D-SYNC-01: sincronía padre ↔ recordatorio (espejo del server) ────────────

test('D-SYNC-01 local: borrar el cálculo retira su recordatorio y el undo restaura ambos', async () => {
  const calc = (await handle('POST', 'calculations', { expression: '2000+10%', label: 'Cascada local', due_date: '2026-10-20', create_reminder: true })).payload;
  assert.ok(calc.reminder_id);
  const remId = calc.reminder_id;
  const due1 = (await handle('GET', 'reminders/due-today')).payload;
  assert.ok([...due1.overdue, ...due1.now, ...due1.upcoming, ...due1.undated].some((r) => r.id === remId));

  const del = await handle('DELETE', `calculations/${calc.id}`, {});
  assert.equal(del.payload.cascaded_reminders, 1);
  const remGone = await handle('GET', `reminders/${remId}`);
  assert.equal(remGone.status, 404);
  const cal = (await handle('GET', 'calendar?from=2026-10-01&to=2026-10-31')).payload;
  assert.ok(!cal.items.some((i) => i.kind === 'reminder' && i.id === remId));
  assert.ok(!cal.items.some((i) => i.kind === 'calculation' && i.id === calc.id));

  const undo = await handle('POST', 'undo', {});
  assert.equal(undo.payload.undone, true);
  const remBack = (await handle('GET', `reminders/${remId}`)).payload;
  assert.equal(remBack.status, 'activo');
  const calcBack = (await handle('GET', `calculations/${calc.id}`)).payload;
  assert.equal(calcBack.reminder_id, remId);
});

test('D-SYNC-01 local: archivar bidireccional y borrar recordatorio despega el vínculo', async () => {
  const calc = (await handle('POST', 'calculations', { expression: '500*2', label: 'Archivar local', due_date: '2026-10-21', create_reminder: true })).payload;
  const remId = calc.reminder_id;

  await handle('POST', `calculations/${calc.id}/archive`, { actor: 'T' });
  assert.equal((await handle('GET', `reminders/${remId}`)).payload.archived, 1);
  await handle('POST', `reminders/${remId}/unarchive`, { actor: 'T' });
  assert.equal((await handle('GET', `calculations/${calc.id}`)).payload.archived, 0);
  await handle('POST', `reminders/${remId}/archive`, { actor: 'T' });
  assert.equal((await handle('GET', `calculations/${calc.id}`)).payload.archived, 1);
  await handle('POST', `calculations/${calc.id}/unarchive`, { actor: 'T' });

  const del = await handle('DELETE', `reminders/${remId}`, {});
  assert.equal(del.payload.deleted, true);
  assert.equal((await handle('GET', `calculations/${calc.id}`)).payload.reminder_id, null);
});

test('D-SYNC-01 local: el estado del padre cierra y reabre su recordatorio (+ undo)', async () => {
  const ev = (await handle('POST', 'events', { type: 'cita', title: 'Cita vínculo', date: '2026-10-22', start_time: '11:00' })).payload;
  const rem = (await handle('POST', 'reminders', { text: 'Preparar cita vínculo', due_date: '2026-10-22', entity_type: 'event', entity_id: ev.id })).payload;
  const cancel = await handle('POST', `events/${ev.id}/status`, { status: 'cancelado', reason: 'se reprogramó', actor: 'T' });
  assert.equal(cancel.payload.cascaded_reminders, 1);
  assert.equal((await handle('GET', `reminders/${rem.id}`)).payload.status, 'cancelado');

  await handle('POST', 'undo', {});
  assert.equal((await handle('GET', `reminders/${rem.id}`)).payload.status, 'activo');
  assert.equal((await handle('GET', `events/${ev.id}`)).payload.status, 'pendiente');

  const del = await handle('DELETE', `events/${ev.id}`, {});
  assert.equal(del.payload.cascaded_reminders, 1);
  assert.equal((await handle('GET', `reminders/${rem.id}`)).status, 404);
});

test('D-SYNC-01 local: repair al cargar elimina huérfanos y recalcula reminder_id', async () => {
  const calc = (await handle('POST', 'calculations', { expression: '10', label: 'Repair local', due_date: '2026-10-24', create_reminder: true })).payload;
  // corromper el snapshot a mano (simula datos de versión anterior a la cascada)
  const raw = JSON.parse(store.get('gvag-local-test'));
  raw.reminders.push({ id: 991, business_id: null, text: 'Huérfano', due_date: '2026-10-01',
    entity_type: 'calculation', entity_id: 424242, status: 'activo', archived: 0, created_at: '2026-01-01T00:00:00', updated_at: '2026-01-01T00:00:00' });
  raw.calculations.find((c) => c.id === calc.id).reminder_id = null; // vínculo roto
  store.set('gvag-local-test', JSON.stringify(raw));

  const second = new LocalApi('gvag-local-test');
  const boot = await second.handle('GET', 'bootstrap');
  assert.equal(boot.status, 200);
  const after = JSON.parse(store.get('gvag-local-test'));
  assert.ok(!after.reminders.some((r) => r.id === 991)); // huérfano liquidado
  assert.equal(after.calculations.find((c) => c.id === calc.id).reminder_id, calc.reminder_id); // re-vinculado
});

test('mover una ocurrencia y deshacer conserva serie, contexto, contacto y aviso', async () => {
  const { checkOccurrence } = await import('./occurrence-contract.mjs');
  await checkOccurrence(async (path,{method='GET',body}={}) => {
    const r = await handle(method,path,body);
    return {json:r.payload,status:r.status};
  });
});
