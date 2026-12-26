import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import http from 'node:http';

// Disposable networking fixture; never connects to a database or a live deployment.
test('the management edge preserves the existing domain, permits uploads and retains the customer API boundary', { skip: !process.env.LAUNCHPAD_EDGE_TEST_IMAGE }, async () => {
  const suffix = randomUUID().slice(0, 8), backend = 'launchpad-edge-test-backend-' + suffix, edge = 'launchpad-edge-test-proxy-' + suffix;
  const config = fileURLToPath(new URL('../../deploy/licensing/nginx-management-tunnel.conf', import.meta.url));
  const docker = args => { const out = spawnSync('docker', args, { encoding: 'utf8', timeout: 60000 }); assert.equal(out.status, 0, out.stderr); return out.stdout.trim(); };
  const request = (url, options = {}) => new Promise((resolve, reject) => {
    const outbound = http.request(url, { method: options.method ?? 'GET', headers: { ...options.headers, ...(options.body ? { 'Content-Length': options.body.length } : {}) } }, response => {
      const chunks = []; response.on('data', chunk => chunks.push(chunk)); response.on('error', reject);
      response.on('end', () => resolve(new Response(Buffer.concat(chunks), { status: response.statusCode, headers: response.headers })));
    }); outbound.on('error', reject); outbound.end(options.body);
  });
  const fixture = `const http=require('node:http'); for(const [port,service] of [[7193,'customer'],[8088,'management']])http.createServer(async(req,res)=>{let bytes=0;for await(const part of req)bytes+=part.length;res.setHeader('Content-Type','application/json');res.end(JSON.stringify({service,path:req.url,host:req.headers.host,protocol:req.headers['x-forwarded-proto'],address:req.headers['x-forwarded-for'],bytes}));}).listen(port,'127.0.0.1');`;
  try {
    docker(['run', '-d', '--pull=never', '--name', backend, '--read-only', '--cap-drop=ALL', '-p', '127.0.0.1::8080', '-p', '127.0.0.1::8081', process.env.LAUNCHPAD_NODE_TEST_IMAGE ?? 'node:24.15.0-bookworm-slim', 'node', '-e', fixture]);
    docker(['run', '-d', '--pull=never', '--name', edge, '--read-only', '--user', '101:101', '--entrypoint', 'nginx', '--cap-drop=ALL', '--tmpfs', '/tmp:rw,mode=1777,size=64m', '--network', 'container:' + backend, '--mount', 'type=bind,source=' + config + ',target=/etc/nginx/nginx.conf,readonly', process.env.LAUNCHPAD_EDGE_TEST_IMAGE, '-g', 'daemon off;']);
    const port = containerPort => Number(docker(['port', backend, containerPort + '/tcp']).split(':').at(-1));
    const manager = 'http://127.0.0.1:' + port(8081), customer = 'http://127.0.0.1:' + port(8080);
    const headers = { Host: 'launcher-manager.moyuu.ink', 'CF-Connecting-IP': '203.0.113.42', 'Content-Type': 'application/octet-stream' };
    let ready = false;
    for (let n = 0; n < 40; n++) {
      try { const result = await request(manager + '/readyz', { headers }); await result.body?.cancel(); if (result.status === 200) { ready = true; break; } } catch {}
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert(ready, 'edge did not become ready: ' + docker(['logs', edge]));
    const page = await request(manager + '/statistics', { headers });
    assert.deepEqual(await page.json(), { service: 'management', path: '/statistics', host: 'launcher-manager.moyuu.ink', protocol: 'https', address: '203.0.113.42', bytes: 0 });
    const upload = await request(manager + '/api/assets', { method: 'POST', headers, body: Buffer.alloc(21 * 1024 * 1024) });
    assert.equal(upload.status, 200); assert.equal((await upload.json()).bytes, 21 * 1024 * 1024);
    const apiHeaders = { ...headers, Host: 'launchpad-api.moyuu.ink' };
    const api = await request(customer + '/v1/metadata', { headers: apiHeaders }); assert.equal((await api.json()).service, 'customer');
    const oversized = await request(customer + '/v1/auth/register', { method: 'POST', headers: apiHeaders, body: Buffer.alloc(17000) }); assert.equal(oversized.status, 413); await oversized.body?.cancel();
  } finally {
    for (const name of [edge, backend]) spawnSync('docker', ['rm', '-f', name], { encoding: 'utf8', timeout: 30000 });
  }
});
