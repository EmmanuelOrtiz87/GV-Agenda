/**
 * gv-agenda — scripts/backup.mjs
 * Copia el SQLite nativo a data/backups/ con timestamp + prune (keep 14).
 * Uso: node scripts/backup.mjs
 */
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, rmSync, unlinkSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = process.env.GV_AGENDA_DATA_DIR || process.env.KAIROS_DATA_DIR || join(root, 'data');
const dbPath = join(dataDir, 'gv-agenda.db');
const uploadsDir = join(dataDir, 'uploads');
const backupsDir = join(dataDir, 'backups');
const KEEP = 14;

mkdirSync(backupsDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const dest = join(backupsDir, `gv-agenda-${stamp}.db`);
copyFileSync(dbPath, dest);
// WAL/SHM si existen (checkpoint implícito: copiamos los tres para consistencia)
for (const ext of ['-wal', '-shm']) {
  try { copyFileSync(dbPath + ext, dest + ext); } catch { /* no hay */ }
}
let uploadsBackup;
if (existsSync(uploadsDir)) {
  uploadsBackup = join(backupsDir, `gv-agenda-${stamp}-uploads`);
  cpSync(uploadsDir, uploadsBackup, { recursive: true });
}
console.log(`[backup] ok → ${dest}${uploadsBackup ? `; uploads → ${uploadsBackup}` : ''}`);

const files = readdirSync(backupsDir)
  .filter((f) => f.startsWith('gv-agenda-') && f.endsWith('.db'))
  .sort()
  .reverse();
for (const old of files.slice(KEEP)) {
  unlinkSync(join(backupsDir, old));
  for (const ext of ['-wal', '-shm']) {
    try { unlinkSync(join(backupsDir, old + ext)); } catch { /* no hay */ }
  }
  rmSync(join(backupsDir, old.replace(/\.db$/, '-uploads')), { recursive: true, force: true });
  console.log(`[backup] prune → ${old}`);
}
console.log(`[backup] ${Math.min(files.length, KEEP)} backups retenidos (keep ${KEEP})`);
