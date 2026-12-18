/**
 * GV Agenda — parser determinista de eventos en lenguaje natural.
 * No usa red ni IA: interpreta únicamente patrones explícitos y devuelve
 * advertencias cuando faltan datos o la frase puede ser ambigua.
 */

const WEEKDAYS = {
  domingo: 0, lunes: 1, martes: 2, miercoles: 3, jueves: 4, viernes: 5, sabado: 6,
};
const MONTHS = {
  enero: 1, febrero: 2, marzo: 3, abril: 4, mayo: 5, junio: 6,
  julio: 7, agosto: 8, septiembre: 9, octubre: 10, noviembre: 11, diciembre: 12,
};

function fold(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function pad(value) {
  return String(value).padStart(2, '0');
}

function isoDate(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function addDays(date, days) {
  const out = new Date(date);
  out.setDate(out.getDate() + days);
  return out;
}

function parseDate(text, baseDate) {
  const normalized = fold(text);
  if (/\bhoy\b/.test(normalized)) return { value: isoDate(baseDate), source: 'hoy' };
  if (/\bpasado manana\b/.test(normalized)) return { value: isoDate(addDays(baseDate, 2)), source: 'pasado mañana' };
  if (/\bmanana\b/.test(normalized)) return { value: isoDate(addDays(baseDate, 1)), source: 'mañana' };

  const explicit = text.match(/\b(\d{1,2})[/-](\d{1,2})(?:[/-](\d{4}))?\b/);
  if (explicit) {
    const day = Number(explicit[1]);
    const month = Number(explicit[2]);
    const year = Number(explicit[3] || baseDate.getFullYear());
    const candidate = new Date(year, month - 1, day, 12);
    if (candidate.getFullYear() === year && candidate.getMonth() === month - 1 && candidate.getDate() === day) {
      return { value: isoDate(candidate), source: explicit[0] };
    }
    return { error: 'La fecha indicada no es válida.' };
  }

  const written = normalized.match(/\b(\d{1,2})\s+de\s+(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)(?:\s+de\s+(\d{4}))?\b/);
  if (written) {
    const day = Number(written[1]);
    const month = MONTHS[written[2]];
    const year = Number(written[3] || baseDate.getFullYear());
    const candidate = new Date(year, month - 1, day, 12);
    if (candidate.getFullYear() === year && candidate.getMonth() === month - 1 && candidate.getDate() === day) {
      return { value: isoDate(candidate), source: written[0] };
    }
    return { error: 'La fecha indicada no es válida.' };
  }

  const weekday = Object.entries(WEEKDAYS).find(([name]) => new RegExp(`\\b${name}\\b`).test(normalized));
  if (weekday) {
    const target = weekday[1];
    const current = baseDate.getDay();
    const offset = (target - current + 7) % 7 || 7;
    return { value: isoDate(addDays(baseDate, offset)), source: weekday[0] };
  }
  return null;
}

function parseTime(hour, minute = '00', meridiem = '') {
  let h = Number(hour);
  const m = Number(minute);
  const period = fold(meridiem);
  if (!Number.isInteger(h) || !Number.isInteger(m) || h > 23 || m > 59) return null;
  if (period === 'pm' && h < 12) h += 12;
  if (period === 'am' && h === 12) h = 0;
  if (period && !['am', 'pm'].includes(period)) return null;
  if (h > 23) return null;
  return `${pad(h)}:${pad(m)}`;
}

function parseTimes(text) {
  const matches = [];
  const pattern = /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm|hs?)?\b/gi;
  let match;
  while ((match = pattern.exec(text))) {
    const before = text.slice(Math.max(0, match.index - 8), match.index).toLowerCase();
    const after = text.slice(match.index + match[0].length);
    // Evita interpretar el día/mes de una fecha como hora.
    if (text[match.index - 1] === '/' || text[match.index + match[0].length] === '/') continue;
    if (/\d[/-]$/.test(before)) continue;
    if (/^\s*de\s+(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)\b/i.test(after)) continue;
    const value = parseTime(match[1], match[2], match[3] === 'h' || match[3] === 'hs' ? '' : match[3]);
    if (value) matches.push({ value, source: match[0], index: match.index });
  }
  return matches;
}

function inferType(text) {
  const normalized = fold(text);
  if (/\bcita\b/.test(normalized)) return 'cita';
  if (/\breunion\b/.test(normalized)) return 'reunion';
  if (/\b(entrega|entregar|despacho)\b/.test(normalized)) return 'entrega';
  if (/\blive\b|\btransmision\b/.test(normalized)) return 'live';
  if (/\bbloque\b|\bfranja\b/.test(normalized)) return 'bloque';
  return 'evento';
}

function inferRecurrence(text) {
  const normalized = fold(text);
  if (/\b(todos los dias|cada dia|diariamente)\b/.test(normalized)) return 'daily';
  if (/\b(cada semana|semanalmente|cada lunes|cada martes|cada miercoles|cada jueves|cada viernes|cada sabado|cada domingo)\b/.test(normalized)) return 'weekly';
  if (/\b(cada mes|mensualmente)\b/.test(normalized)) return 'monthly';
  return 'none';
}

function buildTitle(text, date, times) {
  let title = String(text || '').trim();
  title = title.replace(/\b(hoy|mañana|manana|pasado mañana|pasado manana|domingo|lunes|martes|miércoles|miercoles|jueves|viernes|sábado|sabado)\b/gi, '');
  title = title.replace(/\b\d{1,2}[/-]\d{1,2}(?:[/-]\d{4})?\b/g, '');
  title = title.replace(/\b\d{1,2}\s+de\s+(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)(?:\s+de\s+\d{4})?\b/gi, '');
  for (const time of times) title = title.replace(time.source, '');
  title = title.replace(/\b(a las|a la|hasta|de|el)\b/gi, ' ');
  title = title.replace(/\ba(?=\s*\d{1,2}(?::\d{2})?\b)/gi, ' ');
  title = title.replace(/\s+a\s*$/i, '');
  title = title.replace(/[,:;|]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  title = title.replace(/^(agendar|agenda|crear|crea|programar|programa)\s+/i, '').trim();
  if (!title && date) title = 'Evento';
  return title.charAt(0).toUpperCase() + title.slice(1);
}

export function parseNaturalEvent(text, { baseDate = new Date() } = {}) {
  const raw = String(text || '').trim();
  const warnings = [];
  if (!raw) return { ok: false, errors: ['Escribí una descripción del evento.'], warnings, fields: {} };

  const date = parseDate(raw, baseDate);
  if (date?.error) return { ok: false, errors: [date.error], warnings, fields: {} };
  const times = parseTimes(raw);
  const fields = {
    type: inferType(raw),
    recurrence: inferRecurrence(raw),
    title: buildTitle(raw, date?.value, times),
    date: date?.value || '',
    start_time: times[0]?.value || '',
    end_time: times[1]?.value || '',
  };

  if (!fields.date) warnings.push('No se detectó fecha; completala antes de guardar.');
  if (!fields.start_time) warnings.push('No se detectó hora de inicio; completala antes de guardar.');
  if (times.length > 2) warnings.push('Se detectaron más de dos horas; solo se usan inicio y fin.');
  if (fields.end_time && fields.end_time <= fields.start_time) {
    warnings.push('La hora de fin no parece posterior al inicio; revisala.');
  }
  if (fields.title.length < 2) warnings.push('No se detectó un título claro; completalo antes de guardar.');

  return { ok: true, errors: [], warnings, fields, source: raw };
}
