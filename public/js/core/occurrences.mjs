// Shared by SQLite and the local calendar. The key is the original date, even
// when the same occurrence is moved again or outside the bounds of the series.
import { expandRecurrence, OCCURRENCE_CAP } from './recurrence.mjs';
import { isValidDate } from './validate.mjs';

const date = (value) => typeof value === 'string' && isValidDate(value);
const scheduled = (event, day) =>
  ['daily', 'weekly', 'monthly'].includes(event.recurrence) &&
  expandRecurrence(event, day, day).includes(day);

export function readMoves(event) {
  if (event.occurrence_moves == null) return {};
  if (typeof event.occurrence_moves !== 'string') return null;
  let moves;
  try {
    moves = JSON.parse(event.occurrence_moves);
  } catch {
    return null;
  }
  if (!moves || typeof moves !== 'object' || Array.isArray(moves)) return null;
  const targets = new Set();
  for (const [original, target] of Object.entries(moves)) {
    if (
      !date(original) ||
      !date(target) ||
      !scheduled(event, original) ||
      scheduled(event, target) ||
      targets.has(target)
    )
      return null;
    targets.add(target);
  }
  return moves;
}

export function calendarDates(event, from, to) {
  const moves = readMoves(event);
  if (!moves) throw new Error('No se pudieron verificar las fechas reprogramadas.');
  const rows = expandRecurrence(event, from, to, OCCURRENCE_CAP + Object.keys(moves).length)
    .filter((day) => !moves[day])
    .map((day) => ({ date: day, original: day }));
  for (const [original, target] of Object.entries(moves)) {
    if (target >= from && target <= to) rows.push({ date: target, original });
  }
  return rows.sort((a, b) => a.date.localeCompare(b.date)).slice(0, OCCURRENCE_CAP);
}

export function planMove(event, request, linked) {
  const { original, from, to, business_id } = request;
  if (![original, from, to].every(date) || from === to)
    return { error: 400, message: 'Elegí una fecha válida y distinta de la actual.' };
  const moves = readMoves(event);
  if (
    event.archived ||
    ['cancelado', 'completado'].includes(event.status) ||
    event.business_id !== business_id ||
    !moves ||
    !scheduled(event, original) ||
    (moves[original] ?? original) !== from
  )
    return { error: 409, message: 'La cita cambió. Actualizá el calendario.' };
  if (to !== original && (scheduled(event, to) || Object.values(moves).includes(to)))
    return { error: 409, message: 'Ya hay una cita de esta serie en esa fecha.' };
  const pending = linked.filter(
    (r) =>
      r.business_id === business_id && !r.archived && !['resuelto', 'cancelado'].includes(r.status),
  );
  const reminders = pending.filter((r) => r.due_date === from);
  if (reminders.length > 1 || pending.some((r) => r.due_date === to))
    return { error: 409, message: 'Revisá los recordatorios vinculados antes de mover la cita.' };
  if (to === original) delete moves[original];
  else moves[original] = to;
  return { moves: Object.keys(moves).length ? JSON.stringify(moves) : null, reminders };
}
