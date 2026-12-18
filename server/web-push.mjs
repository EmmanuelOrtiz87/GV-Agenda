/**
 * Kairós — server/web-push.mjs · Web Push nativo sin dependencias.
 *
 * Implementa los dos RFC del Web Push protocol con node:crypto:
 * - RFC 8292 (VAPID): token JWT ES256 firmado con la clave del servidor.
 * - RFC 8291 (aes128gcm): cifrado del payload para la suscripción del navegador
 *   (ECDH P-256 + HKDF-SHA256 + AES-128-GCM), formato binario salt|rs|keyid|ct.
 *
 * Self-test: tests/web-push.test.mjs cifra con una "suscripción" generada localmente
 * y descifra con su clave privada — valida ECDH, HKDF, AES y el formato de record.
 *
 * Requisito operativo: el push service (fcm.googleapis.com / autopush) solo acepta
 * orígenes HTTPS y suscripciones emitidas en secure context — la app debe estar
 * publicada con TLS (ver docs/MOBILE-ANDROID.md).
 */
import {
  createECDH, createCipheriv, createDecipheriv, hkdfSync, randomBytes,
  generateKeyPairSync, createPrivateKey, sign,
} from 'node:crypto';

const B64URL = (buf) => Buffer.from(buf).toString('base64url');
const fromB64URL = (s) => Buffer.from(s, 'base64url');

/** Par de claves VAPID (ES256): publicKey (uncompressed 65b) y privateKey (32b d), base64url. */
export function generateVapidKeys() {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = privateKey.export({ format: 'jwk' });
  const publicKey = Buffer.concat([Buffer.from([0x04]), fromB64URL(jwk.x), fromB64URL(jwk.y)]);
  return { publicKey: B64URL(publicKey), privateKey: jwk.d };
}

/** Authorization VAPID para un endpoint (RFC 8292 §4). El token cubre 12 h. */
export function vapidAuthHeader(endpoint, publicKey, privateKey, subject = 'mailto:admin@kairos.app') {
  const origin = new URL(endpoint).origin;
  const header = B64URL(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const payload = B64URL(JSON.stringify({
    aud: origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: subject,
  }));
  const unsigned = `${header}.${payload}`;
  const keyObject = createPrivateKey({
    key: {
      kty: 'EC', crv: 'P-256',
      x: fromB64URL(publicKey).subarray(1, 33).toString('base64url'),
      y: fromB64URL(publicKey).subarray(33, 65).toString('base64url'),
      d: privateKey,
    },
    format: 'jwk',
  });
  // ES256 = ECDSA P-256/SHA-256 con firma raw r||s (ieee-p1363), no DER.
  const signature = sign('sha256', Buffer.from(unsigned), { key: keyObject, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${unsigned}.${B64URL(signature)}, k=${publicKey}`;
}

/**
 * Cifra `payload` (string) para una suscripción PushManager {p256dh, auth}
 * (RFC 8291 aes128gcm). Devuelve el body binario listo para POST al push service.
 */
export function encryptPayload(payload, { p256dh, auth }) {
  const uaPub = fromB64URL(p256dh);
  const uaAuth = fromB64URL(auth);

  // Par efímero del application server (AS).
  const as = createECDH('prime256v1');
  as.generateKeys();
  const asPub = as.getPublicKey();
  const ecdhSecret = as.computeSecret(uaPub);

  // IKM = HKDF(salt=auth, ikm=ecdh_secret, info="WebPush: info" 0x00 UA_pub AS_pub, 32)
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), uaPub, asPub]);
  const ikm = Buffer.from(hkdfSync('sha256', ecdhSecret, uaAuth, info, 32));

  const salt = randomBytes(16);
  const prkKey = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: auth\0'), 32));
  const cek = Buffer.from(hkdfSync('sha256', prkKey, salt, Buffer.from('Content-Encoding: key\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', prkKey, salt, Buffer.from('Content-Encoding: nonce\0'), 12));

  // Record único: payload || delimiter 0x02 (último registro) || padding de ceros.
  const pt = Buffer.concat([
    Buffer.from(payload, 'utf8'),
    Buffer.from([0x02]),
    Buffer.alloc(32), // padding
  ]);
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const ct = Buffer.concat([cipher.update(pt), cipher.final(), cipher.getAuthTag()]);

  // Header aes128gcm: salt(16) | rs(4 BE) | idlen(1) | keyid (AS pub uncompressed)
  const rs = 4096;
  const header = Buffer.concat([
    salt,
    Buffer.from([0, 0, rs >> 8, rs & 0xff]),
    Buffer.from([asPub.length]),
    asPub,
  ]);
  return Buffer.concat([header, ct]);
}

/** Descifra un body aes128gcm con la clave privada del navegador (solo self-test). */
export function decryptPayload(body, uaPriv, uaAuth) {
  const salt = body.subarray(0, 16);
  const idlen = body[20];
  const asPub = body.subarray(21, 21 + idlen);
  const ct = body.subarray(21 + idlen);

  const ecdhSecret = uaPriv.computeSecret(asPub);
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), uaPriv.getPublicKey(), asPub]);
  const ikm = Buffer.from(hkdfSync('sha256', ecdhSecret, fromB64URL(uaAuth), info, 32));
  const prkKey = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: auth\0'), 32));
  const cek = Buffer.from(hkdfSync('sha256', prkKey, salt, Buffer.from('Content-Encoding: key\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', prkKey, salt, Buffer.from('Content-Encoding: nonce\0'), 12));

  const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(ct.subarray(ct.length - 16));
  const pt = Buffer.concat([decipher.update(ct.subarray(0, ct.length - 16)), decipher.final()]);
  // payload || 0x02 || padding(0x00*): el plaintext es lo anterior al último delimitador.
  const delim = pt.lastIndexOf(0x02);
  return pt.subarray(0, delim).toString('utf8');
}

/**
 * POST al push service. { ok, status } — 201/200 ok; 404/410 = suscripción muerta
 * (el caller debe borrarla); otro status = reintentar más tarde.
 */
export async function sendNotification(endpoint, keys, payload, vapidKeys, opts = {}) {
  const body = encryptPayload(payload, keys);
  const auth = vapidAuthHeader(endpoint, vapidKeys.publicKey, vapidKeys.privateKey, opts.subject);
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: auth,
      TTL: String(opts.ttl ?? 86400),
      'Content-Type': 'application/octet-stream',
      'Content-Encoding': 'aes128gcm',
      Urgency: opts.urgency ?? 'normal',
    },
    body,
  });
  return { ok: res.status === 201 || res.status === 200, status: res.status };
}
