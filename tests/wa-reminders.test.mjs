/**
 * GV Agenda — tests/wa-reminders.test.mjs · Puente WhatsApp (Twilio) sin deps.
 *
 * Cobertura:
 *  - normalizeWaPhone: E.164, formatos AR sucios, rechazos.
 *  - validateWaConfig: JSON string y objeto, SID inválido, campos faltantes.
 *  - buildWaMessage: texto, vencimiento, operador, rechazo vacío.
 *  - sendWhatsApp con fetch mockeado: URL, Basic auth, form-urlencoded,
 *    201 → ok+sid, error estructurado, red caída (nunca throw).
 *  - Api.dueReminderWhatsApp contra DB temporal: gating honesto (disabled /
 *    no-config), envío + dedupe por last_wa_at, error transitorio reintenta.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeWaPhone, validateWaConfig, buildWaMessage, sendWhatsApp } from '../server/wa-reminders.mjs';
import { Api } from '../server/api.mjs';

describe('normalizeWaPhone', () => {
  test('normaliza formatos sucios a whatsapp:E.164', () => {
    assert.equal(normalizeWaPhone('+54 9 264 454-2221'), 'whatsapp:+5492644542221');
    assert.equal(normalizeWaPhone('5492644542221'), 'whatsapp:+5492644542221');
    assert.equal(normalizeWaPhone('+14155238886'), 'whatsapp:+14155238886');
  });
  test('rechaza números sin país válido (E.164 no arranca con 0)', () => {
    assert.equal(normalizeWaPhone('011 4444-2222'), null);
  });
  test('rechaza vacíos y basura', () => {
    assert.equal(normalizeWaPhone(''), null);
    assert.equal(normalizeWaPhone('hola'), null);
    assert.equal(normalizeWaPhone(null), null);
    assert.equal(normalizeWaPhone('+'), null);
  });
});

describe('validateWaConfig', () => {
  const GOOD = { enabled: true, accountSid: 'AC1234567890abcdef', authToken: 'tokensecreto123', from: '+14155238886', to: '+5492644542221' };

  test('acepta objeto completo', () => {
    const r = validateWaConfig(GOOD);
    assert.equal(r.ok, true);
    assert.equal(r.config.from, 'whatsapp:+14155238886');
    assert.equal(r.config.to, 'whatsapp:+5492644542221');
  });
  test('acepta string JSON (como lo guarda la UI)', () => {
    const r = validateWaConfig(JSON.stringify(GOOD));
    assert.equal(r.ok, true);
    assert.equal(r.config.enabled, true);
  });
  test('rechaza SID sin AC, token corto y teléfonos inválidos', () => {
    const r = validateWaConfig({ ...GOOD, accountSid: 'XX123', authToken: 'x', from: 'abc' });
    assert.equal(r.ok, false);
    assert.ok(r.errors.wa_account_sid);
    assert.ok(r.errors.wa_auth_token);
    assert.ok(r.errors.wa_from);
  });
  test('rechaza JSON inválido sin throw', () => {
    const r = validateWaConfig('{no-soy-json');
    assert.equal(r.ok, false);
    assert.ok(r.errors.wa_bridge);
  });
});

describe('buildWaMessage', () => {
  test('arma cuerpo con texto y vencimiento', () => {
    const r = buildWaMessage({ text: 'Cobrar factura', due_date: '2026-10-06' });
    assert.equal(r.ok, true);
    assert.match(r.body, /^GV Agenda — recordatorio\nCobrar factura\nVence: 2026-10-06$/);
  });
  test('sin texto no envía', () => {
    assert.equal(buildWaMessage({ text: '  ' }).ok, false);
  });
});

describe('sendWhatsApp (fetch mockeado)', () => {
  const CFG = { accountSid: 'AC1234567890abcdef', authToken: 'tokensecreto123', from: 'whatsapp:+14155238886', to: 'whatsapp:+5492644542221' };

  test('201 → ok + sid, payload form-urlencoded con Basic auth', async () => {
    let captured;
    const fake = async (url, init) => {
      captured = { url, init };
      return { ok: true, status: 201, json: async () => ({ sid: 'SM123' }) };
    };
    const out = await sendWhatsApp(CFG, 'hola', fake);
    assert.equal(out.ok, true);
    assert.equal(out.sid, 'SM123');
    assert.match(captured.url, /\/2010-04-01\/Accounts\/AC1234567890abcdef\/Messages\.json$/);
    assert.equal(captured.init.headers.Authorization, `Basic ${Buffer.from('AC1234567890abcdef:tokensecreto123').toString('base64')}`);
    assert.match(captured.init.body, /From=whatsapp%3A%2B14155238886/);
    assert.match(captured.init.body, /To=whatsapp%3A%2B5492644542221/);
    assert.match(captured.init.body, /Body=hola/);
  });
  test('error de Twilio → { ok:false } estructurado, sin throw', async () => {
    const fake = async () => ({ ok: false, status: 400, json: async () => ({ message: 'Invalid parameter' }) });
    const out = await sendWhatsApp(CFG, 'hola', fake);
    assert.equal(out.ok, false);
    assert.equal(out.status, 400);
    assert.equal(out.error, 'Invalid parameter');
  });
  test('red caída → error transitorio, sin throw', async () => {
    const fake = async () => { throw new Error('ECONNREFUSED'); };
    const out = await sendWhatsApp(CFG, 'hola', fake);
    assert.equal(out.ok, false);
    assert.match(out.error, /ECONNREFUSED/);
    assert.equal(out.status, undefined);
  });
});

describe('Api.dueReminderWhatsApp (DB temporal)', () => {
  let dir;
  let api;

  const seedReminder = () => api.db.prepare(
    `INSERT INTO reminders (text, due_date, status, archived, created_at, updated_at)
     VALUES (?, ?, 'activo', 0, datetime('now'), datetime('now'))`,
  ).run('Cobrar factura', '2026-10-01').lastInsertRowid;

  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'gvag-wa-test-'));
    api = new Api(join(dir, 'test.db'));
  });
  after(() => {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows lock */ }
  });

  test('sin config → no-op estructurado', async () => {
    assert.deepEqual(await api.dueReminderWhatsApp(), { sent: 0, reason: 'disabled' });
  });
  test('config incompleta → no-config', async () => {
    api.db.prepare(`INSERT OR REPLACE INTO settings (key, value) VALUES ('wa_bridge', ?)`)
      .run(JSON.stringify({ enabled: true, accountSid: 'AC1234567890abcdef' }));
    assert.deepEqual(await api.dueReminderWhatsApp(), { sent: 0, reason: 'no-config' });
  });
  test('envía y marca last_wa_at; segunda pasada no repite', async () => {
    const id = seedReminder();
    api.db.prepare(`INSERT OR REPLACE INTO settings (key, value) VALUES ('wa_bridge', ?)`).run(JSON.stringify({
      enabled: true, accountSid: 'AC1234567890abcdef', authToken: 'tokensecreto123',
      from: '+14155238886', to: '+5492644542221',
    }));
    let calls = 0;
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => { calls++; return { ok: true, status: 201, json: async () => ({ sid: 'SM' + calls }) }; };
    try {
      const first = await api.dueReminderWhatsApp();
      assert.equal(first.sent, 1);
      const row = api.db.prepare('SELECT last_wa_at FROM reminders WHERE id = ?').get(id);
      assert.ok(row.last_wa_at, 'last_wa_at marcado');
      const second = await api.dueReminderWhatsApp();
      assert.equal(second.sent, 0);
      assert.equal(calls, 1, 'un solo envío total');
    } finally {
      globalThis.fetch = origFetch;
    }
  });
  test('error transitorio NO marca last_wa_at (reintenta)', async () => {
    api.db.prepare(`INSERT INTO reminders (text, due_date, status, archived, created_at, updated_at)
                    VALUES ('Reintento', '2026-10-01', 'activo', 0, datetime('now'), datetime('now'))`).run();
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => { throw new Error('EAI_AGAIN'); };
    try {
      const out = await api.dueReminderWhatsApp();
      assert.equal(out.sent, 0);
      assert.equal(out.failed[0].transient, true);
      const row = api.db.prepare(`SELECT last_wa_at FROM reminders WHERE text = 'Reintento'`).get();
      assert.equal(row.last_wa_at, null);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

test('validateWaConfig: puente DESACTIVADO acepta config vacía/parcial (bug 2026-10-07 — guardar preferencias no puede fallar sin Twilio)', () => {
  const vacia = validateWaConfig({ enabled: false, accountSid: '', authToken: '', from: '', to: '' });
  assert.equal(vacia.ok, true, 'config vacía + disabled → ok');
  assert.equal(vacia.config.enabled, false);

  const parcial = validateWaConfig({ enabled: false, accountSid: 'AC123456789' });
  assert.equal(parcial.ok, true, 'config parcial + disabled → ok');

  const stringJson = validateWaConfig(JSON.stringify({ enabled: false }));
  assert.equal(stringJson.ok, true);

  // Activada SÍ exige credenciales completas (comportamiento estricto intacto).
  const activaIncompleta = validateWaConfig({ enabled: true, accountSid: '', authToken: '' });
  assert.equal(activaIncompleta.ok, false);
  assert.ok(activaIncompleta.errors.wa_account_sid);
});

// Regresión bug 2026-10-07: guardar Preferencias con el puente desactivado y sin
// credenciales no puede fallar (PUT settings 400). Con el puente activado el
// gateo estricto se mantiene.
test('validateWaConfig: disabled acepta config vacía/parcial; enabled exige credenciales', () => {
  const vacia = validateWaConfig({ enabled: false, accountSid: '', authToken: '', from: '', to: '' });
  assert.equal(vacia.ok, true);
  assert.equal(vacia.config.enabled, false);

  const parcial = validateWaConfig({ enabled: false, accountSid: 'AC123456789' });
  assert.equal(parcial.ok, true);

  const stringJson = validateWaConfig(JSON.stringify({ enabled: false }));
  assert.equal(stringJson.ok, true);

  const activaIncompleta = validateWaConfig({ enabled: true, accountSid: '', authToken: '' });
  assert.equal(activaIncompleta.ok, false);
  assert.ok(activaIncompleta.errors.wa_account_sid);
});
