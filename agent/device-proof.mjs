import { createHash, createPublicKey, verify, randomBytes } from 'node:crypto';

const invalid = message => { throw Object.assign(new Error(message), { status: 400 }); };
export function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  return JSON.stringify(value);
}
export function deviceKey(value) {
  try {
    if (value?.kty !== 'EC' || value.crv !== 'P-256' || value.d !== undefined || !/^[A-Za-z0-9_-]{43}$/.test(value.x) || !/^[A-Za-z0-9_-]{43}$/.test(value.y)) throw 0;
    return createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: value.x, y: value.y }, format: 'jwk' }).export({ format: 'jwk' });
  } catch { invalid('设备身份公钥无效'); }
}
const digest = value => createHash('sha256').update(value).digest('hex');
export const deviceId = key => 'd_' + digest(canonical(deviceKey(key)));
export const proofBytes = payload => Buffer.from('launchpad-license-device/v1\n' + canonical(payload));
export function verifyDeviceProof(payload, key, signature) {
  try {
    if (typeof signature !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(signature) || Buffer.from(signature, 'base64url').toString('base64url') !== signature) return false;
    return verify('sha256', proofBytes(payload), { key: createPublicKey({ key: deviceKey(key), format: 'jwk' }), dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'));
  } catch { return false; }
}

/** Short-lived, single-use proof binds an installation, pairing and exact credential(s). */
export function createLicenseActivationProof({ hostId, now = Date.now }) {
  const pending = new Map();
  function prune() { const at = now(); for (const [id, row] of pending) if (row.expires <= at) pending.delete(id); return at; }
  const bundleHash = (credential, priorAccountRevocation) => {
    if (typeof credential !== 'string' || credential.length > 16384 || priorAccountRevocation !== undefined && (typeof priorAccountRevocation !== 'string' || priorAccountRevocation.length > 16384)) invalid('授权凭据无效');
    return digest(canonical({ credential, priorAccountRevocation: priorAccountRevocation ?? null }));
  };
  return {
    create(owner, input) {
      const at = prune(), key = deviceKey(input.publicKey), controllerId = deviceId(key);
      if (pending.size >= 256 || [...pending.values()].filter(row => row.owner === owner).length >= 4) throw Object.assign(new Error('设备身份验证请求过多，请稍后重试'), { status: 429 });
      const id = 'activation_' + randomBytes(16).toString('hex');
      const payload = { schema: 1, purpose: 'launchpad-license-activation', issuer: hostId, id, action: 'restore', deviceId: controllerId, pairingId: owner,
        nonce: randomBytes(32).toString('base64url'), credentialHash: bundleHash(input.credential, input.priorAccountRevocation), expiresAt: new Date(at + 300000).toISOString() };
      pending.set(id, { owner, payload, key, expires: at + 300000, attempts: 0 }); return payload;
    },
    consume(owner, input) {
      prune(); const row = pending.get(input.challengeId);
      if (!row || row.owner !== owner) throw Object.assign(new Error('设备身份验证已失效，请重新恢复授权'), { status: 403 });
      if (++row.attempts >= 5) pending.delete(input.challengeId);
      if (input.controllerId !== row.payload.deviceId || bundleHash(input.credential, input.priorAccountRevocation) !== row.payload.credentialHash || !verifyDeviceProof(row.payload, row.key, input.signature))
        throw Object.assign(new Error('授权设备证明无效或凭据已改变'), { status: 403 });
      pending.delete(input.challengeId); return row.payload.deviceId;
    },
    revoke(owner) { for (const [id, row] of pending) if (row.owner === owner) pending.delete(id); },
  };
}
