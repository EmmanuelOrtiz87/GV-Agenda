/**
 * GV Agenda — server/wa-reminders.mjs · Puente de recordatorios por WhatsApp.
 *
 * Envía recordatorios vencidos/vigentes como mensajes de WhatsApp vía la API
 * REST de Twilio (Messages.json), sin dependencias: fetch nativo de Node 22 +
 * Basic auth + form-urlencoded. Estilo del stack: VerifyResult (nunca throw),
 * gating honesto — sin credenciales completas el bridge NO envía nada y
 * devuelve un motivo estructurado (mismo contrato que posting providers).
 *
 * Config (settings key `wa_bridge`, JSON):
 *   { enabled, accountSid, authToken, from, to }
 *   - from: número emisor WhatsApp (sandbox Twilio: +14155238886)
 *   - to:   teléfono del operador en E.164 (ej. +549264...)
 * El dedupe por día lo resuelve la columna reminders.last_wa_at (migración v7),
 * igual que last_fired_at para Web Push.
 *
 * Self-test: tests/wa-reminders.test.mjs (fetch mockeado, payload y auth).
 */

const TWILIO_API = 'https://api.twilio.com/2010-04-01/Accounts';

/** Normaliza a destinatario WhatsApp E.164: acepta +54 9 264..., (0264) ..., etc. */
export function normalizeWaPhone(phone) {
  const digits = String(phone ?? '').replace(/[^\d+]/g, '');
  if (!digits) return null;
  const withPlus = digits.startsWith('+') ? digits : `+${digits}`;
  return /^(\+)?[1-9]\d{6,14}$/.test(withPlus) ? `whatsapp:${withPlus}` : null;
}

/** Valida la configuración del bridge. Devuelve { ok, errors?, config? }. */
export function validateWaConfig(raw) {
  const errors = {};
  let cfg;
  try {
    cfg = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    return { ok: false, errors: { wa_bridge: 'Configuración WhatsApp inválida (JSON).', wa_bridge_parse: true } };
  }
  cfg = cfg ?? {};
  // Con el puente DESACTIVADO se acepta config parcial/vacía (guardar
  // preferencias no puede fallar porque el owner todavía no cargó credenciales
  // — bug 2026-10-07: PUT settings → 400 sin Twilio configurado). El scheduler
  // es no-op con enabled:false, así que no hay riesgo de envíos.
  if (!cfg.enabled) {
    return { ok: true, config: { enabled: false, accountSid: String(cfg.accountSid ?? ''), authToken: String(cfg.authToken ?? ''), from: String(cfg.from ?? ''), to: String(cfg.to ?? '') } };
  }
  if (!cfg.accountSid || !/^AC[a-zA-Z0-9]{6,}$/.test(String(cfg.accountSid))) {
    errors.wa_account_sid = 'Account SID de Twilio inválido (empieza con AC).';
  }
  if (!cfg.authToken || String(cfg.authToken).length < 8) {
    errors.wa_auth_token = 'Auth Token de Twilio requerido.';
  }
  const from = normalizeWaPhone(cfg.from);
  if (!from) errors.wa_from = 'Número emisor inválido (E.164, ej. +14155238886).';
  const to = normalizeWaPhone(cfg.to);
  if (!to) errors.wa_to = 'Teléfono destino inválido (E.164, ej. +549264...).';
  if (Object.keys(errors).length) return { ok: false, errors };
  return {
    ok: true,
    config: { enabled: !!cfg.enabled, accountSid: cfg.accountSid, authToken: cfg.authToken, from, to },
  };
}

/** Cuerpo del mensaje para un recordatorio vencido/vigente. */
export function buildWaMessage(reminder, opts = {}) {
  const text = String(reminder?.text ?? '').trim();
  if (!text) return { ok: false, error: 'recordatorio sin texto' };
  const parts = ['GV Agenda — recordatorio', text];
  if (reminder?.due_date) parts.push(`Vence: ${reminder.due_date}`);
  if (opts.operatorName) parts.push(`Operador: ${opts.operatorName}`);
  return { ok: true, body: parts.join('\n') };
}

/**
 * Envía un WhatsApp vía Twilio. `fetchImpl` inyectable para tests.
 * Nunca throw: devuelve { ok, status, sid? } o { ok:false, error, status? }.
 */
export async function sendWhatsApp(config, body, fetchImpl = fetch) {
  const url = `${TWILIO_API}/${encodeURIComponent(config.accountSid)}/Messages.json`;
  const auth = Buffer.from(`${config.accountSid}:${config.authToken}`).toString('base64');
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Authorization': `Basic ${auth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ From: config.from, To: config.to, Body: body }).toString(),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, status: res.status, error: data.message || `twilio ${res.status}` };
    }
    return { ok: true, status: res.status, sid: data.sid };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}
