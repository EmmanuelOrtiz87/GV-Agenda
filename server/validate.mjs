/**
 * GV Agenda — server/validate.mjs
 *
 * Fuente única de reglas de validación (D-13). Estilo VerifyResult del stack:
 * sin throw; devuelve {ok, errors:{campo:msg}, warnings:[{code,message}]}.
 */
import { validateWaConfig } from './wa-reminders.mjs';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function str(v) {
  return typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim();
}

function isRealDate(iso) {
  if (!DATE_RE.test(iso)) return false;
  const d = new Date(`${iso}T12:00:00`);
  return (
    !Number.isNaN(d.getTime()) &&
    d.getFullYear() === Number(iso.slice(0, 4)) &&
    d.getMonth() + 1 === Number(iso.slice(5, 7)) &&
    d.getDate() === Number(iso.slice(8, 10))
  );
}

export function isValidDate(v) {
  return DATE_RE.test(v) && isRealDate(v);
}

export function isValidTime(v) {
  return TIME_RE.test(v);
}

/** Normaliza teléfono AR para wa.me (D-15). Devuelve {digits, waId, valid}. */
export function normalizePhone(raw) {
  let digits = str(raw).replace(/[^\d]/g, '');
  if (!digits) return { digits: '', waId: '', valid: false };
  if (digits.startsWith('54') && (digits.length === 12 || digits.length === 13)) {
    return { digits, waId: digits, valid: true };
  }
  if (digits.startsWith('9') && digits.length === 11) {
    return { digits, waId: `54${digits}`, valid: true };
  }
  if (digits.length === 10) {
    return { digits, waId: `549${digits}`, valid: true };
  }
  if (digits.length >= 8 && digits.length <= 15) {
    return { digits, waId: digits, valid: true };
  }
  return { digits, waId: '', valid: false };
}

export function workHours(settings) {
  try {
    const wh = JSON.parse(settings.work_hours || '{}');
    return {
      start: isValidTime(wh.start) ? wh.start : '09:00',
      end: isValidTime(wh.end) ? wh.end : '22:00',
      days: Array.isArray(wh.days) && wh.days.length ? wh.days : [1, 2, 3, 4, 5, 6],
    };
  } catch {
    return { start: '09:00', end: '22:00', days: [1, 2, 3, 4, 5, 6] };
  }
}

/** ¿La fecha+hora cae fuera del horario laboral configurado? */
export function isOutOfHours(settings, dateIso, timeHhMm) {
  if (!isValidDate(dateIso) || !isValidTime(timeHhMm)) return false;
  const wh = workHours(settings);
  const d = new Date(`${dateIso}T12:00:00`);
  const dow = d.getDay(); // 0 dom … 6 sáb
  if (!wh.days.includes(dow)) return true;
  return timeHhMm < wh.start || timeHhMm >= wh.end;
}

function result(errors = {}, warnings = []) {
  const ok = Object.keys(errors).length === 0;
  return ok ? { ok: true, errors, warnings } : { ok: false, errors, warnings };
}

/** business_id OPCIONAL (D-32): null = entidad de la vista General, sin emprendimiento. */
function optionalBusiness(body, errors) {
  if (body.business_id == null || body.business_id === '') return null;
  const b = Number(body.business_id);
  if (!Number.isInteger(b) || b <= 0) errors.business_id = 'Emprendimiento inválido.';
  return b;
}

export function validateContact(body) {
  const errors = {};
  const warnings = [];
  const name = str(body.name);
  const phoneRaw = str(body.phone);
  if (name.length < 2) errors.name = 'El nombre es obligatorio (mínimo 2 caracteres).';
  if (name.length > 80) errors.name = 'El nombre no puede superar 80 caracteres.';
  const phone = normalizePhone(phoneRaw);
  if (!phoneRaw) errors.phone = 'El teléfono es obligatorio.';
  else if (!phone.valid) errors.phone = 'Teléfono inválido. Ej: 11 5555 4444 o +54 9 11 5555 4444.';
  if (str(body.category).length > 30) errors.category = 'Categoría demasiado larga.';
  if (str(body.category_detail ?? '').length > 120) errors.category_detail = 'Detalle de categoría demasiado largo (máx 120).';
  return result(errors, warnings);
}

