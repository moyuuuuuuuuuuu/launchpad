import Core from '../web/license-core.js';
import { createPrivateKey, createPublicKey, KeyObject, sign, verify } from 'node:crypto';

// Signing keys stay on the issuer. Installed apps only verify against the
// explicitly provisioned public keys bundled with the application.
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const KEY_ID = /^[A-Za-z0-9_-]{1,64}$/;
const verifiedResults = new WeakSet();
const {time,normalizeClaims} = Core;

function keyObject(value, privateKey = false) {
  const key = value instanceof KeyObject ? value : privateKey ? createPrivateKey(value) : createPublicKey(value);
  if (key.type !== (privateKey ? 'private' : 'public') || key.asymmetricKeyType !== 'ec' ||
      key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') throw new TypeError('A P-256 key is required');
  return key;
}

function decode(part) {
  if (!/^[A-Za-z0-9_-]+$/.test(part)) throw new TypeError('Invalid license encoding');
  const bytes = Buffer.from(part, 'base64url');
  if (bytes.toString('base64url') !== part) throw new TypeError('Invalid license encoding');
  return bytes;
}

/** Issuer-only operation: call only after verifying the payment ledger. */
export function signLicense({ claims, privateKey, keyId }) {
  if (typeof keyId !== 'string' || !KEY_ID.test(keyId)) throw new TypeError('Invalid signing key ID');
  const payload = Buffer.from(JSON.stringify(normalizeClaims(claims))).toString('base64url');
  const message = `lp${claims.schema}.${keyId}.${payload}`;
  const signature = sign('sha256', Buffer.from(message), { key: keyObject(privateKey, true), dsaEncoding: 'ieee-p1363' });
  return `${message}.${signature.toString('base64url')}`;
}

/**
 * Verify a device-bound offline credential. The caller must provision trusted
 * public keys and supply a trusted/monotonic time; this function cannot itself
 * prevent a user rolling back their OS clock or cloning their local device ID.
 */
export function verifyLicense({ token, publicKeys, deviceId, at }) {
  if (typeof token !== 'string' || token.length > 16384) throw new TypeError('Invalid license token');
  if (typeof deviceId !== 'string' || !ID.test(deviceId)) throw new TypeError('Invalid expected device ID');
  const now = time(at, 'verification time');
  const parts = token.split('.');
  if (parts.length !== 4 || !['lp1', 'lp2'].includes(parts[0]) || !KEY_ID.test(parts[1])) throw new TypeError('Invalid license token');
  const [, keyId, payload, signature] = parts;
  if (!publicKeys || !Object.hasOwn(publicKeys, keyId)) throw new Error('Unknown license signing key');
  const bytes = decode(signature);
  if (bytes.length !== 64 || !verify('sha256', Buffer.from(parts.slice(0, 3).join('.')),
    { key: keyObject(publicKeys[keyId]), dsaEncoding: 'ieee-p1363' }, bytes)) throw new Error('Invalid license signature');
  const claims = normalizeClaims(JSON.parse(decode(payload).toString('utf8')));
  if (parts[0] !== `lp${claims.schema}`) throw new TypeError('License protocol does not match its schema');
  if (claims.deviceId !== deviceId) throw new Error('License belongs to a different device');
  if (time(claims.issuedAt, 'issuedAt') > now) throw new Error('License was issued after the verification time');
  const result = Core.evaluate(claims,keyId,at);
  verifiedResults.add(result);
  return result;
}

// Use only with verifyLicense's result and the app's trusted running version,
// never a client-supplied "verified" object or a claimed release version.
export function licenseAllowsVersion(verified, version) {
  if (!verifiedResults.has(verified)) throw new TypeError('A verified license result is required');
  return Core.allows(verified,version);
}
