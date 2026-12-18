/**
 * Kairós — server/recurrence.mjs · Expansión virtual de eventos recurrentes (RF-55).
 * Puro y sin I/O: dada una serie y un rango visible, devuelve las fechas de sus
 * ocurrencias. NO materializa filas — la serie se edita/elimina como unidad.
 */

export const RECURRENCE_TYPES = ['none', 'daily', 'weekly', 'monthly'];
export const OCCURRENCE_CAP = 200;

/** ¿Es fecha ISO YYYY-MM-DD válida? */
export function isISODate(s) {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
}

/**
 * Fechas de ocurrencia de la serie dentro de [from, to] (inclusive, ISO).
 * - daily: cada día desde la fecha original (si from la adelanta, desde max(date, from)).
 * - weekly: mismo día de semana que `date`.
 * - monthly: mismo día de mes; los meses sin ese día se omiten (p. ej. 31 → feb se salta).
 * - `recurrence_end` (inclusive) acorta la serie. Cap de seguridad OCCURRENCE_CAP.
 */
export function expandRecurrence(ev, from, to, cap = OCCURRENCE_CAP) {
  const rule = ev.recurrence;
  if (!rule || rule === 'none') return ev.date >= from && ev.date <= to ? [ev.date] : [];
  if (!isISODate(ev.date) || !isISODate(from) || !isISODate(to) || to < from) return [];

  const hardEnd = isISODate(ev.recurrence_end) && ev.recurrence_end < to ? ev.recurrence_end : to;
  // La serie no genera ocurrencias antes de su fecha original.
  let cursor = ev.date > from ? ev.date : from;
  if (cursor > hardEnd) return [];

  const base = new Date(`${ev.date}T00:00:00Z`);
  const out = [];

  if (rule === 'daily') {
    for (let d = new Date(`${cursor}T00:00:00Z`); d.toISOString().slice(0, 10) <= hardEnd; d.setUTCDate(d.getUTCDate() + 1)) {
      out.push(d.toISOString().slice(0, 10));
      if (out.length >= cap) break;
    }
    return out;
  }

  if (rule === 'weekly') {
    const dow = base.getUTCDay();
    // Primer día ≥ cursor con ese día de semana.
    const first = new Date(`${cursor}T00:00:00Z`);
    first.setUTCDate(first.getUTCDate() + ((dow - first.getUTCDay()) + 7) % 7);
    for (let d = first; d.toISOString().slice(0, 10) <= hardEnd; d.setUTCDate(d.getUTCDate() + 7)) {
      out.push(d.toISOString().slice(0, 10));
      if (out.length >= cap) break;
    }
    return out;
  }

  if (rule === 'monthly') {
    const day = base.getUTCDate();
    let [y, m] = cursor.split('-').map(Number);
    // Si el día de cursor ya pasó este mes y no es el original, arranca el mes siguiente.
    const cursorDay = Number(cursor.slice(8, 10));
    if (cursorDay > day && !(cursor === ev.date)) m += 1;
    for (let guard = 0; guard < 1200 && out.length < cap; guard++) {
      const maxDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
      if (day > maxDay) {
        // Mes sin ese día (p. ej. 31 en feb): se omite el mes entero.
      } else {
        const iso = `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        if (iso > hardEnd) break;
        if (iso >= ev.date) out.push(iso);
        if (out.length >= cap) break;
      }
      m += 1;
      if (m > 12) { m = 1; y += 1; }
    }
    return out;
  }

  return [];
}
