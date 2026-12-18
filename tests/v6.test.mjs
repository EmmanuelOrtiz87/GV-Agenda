/** Kairós — tests/v6.test.mjs · Agenda operable SIN emprendimientos (D-32) contra el server real. */
import { test, before, after } from 'node:test';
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
  dataDir = mkdtempSync(join(tmpdir(), 'kairos-v6-test-'));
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
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok) return;
    } catch { /* aún no */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('el server no arrancó');
});

after(() => {
  child?.kill();
  try { rmSync(dataDir, { recursive: true, force: true }); } catch { /* windows lock */ }
});

test('arranca SIN emprendimientos (seed vacío, D-32)', async () => {
  const boot = await api('bootstrap');
  assert.deepEqual(boot.json.businesses, []);
});

test('contacto sin business_id se crea y vive en General', async () => {
  const ok = await api('contacts', {
    method: 'POST',
    body: { name: 'Cliente suelto', phone: '11 5555 0000', actor: 'T' },
  });
  assert.equal(ok.status, 201);
  assert.equal(ok.json.business_id, null);

  const list = await api('contacts');
  assert.ok(list.json.items.some((c) => c.id === ok.json.id && c.business_key === undefined || c.business_key === null));

  const search = await api(`search?q=cliente suelto`);
  assert.ok(search.json.items.some((i) => i.entity === 'contact' && i.title.includes('Cliente suelto')));

  await api(`contacts/${ok.json.id}`, { method: 'DELETE', body: {} });
});

test('evento sin business aparece en el calendario General con recurrencia', async () => {
  const ev = await api('events', {
    method: 'POST',
    body: { type: 'cita', title: 'Cita sin negocio', date: '2026-10-10', start_time: '10:00', recurrence: 'weekly' },
  });
  assert.equal(ev.status, 201);
  const cal = await api('calendar?from=2026-10-01&to=2026-10-24');
  const occ = cal.json.items.filter((i) => i.title === 'Cita sin negocio');
  assert.equal(occ.length, 3);
  assert.ok(occ.every((o) => o.business_key === undefined || o.business_key === null));
  await api(`events/${ev.json.id}`, { method: 'DELETE', body: {} });
});

test('cálculo sin business genera recordatorio sin business', async () => {
  const ok = await api('calculations', {
    method: 'POST',
    body: { expression: '1500+21%', label: 'Cobro suelto', due_date: '2026-10-20', create_reminder: true },
  });
  assert.equal(ok.status, 201);
  const due = await api('reminders/due-today');
  assert.ok(due.json.items === undefined || due.json.total !== undefined);
  const today = await api('reminders');
  assert.ok(today.json.items.some((r) => r.text.includes('Cobro suelto') && r.business_id === null));
  await api(`calculations/${ok.json.id}`, { method: 'DELETE', body: {} });
});

test('emprendimiento se crea, se usa y se elimina — la agenda sigue operable', async () => {
  const biz = await api('businesses', { method: 'POST', body: { name: 'Pasajero', accent: '#123456' } });
  assert.equal(biz.status, 201);

  // Con contenido: baja bloqueada (comportamiento correcto).
  await api('contacts', { method: 'POST', body: { business_id: biz.json.id, name: 'Del negocio', phone: '1155551111' } });
  const blocked = await api(`businesses/${biz.json.id}`, { method: 'DELETE', body: {} });
  assert.equal(blocked.status, 409);

  // Vacío el contenido: la baja se libera y la agenda queda sin emprendimientos otra vez.
  const list = await api('contacts?business=pasajero');
  for (const c of list.json.items) await api(`contacts/${c.id}`, { method: 'DELETE', body: {} });
  const deleted = await api(`businesses/${biz.json.id}`, { method: 'DELETE', body: {} });
  assert.equal(deleted.json.deleted, true);

  const boot = await api('bootstrap');
  assert.deepEqual(boot.json.businesses, []);
});
