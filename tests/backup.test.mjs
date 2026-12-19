import { test } from 'node:test';
import { agendaDataDir } from '../server/data-dir.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('server, doctor y respaldo comparten el directorio sin mover la base existente', () => {
  assert.equal(agendaDataDir(ROOT, {}), join(ROOT, 'data'));
  assert.equal(agendaDataDir(ROOT, { GV_AGENDA_DATA_DIR: 'native' }), 'native');
  assert.equal(agendaDataDir(ROOT, { KAIROS_DATA_DIR: 'existing' }), 'existing');
  assert.equal(
    agendaDataDir(ROOT, { KAIROS_DATA_DIR: 'existing', GV_AGENDA_DATA_DIR: 'native' }),
    'existing',
  );
});

test('backup conserva los bytes de adjuntos junto a la base SQLite', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'gv-agenda-backup-test-'));
  try {
    const uploadsDir = join(dataDir, 'uploads');
    mkdirSync(uploadsDir);
    writeFileSync(join(dataDir, 'gv-agenda.db'), 'sqlite snapshot');
    writeFileSync(join(uploadsDir, 'test-file.7z'), 'attachment bytes');

    const result = spawnSync(process.execPath, ['scripts/backup.mjs'], {
      cwd: ROOT,
      env: { ...process.env, KAIROS_DATA_DIR: dataDir, GV_AGENDA_DATA_DIR: join(dataDir, 'other') },
      encoding: 'utf8',
      windowsHide: true,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /uploads/);

    const backupsDir = join(dataDir, 'backups');
    const dbBackup = readdirSync(backupsDir).find((name) => name.endsWith('.db'));
    assert.ok(dbBackup);
    assert.equal(readFileSync(join(backupsDir, dbBackup), 'utf8'), 'sqlite snapshot');
    const uploadsBackup = dbBackup.replace(/\.db$/, '-uploads');
    assert.equal(
      readFileSync(join(backupsDir, uploadsBackup, 'test-file.7z'), 'utf8'),
      'attachment bytes',
    );
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
