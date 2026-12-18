/**
 * Kairós — tests/v3.test.mjs · Ronda 3: clonar, operadores, emoji en businesses.
 */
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
  dataDir = mkdtempSync(join(tmpdir(), 'kairos-v3-test-'));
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
        // D-32: seed vacío — el test crea su emprendimiento.
        await api('businesses', { method: 'POST', body: { name: 'Test Biz', accent: '#123456' } });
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

test('clonar: evento resetea estado y agrega "(copia)" (RF-54)', async () => {
  const ev = await api('events', { method: 'POST', body: { business_id: 1, type: 'cita', title: 'Cita semanal', date: '2026-10-12', start_time: '10:00', end_time: '11:00' } });
  await api(`events/${ev.json.id}/status`, { method: 'POST', body: { status: 'cancelado', reason: 'prueba' } });

  const cl = await api(`events/${ev.json.id}/clone`, { method: 'POST', body: { actor: 'T' } });
  assert.equal(cl.status, 201);
  assert.equal(cl.json.title, 'Cita semanal (copia)');
  assert.equal(cl.json.status, 'pendiente'); // el clon nace fresco
  assert.equal(cl.json.status_reason, '');
  assert.notEqual(cl.json.id, ev.json.id);
});

test('clonar: nota sin fecha de calendario, recordatorio sin vencimiento, contacto con copia', async () => {
  const n = await api('notes', { method: 'POST', body: { business_id: 1, title: 'Plantilla', body: 'texto base', date: '2026-10-08' } });
  const nc = await api(`notes/${n.json.id}/clone`, { method: 'POST', body: {} });
  assert.equal(nc.json.title, 'Plantilla (copia)');
  assert.equal(nc.json.date, null); // el clon no se agenda solo
  assert.equal(nc.json.status, 'activa');

  const r = await api('reminders', { method: 'POST', body: { business_id: 1, text: 'Cobrar mensual', due_date: '2026-10-15' } });
  const rc = await api(`reminders/${r.json.id}/clone`, { method: 'POST', body: {} });
  assert.equal(rc.json.status, 'activo');
  assert.equal(rc.json.due_date, null);

  const c = await api('contacts', { method: 'POST', body: { business_id: 1, name: 'Boutique', phone: '1166667777', category: 'mayorista' } });
  const cc = await api(`contacts/${c.json.id}/clone`, { method: 'POST', body: {} });
  assert.equal(cc.json.name, 'Boutique (copia)');
  assert.equal(cc.json.phone, c.json.phone);

  const k = await api('calculations', { method: 'POST', body: { business_id: 1, expression: '100+21%', label: 'Venta' } });
  const kc = await api(`calculations/${k.json.id}/clone`, { method: 'POST', body: {} });
  assert.equal(kc.json.result, '121');
  assert.equal(kc.json.label, 'Venta (copia)');

  const missing = await api('events/9999/clone', { method: 'POST', body: {} });
  assert.equal(missing.status, 404);
});

test('operadores: alta/activo con validación (D-20)', async () => {
  const bad = await api('settings', { method: 'PUT', body: { operators: JSON.stringify(['', 'x'.repeat(70)]) } });
  assert.equal(bad.status, 400);

  const ok = await api('settings', {
    method: 'PUT',
    body: { operators: JSON.stringify(['Emmanuel', 'Malena']), active_operator: 'Malena' },
  });
  assert.equal(ok.status, 200);

  const boot = await api('bootstrap');
  assert.deepEqual(JSON.parse(boot.json.settings.operators), ['Emmanuel', 'Malena']);
  assert.equal(boot.json.settings.active_operator, 'Malena');
});

test('actor: sin operador cargado se firma genérico "Usuario" (D-20, no bloqueante)', async () => {
  const ok = await api('settings', { method: 'PUT', body: { operators: '[]', active_operator: '' } });
  assert.equal(ok.status, 200);
  const n = await api('notes', { method: 'POST', body: { business_id: 1, body: 'sin operador' } });
  // sin body.actor y sin active_operator → el audit debe registrar "Usuario"
  const audit = await api('audit?limit=1');
  assert.equal(audit.json.items[0].actor, 'Usuario');
  assert.ok(audit.json.items[0].summary.includes('sin operador'));
  // limpiar: restaurar operador para otros tests
  await api('settings', { method: 'PUT', body: { operators: JSON.stringify(['Emmanuel']), active_operator: 'Emmanuel' } });
});

test('emoji de emprendimiento: opcional, validado, editable (RF-53)', async () => {
  const bad = await api('businesses', { method: 'POST', body: { name: 'Emoji Largo', accent: '#123456', emoji: 'x'.repeat(12) } });
  assert.equal(bad.status, 400);
  assert.ok(bad.json.errors.emoji);

  const ok = await api('businesses', { method: 'POST', body: { name: 'Tienda Flor', accent: '#2E7D6B', emoji: '🛍️', actor: 'T' } });
  assert.equal(ok.status, 201);
  assert.equal(ok.json.emoji, '🛍️');

  const upd = await api(`businesses/${ok.json.id}`, { method: 'PUT', body: { emoji: '🌱', actor: 'T' } });
  assert.equal(upd.json.emoji, '🌱');
  const cleared = await api(`businesses/${ok.json.id}`, { method: 'PUT', body: { emoji: '', actor: 'T' } });
  assert.equal(cleared.json.emoji, null);
  await api(`businesses/${ok.json.id}`, { method: 'DELETE', body: {} });
});
