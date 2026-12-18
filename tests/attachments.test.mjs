import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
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
  return { status: res.status, json: await res.json().catch(() => ({})) };
};

const upload = async (entityType, entityId, filename, content) => {
  const fd = new FormData();
  fd.set('entity_type', entityType);
  fd.set('entity_id', String(entityId));
  fd.set('file', new Blob([content], { type: 'application/octet-stream' }), filename);
  const res = await fetch(`${base}/api/attachments`, { method: 'POST', body: fd });
  return { status: res.status, json: await res.json().catch(() => ({})) };
};

before(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'gv-agenda-attach-test-'));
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
  });
  for (let i = 0; i < 40; i++) {
    try {
      const response = await fetch(`${base}/api/health`);
      if (response.ok) {
        await api('notes', { method: 'POST', body: { title: 'Nota adjunta', body: 'Contenido' } });
        await api('reminders', { method: 'POST', body: { text: 'Recordatorio adjunto' } });
        return;
      }
    } catch { /* el proceso todavía está iniciando */ }
    await new Promise((resolveWait) => setTimeout(resolveWait, 150));
  }
  throw new Error('GV Agenda no inició para probar adjuntos');
});

after(() => {
  child?.kill();
  if (dataDir) {
    for (let i = 0; i < 8; i++) {
      try { rmSync(dataDir, { recursive: true, force: true }); break; }
      catch { /* el proceso puede tardar en cerrar SQLite */ }
    }
  }
});

test('guarda y descarga cualquier extensión, limita a un archivo y elimina con la entidad', async () => {
  const { json: { items: [note] } } = await api('notes?limit=1');
  const contents = Buffer.from('archivo de prueba');
  const created = await upload('note', note.id, 'respaldo.7z', contents);
  assert.equal(created.status, 200);
  assert.equal(created.json.original_name, 'respaldo.7z');
  assert.equal(created.json.mime, 'application/octet-stream');

  const duplicate = await upload('note', note.id, 'otro.zip', Buffer.from('segundo'));
  assert.equal(duplicate.status, 409);

  const download = await fetch(`${base}/api/attachments/${created.json.id}/file`);
  assert.equal(download.status, 200);
  assert.equal(download.headers.get('content-disposition'), `attachment; filename*=UTF-8''${encodeURIComponent('respaldo.7z')}`);
  assert.equal(download.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), contents);

  const storedPath = join(dataDir, 'data', 'uploads', created.json.stored_name);
  assert.equal(existsSync(storedPath), true);
  const removed = await api(`notes/${note.id}`, { method: 'DELETE', body: { actor: 'QA' } });
  assert.equal(removed.json.removed_attachments, 1);
  assert.equal(existsSync(storedPath), false);
  assert.equal((await fetch(`${base}/api/attachments/${created.json.id}/file`)).status, 404);
});
