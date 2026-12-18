/**
 * GV Agenda — tests/v2.test.mjs · Features v2 contra el server real:
 * emprendimientos, archivado, export multi-formato, import selectivo/CSV,
 * pendientes por negocio.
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
  dataDir = mkdtempSync(join(tmpdir(), 'kairos-v2-test-'));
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

test('emprendimientos: alta con logo, edición y baja (RF-47)', async () => {
  const bad = await api('businesses', { method: 'POST', body: { name: 'x', accent: '#123456' } });
  assert.equal(bad.status, 400);
  const badColor = await api('businesses', { method: 'POST', body: { name: 'Válida', accent: 'rojo' } });
  assert.equal(badColor.status, 400);

  const ok = await api('businesses', {
    method: 'POST',
    body: { name: 'Proyecto Alfa', tagline: 'Interno', accent: '#00BFFF', logo: 'data:image/png;base64,iVBORw0KGgo=', actor: 'T' },
  });
  assert.equal(ok.status, 201);
  assert.equal(ok.json.key, 'proyecto-alfa');
  assert.ok(ok.json.logo.startsWith('data:image/'));

  const dup = await api('businesses', { method: 'POST', body: { name: 'Proyecto Alfa', accent: '#00BFFF' } });
  assert.equal(dup.status, 201);
  assert.notEqual(dup.json.key, 'proyecto-alfa'); // key única con sufijo
  await api(`businesses/${dup.json.id}`, { method: 'DELETE', body: {} });

  const upd = await api(`businesses/${ok.json.id}`, { method: 'PUT', body: { tagline: 'Nueva bajada', actor: 'T' } });
  assert.equal(upd.json.tagline, 'Nueva bajada');

  // Baja bloqueada con datos: le creamos un contacto primero
  const c = await api('contacts', { method: 'POST', body: { business_id: ok.json.id, name: 'Alguien', phone: '1155554444' } });
  const blocked = await api(`businesses/${ok.json.id}`, { method: 'DELETE', body: {} });
  assert.equal(blocked.status, 409);
  await api(`contacts/${c.json.id}`, { method: 'DELETE', body: {} });
  const deleted = await api(`businesses/${ok.json.id}`, { method: 'DELETE', body: {} });
  assert.equal(deleted.json.deleted, true);
});

test('archivado: filtra de las listas y se restaura (RF-45)', async () => {
  const c = await api('contacts', { method: 'POST', body: { business_id: 1, name: 'A Archivar', phone: '1166667777' } });
  const arch = await api(`contacts/${c.json.id}/archive`, { method: 'POST', body: { actor: 'T' } });
  assert.equal(arch.json.archived, 1);
  assert.ok(arch.json.archived_at);

  const visibles = await api('contacts');
  assert.ok(!visibles.json.items.some((x) => x.id === c.json.id));
  const archivedList = await api('contacts?archived=1');
  assert.ok(archivedList.json.items.some((x) => x.id === c.json.id));

  // Archivado no aparece en búsqueda global ni calendario
  const search = await api('search?q=a archivar');
  assert.ok(!search.json.items.some((i) => i.entity === 'contact' && i.id === c.json.id));

  const un = await api(`contacts/${c.json.id}/unarchive`, { method: 'POST', body: {} });
  assert.equal(un.json.archived, 0);
  const visibles2 = await api('contacts');
  assert.ok(visibles2.json.items.some((x) => x.id === c.json.id));
});

test('export multi-formato con selección de partes (RF-46)', async () => {
  const csvRes = await fetch(`${base}/api/export?format=csv&parts=businesses`);
  assert.equal(csvRes.status, 200);
  const csv = await csvRes.text();
  assert.ok(csv.includes('test-biz'));

  const csvMulti = await api('export?format=csv&parts=businesses,contacts');
  assert.equal(csvMulti.status, 400); // CSV exige una sola parte

  const xmlRes = await fetch(`${base}/api/export?format=xml&parts=contacts`);
  const xml = await xmlRes.text();
  assert.ok(xml.startsWith('<?xml'));
  assert.ok(xml.includes('<contact>'));

  const jsonSel = await api('export?format=json&parts=contacts');
  assert.ok(Array.isArray(jsonSel.json.contacts));
  assert.equal(jsonSel.json.businesses, undefined);
});

test('import selectivo por partes + CSV con reporte de errores (RF-46)', async () => {
  const full = await api('export');
  const onlyContacts = await api('import', {
    method: 'POST',
    body: { data: full.json, parts: ['contacts'], actor: 'T' },
  });
  assert.equal(onlyContacts.json.imported, true);
  assert.deepEqual(onlyContacts.json.parts, ['contacts']);
  // businesses NO se tocaron (seguimos teniendo las 2 seed)
  const boot = await api('bootstrap');
  assert.equal(boot.json.businesses.length, 2);

  const csvText = 'name,phone,category,business\nCSV Uno,1177778888,cliente,test-biz\nMalo,,cliente,test-biz\n';
  const imp = await api('import/csv', { method: 'POST', body: { entity: 'contacts', text: csvText, actor: 'T' } });
  assert.equal(imp.json.imported, 1);
  assert.equal(imp.json.errors.length, 1);
  assert.equal(imp.json.errors[0].line, 3);
});

test('pendientes de hoy filtra por emprendimiento (RF-49)', async () => {
  await api('reminders', { method: 'POST', body: { business_id: 1, text: 'Pendiente test-biz', due_date: '2026-01-01' } });
  await api('reminders', { method: 'POST', body: { business_id: 2, text: 'Pendiente cliente-biz', due_date: '2026-01-01' } });
  const gv = await api('reminders/due-today?business=test-biz');
  assert.ok(gv.json.total >= 1);
  assert.ok(gv.json.overdue.every((r) => r.business_key === 'test-biz'));
  const clientes = await api('reminders/due-today?business=cliente-biz');
  assert.ok(clientes.json.overdue.every((r) => r.business_key === 'cliente-biz'));
});
