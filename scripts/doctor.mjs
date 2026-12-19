/**
 * GV Agenda — scripts/doctor.mjs
 * Chequeo de salud local: DB accesible, tablas, server respondiendo.
 */
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agendaDataDir } from '../server/data-dir.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = agendaDataDir(root);
const dbPath = join(dataDir, 'gv-agenda.db');
const port = process.env.KAIROS_PORT || 4196;

const checks = [];

checks.push({
  name: 'db-exists',
  ok: existsSync(dbPath),
  detail: existsSync(dbPath) ? dbPath : 'la base se crea en el primer arranque',
});

if (existsSync(dbPath)) {
  try {
    const db = new DatabaseSync(dbPath);
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
      .all()
      .map((r) => r.name);
    const required = ['businesses', 'contacts', 'events', 'notes', 'reminders', 'calculations', 'audit_log', 'settings'];
    const missing = required.filter((t) => !tables.includes(t));
    checks.push({ name: 'db-schema', ok: missing.length === 0, detail: missing.length ? `faltan: ${missing}` : `${tables.length} tablas OK` });
    const biz = db.prepare('SELECT COUNT(*) AS n FROM businesses').get();
    checks.push({ name: 'db-seed', ok: biz.n >= 2, detail: `${biz.n} emprendimientos` });
    db.close();
  } catch (err) {
    checks.push({ name: 'db-schema', ok: false, detail: String(err.message) });
  }
}

try {
  const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(2500) });
  const body = await res.json();
  checks.push({ name: 'server', ok: res.ok && body.ok, detail: `http://127.0.0.1:${port} → ${JSON.stringify(body)}` });
} catch {
  checks.push({ name: 'server', ok: false, detail: 'no responde — arrancar con bash start.sh' });
}

const failed = checks.filter((c) => !c.ok);
for (const c of checks) console.log(`${c.ok ? '✔' : '✖'} ${c.name}: ${c.detail}`);
process.exit(failed.length ? 1 : 0);
