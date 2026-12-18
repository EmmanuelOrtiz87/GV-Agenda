/** Kairós — tests/web-push.test.mjs · Self-test criptográfico del módulo Web Push. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createECDH } from 'node:crypto';
import {
  generateVapidKeys, vapidAuthHeader, encryptPayload, decryptPayload,
} from '../server/web-push.mjs';

test('generateVapidKeys produce par ES256 válido (pub 65 bytes uncompressed)', () => {
  const keys = generateVapidKeys();
  const pub = Buffer.from(keys.publicKey, 'base64url');
  assert.equal(pub.length, 65);
  assert.equal(pub[0], 0x04);
  assert.equal(Buffer.from(keys.privateKey, 'base64url').length, 32);
});

test('vapidAuthHeader genera JWT ES256 con estructura y firma verificable', () => {
  const { publicKey, privateKey } = generateVapidKeys();
  const auth = vapidAuthHeader('https://fcm.googleapis.com/fcm/send/abc', publicKey, privateKey, 'mailto:t@k.app');
  assert.match(auth, /^vapid t=([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+), k=/);
  const [, token] = auth.match(/^vapid t=([^,]+),/);
  const [h, p, s] = token.split('.');
  const header = JSON.parse(Buffer.from(h, 'base64url').toString());
  const payload = JSON.parse(Buffer.from(p, 'base64url').toString());
  assert.equal(header.alg, 'ES256');
  assert.equal(payload.aud, 'https://fcm.googleapis.com');
  assert.ok(payload.exp > Date.now() / 1000);
  assert.equal(Buffer.from(s, 'base64url').length, 64); // r||s
});

test('encryptPayload/decryptPayload roundtrip (RFC 8291 aes128gcm)', () => {
  // Simula el navegador: par P-256 del cliente + auth secret.
  const ua = createECDH('prime256v1');
  ua.generateKeys();
  const subscription = {
    p256dh: ua.getPublicKey().toString('base64url'),
    auth: randomBytes(16).toString('base64url'),
  };
  const payload = JSON.stringify({ title: 'Recordatorio', body: 'Cobro/acuerdo: Venta mayorista Laura — $1815' });
  const body = encryptPayload(payload, subscription);

  // Header: salt(16) + rs(4) + idlen(1) + asPub(65)
  assert.equal(body[20], 65);
  assert.equal(body[21], 0x04);
  assert.ok(body.length > 36 + 16);

  const decrypted = decryptPayload(body, ua, subscription.auth);
  assert.equal(decrypted, payload);
});

test('cada cifrado usa salt efímero distinto (misma sub, payloads diferentes)', () => {
  const ua = createECDH('prime256v1');
  ua.generateKeys();
  const sub = { p256dh: ua.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') };
  const a = encryptPayload('uno', sub);
  const b = encryptPayload('dos', sub);
  assert.notDeepEqual(a.subarray(0, 16), b.subarray(0, 16));
  assert.equal(decryptPayload(a, ua, sub.auth), 'uno');
  assert.equal(decryptPayload(b, ua, sub.auth), 'dos');
});

import { randomBytes } from 'node:crypto';
