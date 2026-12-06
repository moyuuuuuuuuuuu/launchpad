import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { createAgent } from '../server.mjs';
import { signLicense } from '../license-credentials.mjs';

const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const now = '2027-01-10T00:00:00.000Z';
const platform = { system: { os: 'windows', name: 'Test PC' }, actions: [], listInstalledApps: async () => [], getAudio: async () => ({ available: false }) };
const claims = { schema: 1, product: 'launchpad-pro', licenseId: 'license-1', subjectId: 'customer-1', deviceId: 'controller-1',
  issuedAt: now, subscriptionUntil: '2028-01-10T00:00:00.000Z', trialUntil: null, fallbackFeatureVersion: '1.0' };
const credential = () => signLicense({ claims, privateKey: keys.privateKey, keyId: 'test-only' });
async function temporary(fn) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'launchpad-license-api-'));
  let agent;
  const stop = async () => { if (agent?.server.listening) await new Promise(resolve => agent.server.close(resolve)); };
  const start = async (extra = {}) => {
    await stop();
    agent = await createAgent({ dataDir, platform, discovery: false, pairCode: '123456', licenseNow: () => now, ...extra });
    await new Promise(resolve => agent.server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${agent.server.address().port}/api/`;
    return async (route, method = 'GET', body, token) => fetch(base + route, { method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body) });
  };
  try { await fn(start); } finally { await stop(); await rm(dataDir, { recursive: true, force: true }); }
}

test('license endpoints require pairing and unconfigured production installs remain free', async () => temporary(async start => {
  const request = await start({licensePublicKeys:{}});
  assert.equal((await request('license')).status, 401);
  assert.equal((await request('license', 'POST', {})).status, 401);
  const { token } = await (await request('pair', 'POST', { code: '123456' })).json();
  const free = await (await request('license', 'GET', undefined, token)).json();
  assert.equal(free.configured, false);
  assert.equal(free.canUsePro, false);
  const rejected = await request('license', 'POST', { controllerId: 'controller-1', credential: credential() }, token);
  assert.equal(rejected.status, 400);
  const status = await request('status', 'GET', undefined, token);
  assert.equal(status.status, 200, 'existing free endpoints remain usable');
}));

test('signed activation binds only that paired controller, persists, and never returns its token', async () => temporary(async start => {
  const config = { licensePublicKeys: { 'test-only': keys.publicKey }, licenseVersion: '1.6.0' };
  let request = await start(config);
  const { token } = await (await request('pair', 'POST', { code: '123456' })).json();
  const response = await request('license', 'POST', { controllerId: 'controller-1', credential: credential() }, token);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.canUsePro, true);
  assert.equal(result.controllerId, 'controller-1');
  assert(!JSON.stringify(result).includes('lp1.'));
  const other = await (await request('pair', 'POST', { code: '123456' })).json();
  assert.equal((await (await request('license', 'GET', undefined, other.token)).json()).canUsePro, false);
  assert.equal((await request('license', 'POST', { controllerId: 'controller-2', credential: credential() }, token)).status, 403);
  request = await start(config);
  assert.equal((await (await request('license', 'GET', undefined, token)).json()).canUsePro, true);
}));

test('invalid signatures do not bind a controller or block free operation', async () => temporary(async start => {
  const request = await start({ licensePublicKeys: { 'test-only': keys.publicKey } });
  const { token } = await (await request('pair', 'POST', { code: '123456' })).json();
  assert.equal((await request('license', 'POST', { controllerId: 'controller-1', credential: 'fake' }, token)).status, 400);
  const result = await (await request('license', 'GET', undefined, token)).json();
  assert.equal(result.controllerId, null);
  assert.equal(result.canUsePro, false);
  assert.equal((await request('apps', 'GET', undefined, token)).status, 200);
}));

test('the bundled Pro public key alone does not grant Pro and rejects an unrelated signing root',async()=>temporary(async start=>{
 const request=await start();const {token}=await(await request('pair','POST',{code:'123456'})).json();const free=await(await request('license','GET',undefined,token)).json();assert.equal(free.configured,true);assert.equal(free.canUsePro,false);assert.equal((await request('license','POST',{controllerId:'controller-1',credential:credential()},token)).status,400);assert.equal((await request('status','GET',undefined,token)).status,200);
}));
