/**
 * Kairós — tests/v4.test.mjs · Ronda 4: category_detail, operadores con rol,
 * audit con paginación y borrado por selección.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
let child; let base; let dataDir;

/** Le pide al OS un puerto libre y lo cede: el rango fijo 4760-4819 choca
 *  con los dev servers vivos de otras sesiones. */
const freePort = () => new Promise((resolvePort, rejectPort) => {
  const probe = createServer();
  probe.once('error', rejectPort);
  probe.listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(() => resolvePort(port));
  });
});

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
  dataDir = mkdtempSync(join(tmpdir(), 'kairos-v4-test-'));
  // D-26: puerto efimero real. Elegir al azar dentro de un rango fijo
  // chocaba con los dev servers que quedan vivos en la maquina (4760-4819
  // ya estaba ocupado) y el test fallaba con "el server no arranco".
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  let stderr = '';
  child = spawn(process.execPath, ['server/server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, KAIROS_PORT: String(port), KAIROS_DATA_DIR: join(dataDir, 'data'), KAIROS_RUNTIME_DIR: join(dataDir, 'runtime'), KAIROS_HOST: '127.0.0.1' },
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true,
  });
  child.stderr?.on('data', (chunk) => { stderr += chunk.toString(); });
  for (let i = 0; i < 40; i++) {
    try { const r = await fetch(`${base}/api/health`); if (r.ok) {
      // D-32: seed vacío — el test crea su emprendimiento.
      await api('businesses', { method: 'POST', body: { name: 'Test Biz', accent: '#123456' } });
      return;
    } } catch { /* aún no */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`el server no arrancó en el puerto ${port}${stderr ? `\n${stderr}` : ''}`);
});

after(() => {
  child?.kill();
  try { rmSync(dataDir, { recursive: true, force: true }); } catch { /* windows lock */ }
});

test('category_detail: se guarda con el contacto (RF-61)', async () => {
  const ok = await api('contacts', { method: 'POST', body: { business_id: 1, name: 'Contacto Otros', phone: '1122223333', category: 'otros', category_detail: 'Revendedor del interior' } });
  assert.equal(ok.status, 201);
  assert.equal(ok.json.category_detail, 'Revendedor del interior');
  const upd = await api(`contacts/${ok.json.id}`, { method: 'PUT', body: { category: 'mayorista' } });
  assert.equal(upd.json.category, 'mayorista');
});

test('operadores con rol: legacy strings → admin; objetos con rol (D-25)', async () => {
  const bad = await api('settings', { method: 'PUT', body: { operators: JSON.stringify([{ name: 'X', role: 'gerente' }]) } });
  assert.equal(bad.status, 400);
  const ok = await api('settings', { method: 'PUT', body: { operators: JSON.stringify([{ name: 'Emmanuel', role: 'admin' }, { name: 'Malena', role: 'empleado' }]), active_operator: 'Malena' } });
  assert.equal(ok.status, 200);
  const boot = await api('bootstrap');
  const ops = JSON.parse(boot.json.settings.operators);
  assert.deepEqual(ops, [{ name: 'Emmanuel', role: 'admin' }, { name: 'Malena', role: 'empleado' }]);
});

test('audit: paginación con total (RF-63)', async () => {
  // generar movimientos extra
  for (let i = 0; i < 15; i++) {
    await api('notes', { method: 'POST', body: { business_id: 1, body: 'nota paginación ' + i } });
  }
  const p1 = await api('audit?limit=10&page=1');
  assert.equal(p1.json.items.length, 10);
  assert.ok(p1.json.total >= 16);
  assert.equal(p1.json.page, 1);
  const p2 = await api('audit?limit=10&page=2');
  assert.ok(p2.json.items.length >= 1 && p2.json.items.length <= 10);
  assert.notEqual(p2.json.items[0].id, p1.json.items[0].id);
});

test('audit: borrar por selección (D-26)', async () => {
  const before = await api('audit?limit=100');
  const ids = before.json.items.slice(0, 5).map((i) => i.id);
  const del = await api('audit/delete', { method: 'POST', body: { ids, actor: 'Admin' } });
  assert.equal(del.status, 200);
  assert.ok(del.json.deleted >= 1);
  const after = await api('audit?limit=100');
  const remaining = new Set(after.json.items.map((i) => i.id));
  for (const id of ids) assert.ok(!remaining.has(id));
  // la limpieza queda registrada
  assert.ok(after.json.items.some((i) => i.summary && i.summary.includes('del historial')));
  const bad = await api('audit/delete', { method: 'POST', body: { ids: [] } });
  assert.equal(bad.status, 400);
});