export function validateEvent(body) {
  const errors = {};
  const warnings = [];
  const title = str(body.title);
  const date = str(body.date);
  const start = str(body.start_time);
  const end = str(body.end_time);
  const duration = body.duration_min === '' || body.duration_min == null ? null : Number(body.duration_min);
  const type = str(body.type) || 'evento';
  const TYPES = ['evento', 'reunion', 'entrega', 'live', 'cita', 'bloque'];
  optionalBusiness(body, errors);
  if (!TYPES.includes(type)) errors.type = 'Tipo de evento no válido.';
  if (title.length < 2) errors.title = 'El título es obligatorio (mínimo 2 caracteres).';
  if (title.length > 120) errors.title = 'El título no puede superar 120 caracteres.';
  if (!isValidDate(date)) errors.date = 'Fecha inválida (AAAA-MM-DD).';
  if (!isValidTime(start)) errors.start_time = 'Hora de inicio inválida (HH:MM).';
  if (end && !isValidTime(end)) errors.end_time = 'Hora de fin inválida (HH:MM).';
  if (end && isValidTime(end) && isValidTime(start) && end <= start) {
    errors.end_time = 'La hora de fin debe ser posterior a la de inicio.';
  }
  if (duration != null && (!Number.isFinite(duration) || duration < 5 || duration > 1440)) {
    errors.duration_min = 'La duración debe estar entre 5 y 1440 minutos.';
  }
  if (type === 'bloque' && !end && duration == null) {
    errors.end_time = 'Un bloque necesita hora de fin o duración.';
  }
  // Recurrencia (RF-55): regla + fin opcional (>= fecha de inicio).
  const RECURRENCES = ['none', 'daily', 'weekly', 'monthly'];
  const recurrence = str(body.recurrence) || 'none';
  if (!RECURRENCES.includes(recurrence)) errors.recurrence = 'Regla de repetición no válida.';
  const recEnd = str(body.recurrence_end);
  if (recEnd && !isValidDate(recEnd)) errors.recurrence_end = 'Fecha de fin de repetición inválida (AAAA-MM-DD).';
  if (recEnd && isValidDate(recEnd) && isValidDate(date) && recEnd < date) {
    errors.recurrence_end = 'El fin de la repetición no puede ser anterior a la primera fecha.';
  }
  return result(errors, warnings);
}

export function validateNote(body) {
  const errors = {};
  const bodyText = str(body.body);
  const date = str(body.date);
  if (bodyText.length < 1) errors.body = 'El contenido de la nota es obligatorio.';
  if (bodyText.length > 5000) errors.body = 'La nota no puede superar 5000 caracteres.';
  if (date && !isValidDate(date)) errors.date = 'Fecha inválida (AAAA-MM-DD).';
  return result(errors);
}

export function validateReminder(body) {
  const errors = {};
  const text = str(body.text);
  const due = str(body.due_date);
  if (text.length < 2) errors.text = 'Describí el recordatorio (mínimo 2 caracteres).';
  if (text.length > 300) errors.text = 'El texto no puede superar 300 caracteres.';
  if (due && !isValidDate(due)) errors.due_date = 'Fecha inválida (AAAA-MM-DD).';
  return result(errors);
}

export function validateCalculation(body, evaluated) {
  const errors = {};
  const expr = str(body.expression);
  if (!expr) errors.expression = 'Ingresá una operación.';
  else if (!evaluated || !evaluated.ok) errors.expression = evaluated?.error || 'Operación inválida.';
  if (str(body.label).length > 80) errors.label = 'Etiqueta demasiado larga.';
  const due = str(body.due_date);
  if (due && !isValidDate(due)) errors.due_date = 'Fecha inválida (AAAA-MM-DD).';
  return result(errors);
}

