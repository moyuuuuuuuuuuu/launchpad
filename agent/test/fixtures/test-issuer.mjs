// Local fixtures only. The desktop package omits the test tree.
import { KeyObject, sign } from 'node:crypto';
import licenses from '../../../web/license-core.js';
import releases from '../../../web/release-core.js';

function fixture(prefix, payload, keyId, key) {
  if (!(key instanceof KeyObject) || key.type !== 'private' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw new TypeError('Tests require an in-memory P-256 key');
  }
  const message = [prefix, keyId, Buffer.from(JSON.stringify(payload)).toString('base64url')].join('.');
  const bytes = sign('sha256', Buffer.from(message), { key, dsaEncoding: 'ieee-p1363' });
  return message + '.' + bytes.toString('base64url');
}
export function signLicense({ claims, keyId, privateKey }) {
  return fixture('lp' + claims.schema, licenses.normalizeClaims(claims), keyId, privateKey);
}
export function signReleaseCatalog({ catalog, allowedOrigins, keyId, privateKey }) {
  return fixture('lpr1', releases.normalize(catalog, allowedOrigins), keyId, privateKey);
}
