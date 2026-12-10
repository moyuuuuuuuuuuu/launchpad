import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { createHash, createPublicKey, randomBytes, sign, timingSafeEqual } from 'node:crypto';
import { openAgentConfig } from './config-store.mjs';
import { lockDataDirectory } from './data-directory-lock.mjs';
import { loadTransportPolicy } from './transport-policy.mjs';
import { createTlsIdentity } from './tls-identity.mjs';
import { createTlsMaintenance } from './tls-maintenance.mjs';
import { createDiscovery } from './discovery.mjs';
import { createWakeSender } from './wake-on-lan.mjs';

export const LOGIN_REQUIRED = '电脑已开机，桌面控制尚未就绪；请登录 Windows，并确认桌面控制端已启动';
const equal = (a, b) => typeof a === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

// Deliberately does not initialize transfers, schedulers, commands or a desktop
// platform in Session 0. Those stores remain untouched until the user logs in.
export async function createPresenceAgent({ dataDir, version, transport: requested, discovery = true, discoveryFactory = createDiscovery, wakeOnLan } = {}) {
  const lock = await lockDataDirectory(dataDir);
  let server, maintenance, advertisement, stopped;
  try {
    // A service never creates a replacement computer identity.
    await readFile(path.join(dataDir, 'config.json'));
    const { config } = await openAgentConfig({ dataDir });
    const policy = await loadTransportPolicy({ dataDir, version, requested });
    let identity = policy.scheme === 'https' ? await createTlsIdentity({ dataDir, hostId: config.id, identityKey: config.identityKey }) : null;
    const publicKey = createPublicKey(config.identityKey).export({ format: 'jwk' });
    const wake = createWakeSender(wakeOnLan);
    const info = () => ({ id: config.id, name: config.displayName || os.hostname(), os: 'windows', version,
      publicKey, capabilities: ['preLoginPresence', 'wakeOnLan'], actions: [],
      desktopSession: { available: false, reason: 'login-required', message: LOGIN_REQUIRED },
      transport: { ...policy, ...(identity?.public || {}), ...(maintenance?.status() || {}) } });
    function advertise() {
      advertisement?.close(); advertisement = null;
      const bound = server.address();
      if (discovery && bound && !/^(127\.|::1$|::ffff:127\.)/.test(bound.address)) advertisement = discoveryFactory(info(), bound.port, () => {});
    }
    function json(res, status, value) {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(JSON.stringify(value));
    }
    const handle = async (req, res) => {
      try {
        if (stopped) return json(res, 503, { error: '正在切换到桌面控制，请稍后重试' });
        maintenance?.observe();
        if (maintenance && !maintenance.status().certificateValid) return json(res, 503, { error: '电脑安全证书不可用，请检查系统时间' });
        const host = req.headers.host || '', hostname = host.replace(/:\d+$/, '');
        if (!(hostname === 'localhost' || /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || hostname === '[::1]')) return json(res, 403, { error: '请使用电脑局域网 IP 地址' });
        const origin = req.headers.origin;
        if (origin && !['https://appassets.androidplatform.net', 'https://launchpad.local', 'http://' + host, 'https://' + host].includes(origin)) return json(res, 403, { error: '不允许此网页连接控制端' });
        if (origin) { res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Vary', 'Origin'); }
        if (req.method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Methods': 'GET,POST', 'Access-Control-Allow-Headers': 'Authorization,Content-Type' }); return res.end(); }
        const url = new URL(req.url, 'http://localhost');
        if (url.pathname === '/api/info' && req.method === 'GET') {
          const challenge = url.searchParams.get('challenge');
          if (challenge && !/^[a-f0-9]{64}$/.test(challenge)) return json(res, 400, { error: '身份校验请求无效' });
          return json(res, 200, { ...info(), ...(challenge ? { proof: sign('sha256', Buffer.from('launchpad:' + config.id + ':' + challenge), { key: config.identityKey, dsaEncoding: 'ieee-p1363' }).toString('base64') } : {}) });
        }
        if (url.pathname === '/api/pair') return json(res, 423, { error: LOGIN_REQUIRED });
        const token = (req.headers.authorization || '').replace(/^Bearer /, '');
        const digest = createHash('sha256').update(token).digest('hex');
        if (!token || !config.devices.some(device => equal(device.tokenHash, digest))) return json(res, 401, { error: '请先配对，或重新连接这台电脑' });
        if (url.pathname === '/api/status' && req.method === 'GET') return json(res, 200, { ...info(), audio: { available: false }, metrics: null });
        if (url.pathname === '/api/apps' && req.method === 'GET') return json(res, 200, { apps: config.apps.map(app => ({ id: app.id, name: app.name, path: app.target, kind: app.kind })) });
        if (url.pathname === '/api/discover' && req.method === 'GET') return json(res, 200, { computers: advertisement?.list() || [] });
        if (url.pathname === '/api/wake-on-lan/interfaces' && req.method === 'GET') return json(res, 200, { interfaces: await wake.interfaces() });
        if (url.pathname === '/api/wake-on-lan' && req.method === 'POST') {
          let size = 0; const chunks = [];
          for await (const chunk of req) { size += chunk.length; if (size > 2048) throw new Error('请求过大'); chunks.push(chunk); }
          return json(res, 200, await wake.send(JSON.parse(Buffer.concat(chunks).toString() || '{}')));
        }
        return json(res, 423, { error: LOGIN_REQUIRED, code: 'WINDOWS_LOGIN_REQUIRED' });
      } catch (error) { json(res, error.status || 400, { error: String(error.message).slice(0, 240) }); }
    };
    server = identity ? https.createServer(identity.options, handle) : http.createServer(handle);
    server.requestTimeout = 15000; server.headersTimeout = 10000;
    if (identity) {
      maintenance = createTlsMaintenance({ initial: identity, hostId: config.id,
        load: () => createTlsIdentity({ dataDir, hostId: config.id, identityKey: config.identityKey }),
        install: options => { server.setSecureContext(options); server.setTicketKeys(randomBytes(48)); },
        changed: next => { identity = next; if (!stopped) advertise(); } });
      server.on('listening', () => maintenance.start());
      server.on('connection', socket => { maintenance.observe(); if (!maintenance.status().certificateValid) socket.destroy(); });
    }
    server.on('listening', advertise);
    const close = () => stopped ||= (async () => {
      advertisement?.close(); await maintenance?.close();
      if (server.listening) { const done = new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())); server.closeAllConnections(); await done; }
      await lock.release();
    })();
    return { server, info, close, dataDir };
  } catch (error) { advertisement?.close(); await maintenance?.close(); await lock.release(); throw error; }
}