export const STATUSES = {
  event: ['pendiente', 'confirmado', 'completado', 'cancelado'],
  note: ['activa', 'resuelta', 'cancelada'],
  reminder: ['activo', 'pausado', 'resuelto', 'cancelado'],
};

export function validateStatus(entity, status, reason) {
  const errors = {};
  const allowed = STATUSES[entity] || [];
  if (!allowed.includes(status)) errors.status = `Estado no válido para ${entity}.`;
  if ((status === 'cancelado' || status === 'pausado') && str(reason).length < 3) {
    errors.status_reason = 'Indicá el motivo (mínimo 3 caracteres).';
  }
  return result(errors);
}

/** Valida un JSON de horario laboral {start, end, days}. Devuelve null o el mensaje de error. */
export function validateWorkHours(raw) {
  let wh;
  try { wh = JSON.parse(raw); } catch { return 'Configuración de horario inválida.'; }
  if (!wh || typeof wh !== 'object') return 'Configuración de horario inválida.';
  if (!isValidTime(str(wh.start))) return 'Hora de inicio inválida.';
  if (!isValidTime(str(wh.end))) return 'Hora de fin inválida.';
  if (str(wh.end) <= str(wh.start)) return 'La hora de fin debe ser posterior a la de inicio.';
  if (!Array.isArray(wh.days) || wh.days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) {
    return 'Días inválidos (0=dom … 6=sáb).';
  }
  return null;
}

export function validateSettings(body) {
  const errors = {};
  if (body.work_hours != null) {
    const err = validateWorkHours(body.work_hours);
    if (err) errors.work_hours = err;
  }
  if (str(body.operator_name ?? '').length > 60) errors.operator_name = 'Máximo 60 caracteres.';
  if (body.operators != null) {
    let ops;
    try { ops = JSON.parse(body.operators); } catch { ops = null; }
    // D-25: operadores con rol — acepta "Nombre" (legacy → admin) o {name, role}
    const valid = Array.isArray(ops) && ops.length <= 20
      && ops.every((o) => {
        const name = str(typeof o === 'string' ? o : o?.name);
        const role = typeof o === 'string' ? 'admin' : str(o?.role) || 'admin';
        return name.length >= 1 && name.length <= 60 && ['admin', 'empleado'].includes(role);
      });
    if (!valid) errors.operators = 'Lista de operadores inválida (máximo 20, nombre 1-60 caracteres, rol admin|empleado).';
  }
  if (str(body.active_operator ?? '').length > 60) errors.active_operator = 'Máximo 60 caracteres.';
  if (str(body.wa_default_message ?? '').length > 300) errors.wa_default_message = 'Máximo 300 caracteres.';
  // Plantillas de WhatsApp (globales y por emprendimiento): JSON objeto de strings.
  for (const key of ['wa_templates', 'wa_templates_default']) {
    if (body[key] == null) continue;
    let tpl;
    try { tpl = JSON.parse(body[key]); } catch { tpl = null; }
    if (!tpl || typeof tpl !== 'object' || Array.isArray(tpl)) {
      errors[key] = 'Plantillas inválidas (se esperaba un objeto JSON).';
      continue;
    }
    const values = Object.values(tpl).flatMap((v) => (v && typeof v === 'object' ? Object.values(v) : [v]));
    if (values.some((v) => typeof v !== 'string' || v.length > 500)) {
      errors[key] = 'Cada plantilla debe ser texto de hasta 500 caracteres.';
    }
  }
  // Puente WhatsApp de recordatorios (wa-reminders.mjs): JSON con credenciales
  // Twilio + números. La validación estructural vive en el módulo del bridge.
  if (body.wa_bridge != null) {
    const wa = validateWaConfig(body.wa_bridge);
    if (!wa.ok) Object.assign(errors, wa.errors);
  }
  // Contacto GV del footer: fijo en el sello (D-30), ya no es configuración de la app.
  return result(errors);
}
