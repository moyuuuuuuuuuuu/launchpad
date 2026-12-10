import net from 'node:net';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const MAX = 8192, WINDOW = 30000;
const digest = (secret, direction, value) => createHmac('sha256', Buffer.from(secret, 'hex')).update('launchpad-service-v1:' + direction + ':' + value).digest('hex');
function verify(secret, direction, value, mac) {
  return typeof mac === 'string' && /^[a-f0-9]{64}$/.test(mac) && timingSafeEqual(Buffer.from(mac), Buffer.from(digest(secret, direction, value)));
}
function validateSecret(secret) { if (!/^[a-f0-9]{64}$/.test(secret)) throw new Error('后台服务本机凭据无效'); }
export async function serveServiceRpc({ endpoint, secret, dispatch, now = Date.now }) {
  validateSecret(secret);
  const seen = new Map(), sockets = new Set();
  const server = net.createServer(socket => {
    socket.setEncoding('utf8');
    if (sockets.size >= 32) { socket.destroy(); return; }
    sockets.add(socket); socket.on('close', () => sockets.delete(socket)); socket.on('error', () => {});
    socket.setTimeout(5000, () => socket.destroy()); let input = '', handled = false;
    socket.on('data', async chunk => {
      if (handled) return;
      input += chunk.toString('utf8'); if (input.length > MAX) { handled = true; socket.destroy(); return; }
      if (!input.includes('\n')) return; handled = true;
      try {
        const envelope = JSON.parse(input), { body, mac } = envelope;
        if (typeof body !== 'string' || !verify(secret, 'request', body, mac)) throw new Error('unauthorized');
        const value = JSON.parse(body), { id, at, request } = value;
        if (!/^[a-f0-9]{32}$/.test(id) || !Number.isSafeInteger(at) || Math.abs(now() - at) > WINDOW) throw new Error('expired');
        for (const [key, expires] of seen) if (expires < now()) seen.delete(key);
        if (seen.has(id) || seen.size >= 1024) throw new Error('replayed'); seen.set(id, now() + WINDOW * 2);
        let result;
        try { result = { id, ok: true, value: await dispatch(request) }; }
        catch (error) { result = { id, ok: false, error: String(error.message).slice(0, 240), code: error.code || 'SERVICE_ERROR' }; }
        const response = JSON.stringify(result);
        socket.end(JSON.stringify({ body: response, mac: digest(secret, 'response', response) }) + '\n');
      } catch { socket.destroy(); }
    });
  });
  // Session 0 and the desktop have different Windows identities. The pipe is
  // reachable across those identities; every command and response still needs
  // the per-owner HMAC key, which is never sent over the pipe.
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen({ path: endpoint, readableAll: process.platform === 'win32', writableAll: process.platform === 'win32' }, resolve); });
  return { close: async () => { for (const socket of sockets) socket.destroy(); await new Promise(resolve => server.close(resolve)); } };
}
export function callServiceRpc({ endpoint, secret, request, timeout = 8000, now = Date.now }) {
  validateSecret(secret);
  const id = randomBytes(16).toString('hex'), body = JSON.stringify({ id, at: now(), request });
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(endpoint); socket.setEncoding('utf8'); let input = '', done = false;
    const finish = (error, value) => { if (done) return; done = true; socket.destroy(); error ? reject(error) : resolve(value); };
    socket.setTimeout(timeout, () => finish(new Error('Windows 后台服务响应超时')));
    socket.on('connect', () => socket.write(JSON.stringify({ body, mac: digest(secret, 'request', body) }) + '\n'));
    socket.on('error', error => finish(error)); socket.on('end', () => { if (!done) finish(new Error('后台服务本机身份验证失败')); });
    socket.on('data', chunk => {
      input += chunk.toString('utf8'); if (input.length > MAX) return finish(new Error('后台服务响应无效'));
      if (!input.includes('\n')) return;
      try {
        const envelope = JSON.parse(input);
        if (typeof envelope.body !== 'string' || !verify(secret, 'response', envelope.body, envelope.mac)) throw new Error('后台服务本机身份验证失败');
        const result = JSON.parse(envelope.body); if (result.id !== id) throw new Error('后台服务响应编号不匹配');
        finish(result.ok ? null : Object.assign(new Error(result.error), { code: result.code }), result.value);
      } catch (error) { finish(error); }
    });
  });
}
