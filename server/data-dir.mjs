import { join } from 'node:path';

// Keep the server's existing directory when a launcher already sets it.
// Backup and diagnostics must read the same database as the application.
export function agendaDataDir(root, env = process.env) {
  return env.KAIROS_DATA_DIR || env.GV_AGENDA_DATA_DIR || join(root, 'data');
}
