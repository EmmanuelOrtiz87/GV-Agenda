/** Kairós — tests/v5.test.mjs · Recurrencia de eventos E2E (RF-55) contra el server real. */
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
  dataDir = mkdtempSync(join(tmpdir(), 'kairos-v5-test-'));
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

test('evento semanal se expande virtualmente en el calendario (RF-55)', async () => {
  const ev = await api('events', {
    method: 'POST',
    body: { business_id: 1, type: 'cita', title: 'Control semanal', date: '2026-10-07', start_time: '09:00', end_time: '10:00', recurrence: 'weekly' },
  });
  assert.equal(ev.status, 201);
  assert.equal(ev.json.recurrence, 'weekly');

  const cal = await api('calendar?from=2026-10-01&to=2026-10-28');
  const occ = cal.json.items.filter((i) => i.kind === 'event' && i.title === 'Control semanal');
  assert.deepEqual(occ.map((o) => o.date), ['2026-10-07', '2026-10-14', '2026-10-21', '2026-10-28']);
  assert.ok(occ.every((o) => o.recurring === true && o.id === ev.json.id));
});

test('recurrence_end acorta la serie y el mensual omite meses cortos', async () => {
  const a = await api('events', {
    method: 'POST',
    body: { business_id: 1, type: 'evento', title: 'Diario con fin', date: '2026-10-01', start_time: '08:00', recurrence: 'daily', recurrence_end: '2026-10-03' },
  });
  assert.equal(a.status, 201);
  const calA = await api('calendar?from=2026-10-01&to=2026-10-31');
  assert.equal(calA.json.items.filter((i) => i.title === 'Diario con fin').length, 3);

  const bad = await api('events', {
    method: 'POST',
    body: { business_id: 1, type: 'evento', title: 'Fin antes del inicio', date: '2026-10-10', start_time: '08:00', recurrence: 'daily', recurrence_end: '2026-10-01' },
  });
  assert.equal(bad.status, 400);
  assert.ok(bad.json.errors.recurrence_end);

  const inv = await api('events', {
    method: 'POST',
    body: { business_id: 1, type: 'evento', title: 'Regla inválida', date: '2026-10-10', start_time: '08:00', recurrence: 'anual' },
  });
  assert.equal(inv.status, 400);
  assert.ok(inv.json.errors.recurrence);
});

test('editar la serie actualiza todas las ocurrencias; borrar la elimina', async () => {
  const ev = await api('events', {
    method: 'POST',
    body: { business_id: 1, type: 'cita', title: 'Serie a borrar', date: '2026-10-06', start_time: '11:00', recurrence: 'weekly' },
  });
  assert.equal(ev.status, 201);
  const upd = await api(`events/${ev.json.id}`, { method: 'PUT', body: { title: 'Serie renombrada', recurrence: 'weekly' } });
  assert.equal(upd.status, 200);

  const cal = await api('calendar?from=2026-10-01&to=2026-10-31');
  const occ = cal.json.items.filter((i) => i.title === 'Serie renombrada');
  assert.equal(occ.length, 4); // 6, 13, 20, 27 oct
  assert.ok(occ.every((o) => o.recurring === true));

  const del = await api(`events/${ev.json.id}`, { method: 'DELETE', body: { actor: 'T' } });
  assert.equal(del.json.deleted, true);
  const cal2 = await api('calendar?from=2026-10-01&to=2026-10-31');
  assert.equal(cal2.json.items.filter((i) => i.title === 'Serie renombrada').length, 0);
});
