import { test } from 'node:test';
import assert from 'node:assert/strict';
import { networkInterfaces } from 'node:os';
import { createLicensingHttpServer, gatewaySettings } from '../http.mjs';

const issuer = 'https://license.example.test';
test('gateway is opt-in and requires one distinct private IPv4 peer', () => {
  assert.equal(gatewaySettings(), undefined);
  for (const bad of [undefined, '', '0.0.0.0', '::', '127.0.0.1', '172.32.0.1', '8.8.8.8', '10.0.0.0/8', 'localhost', '10.0.0.1,10.0.0.2']) {
    assert.throws(() => gatewaySettings(bad, '10.0.0.2'));
    assert.throws(() => gatewaySettings('10.0.0.1', bad));
  }
  assert.throws(() => gatewaySettings('10.0.0.2', '10.0.0.2'));
  const options = { gatewayBind: '172.30.235.19', gatewayPeer: '172.30.235.18' };
  assert.throws(() => createLicensingHttpServer({ ...options, issuer: 'http://127.0.0.1', development: true }));
  assert.deepEqual(gatewaySettings(options.gatewayBind, options.gatewayPeer), {bind: options.gatewayBind, peer: options.gatewayPeer});
});

test('loopback is still the only allowed primary listener', async () => {
  const app = createLicensingHttpServer({issuer, service: {async close() {}}});
  try {
    for (const host of ['0.0.0.0', '10.0.0.1', '::']) await assert.rejects(app.listen({ host }));
  } finally { await app.close(); }
});

const local = Object.values(networkInterfaces()).flat().find(n => n.family === 'IPv4' &&
  /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(n.address))?.address;
test('a non-gateway peer cannot impersonate clients, loopback health and shutdown still work',
  {skip: !local || process.env.LAUNCHPAD_ISOLATED_GATEWAY_TEST !== '1'}, async () => {
    let closed = 0;
    const service = {async checkRequestRate() {}, async close() { closed++; }};
    const app = createLicensingHttpServer({issuer, service, gatewayBind: local, gatewayPeer: local === '10.0.0.2' ? '10.0.0.3' : '10.0.0.2'});
    try {
      const {port} = await app.listen();
      const response = await fetch('http://' + local + ':' + port + '/healthz', {headers:{'X-Forwarded-For':'192.0.2.2'}});
      assert.equal(response.status, 403);
      assert.equal((await fetch('http://127.0.0.1:' + port + '/healthz')).status, 200);
    } finally { await app.close(); await app.close(); }
    assert.equal(closed, 1);
  });
