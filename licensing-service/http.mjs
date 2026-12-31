import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { randomBytes } from 'node:crypto';

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const error = (message, status = 400) => Object.assign(new Error(message), { status });
export function serviceOrigin(value, development = false) {
  try {
    const url = new URL(value);
    if (url.origin !== value || url.username || url.password || !(url.protocol === 'https:' || development && url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) throw 0;
    return url;
  } catch { throw new Error('服务身份必须是无路径的 HTTPS origin；开发模式仅允许本机 HTTP'); }
}
function fields(input, allowed) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !allowed.includes(key))) throw error('请求字段无效');
  return input;
}
async function body(request) {
  if (request.headers['content-encoding'] && request.headers['content-encoding'] !== 'identity') throw error('不接受压缩请求', 415);
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers['content-type'] || '')) throw error('请使用 JSON 请求', 415);
  if (Number(request.headers['content-length']) > 16384) throw error('请求内容过大', 413);
  let size = 0; const chunks = [];
  for await (const chunk of request) {
    size += chunk.length; if (size > 16384) throw error('请求内容过大', 413);
    chunks.push(chunk);
  }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw error('JSON 请求无效'); }
}
function singleHeaders(request) {
  for (const name of ['host', 'origin', 'authorization', 'x-forwarded-for']) {
    let count = 0; for (let i = 0; i < request.rawHeaders.length; i += 2) if (request.rawHeaders[i].toLowerCase() === name) count++;
    if (count > 1) throw error('重复的请求身份字段');
  }
}
function session(request) {
  const header = request.headers.authorization;
  if (typeof header !== 'string' || !/^Bearer [A-Za-z0-9_-]{43}$/.test(header)) throw error('请登录授权账户', 401);
  return header.slice(7);
}

// A second socket is opt-in. Neither a wildcard address nor an entire subnet is a trusted peer.
export function gatewaySettings(bind, peer) {
  if (bind === undefined && peer === undefined) return undefined;
  const privateV4 = ip => typeof ip === 'string' && isIP(ip) === 4 &&
    /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(ip);
  if (!privateV4(bind) || !privateV4(peer) || bind === peer) throw new Error('网关需要两个不同的私网 IPv4 地址');
  return Object.freeze({ bind, peer });
}

function listenOn(server, host, port) {
  return new Promise((resolve, reject) => {
    const failed = cause => { server.off('listening', ready); reject(cause); };
    const ready = () => { server.off('error', failed); resolve(); };
    server.once('error', failed);
    server.once('listening', ready);
    server.listen(port, host);
  });
}

async function drain(server) {
  if (!server.listening) return;
  await new Promise(resolve => {
    const timeout = setTimeout(() => server.closeAllConnections(), 16000);
    timeout.unref();
    server.close(() => { clearTimeout(timeout); resolve(); });
    server.closeIdleConnections();
  });
}

/** Customer-only routes. There is deliberately no billing, refund, arbitrary issue or admin route. */
export function createLicensingHttpServer({ service, issuer = service.metadata().issuer, allowedOrigins = [], trustProxy = false, development = false,releaseDistribution, onError = () => {}, gatewayBind, gatewayPeer }) {
  const origin = serviceOrigin(issuer, development);
  const gateway = gatewaySettings(gatewayBind, gatewayPeer);
  if (gateway && origin.protocol !== 'https:') throw new Error('独立网关要求 HTTPS 服务身份');
  if (!Array.isArray(allowedOrigins) || allowedOrigins.length > 20) throw new Error('允许的界面来源配置无效');
  const origins = new Set([origin.origin, ...allowedOrigins.map(value => serviceOrigin(value, development).origin)]);
  let closing = false, closePromise;
  const listener = external => createServer({ maxHeaderSize: 8192 }, async (request, response) => {
    const requestId = randomBytes(12).toString('hex');
    response.setHeader('X-Request-Id', requestId); response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff'); response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    response.setHeader('Vary', 'Origin');
    if (origin.protocol === 'https:') response.setHeader('Strict-Transport-Security', 'max-age=31536000');
    const send = (status, value) => { if (!response.destroyed && !response.writableEnded) { response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); response.end(JSON.stringify(value)); } };
    try {
      if (closing) throw error('服务正在关闭，请稍后重试', 503);
      if (external && request.socket.remoteAddress !== gateway.peer) throw error('代理来源无效', 403);
      singleHeaders(request);
      // Public Host is preserved by the TLS proxy. Direct development requests use the listener Host.
      const bound = server.address(), local = typeof bound === 'object' && bound ? (bound.family === 'IPv6' ? `[${bound.address}]:${bound.port}` : `${bound.address}:${bound.port}`) : '';
      if (request.headers.host !== origin.host && (external || request.headers.host !== local)) throw error('请求主机无效', 421);
      const suppliedOrigin = request.headers.origin;
      if (suppliedOrigin !== undefined) {
        if (!origins.has(suppliedOrigin)) throw error('此界面来源未获允许', 403);
        response.setHeader('Access-Control-Allow-Origin', suppliedOrigin);
      }
      let address = request.socket.remoteAddress;
      if (external || trustProxy) {
        if ((!external && !LOOPBACK.has(address)) || typeof request.headers['x-forwarded-for'] !== 'string' || !isIP(request.headers['x-forwarded-for'])) throw error('代理来源无效');
        address = request.headers['x-forwarded-for'];
      }
      const raw = request.url || '';
      if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('#') || raw.includes('?')) throw error('请求路径无效，请勿在地址中传入凭据');
      if (request.method === 'OPTIONS') {
        await service.checkRequestRate(address); response.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
        response.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type'); send(204, null); return;
      }
      await service.checkRequestRate(address, request.method === 'POST' && raw.startsWith('/v1/auth/'));
      const method = request.method, auth = () => session(request);
      let result;
      if (method === 'GET' && raw === '/healthz') result = { ok: true };
      else if (method === 'GET' && raw === '/v1/metadata') result = await (service.currentMetadata?service.currentMetadata():service.metadata());
      else if (method === 'GET' && raw === '/v1/releases') result = releaseDistribution?releaseDistribution.read():{configured:false,catalog:null};
      else if (method === 'GET' && raw === '/v1/account') result = await service.getAccount(auth());
      else if (method === 'GET' && raw === '/v1/account/export') result = await service.exportAccount(auth());
      else if (method === 'DELETE' && /^\/v1\/devices\/d_[a-f0-9]{64}$/.test(raw)) result = await service.releaseDevice(raw.slice('/v1/devices/'.length), auth());
      else if (method === 'POST') {
        // Dispatch explicit names before reading any body; internal service methods are unreachable.
        const routes = {
          '/v1/auth/code': [['email', 'purpose'], input => service.requestCode(input)],
          '/v1/auth/register': [['challengeId', 'code', 'password'], input => service.register(input)],
          '/v1/auth/login': [['email', 'password'], input => service.login(input)],
          '/v1/auth/recover': [['email', 'recoveryKey', 'challengeId', 'code', 'password'], input => service.recover(input)],
          '/v1/auth/logout': [[], () => service.logout(auth())],
          '/v1/devices/challenge': [['publicKey', 'action'], input => service.challenge(input, input.action === 'refresh' ? undefined : auth())],
          '/v1/devices/activate': [['challengeId', 'signature', 'name'], input => service.activate(input, auth())],
          '/v1/trial/start': [['challengeId', 'signature', 'name'], input => service.startTrial(input, auth())],
          '/v1/devices/refresh': [['challengeId', 'signature'], input => service.refresh(input)],
        };
        if (!Object.hasOwn(routes, raw)) throw error('接口不存在', 404);
        const [allowed, execute] = routes[raw]; result = await execute(fields(await body(request), allowed));
      } else throw error('接口不存在', 404);
      send(200, result);
    } catch (cause) {
      const status = Number.isInteger(cause.status) && cause.status >= 400 && cause.status <= 599 ? cause.status : 500;
      if (status === 429) response.setHeader('Retry-After', '60');
      // Never log the URL, body, email, password, session, proof or signing key.
      if (status >= 500) { try { onError({ requestId, status }); } catch {} }
      if (!request.complete) response.setHeader('Connection', 'close');
      send(status, { error: status >= 500 ? '服务暂不可用，请稍后重试' : cause.message, requestId });
    }
  });
  const server = listener(false), externalServer = gateway && listener(true);
  const sockets = externalServer ? [server, externalServer] : [server];
  for (const socket of sockets) {
    socket.requestTimeout = 15000; socket.headersTimeout = 10000; socket.keepAliveTimeout = 3000; socket.maxRequestsPerSocket = 100;
  }
  return { server,
    async listen({ host = '127.0.0.1', port = 0 } = {}) {
      if (!['127.0.0.1', '::1'].includes(host)) throw new Error('授权接口仅允许本机监听，请通过 HTTPS 反向代理公开');
      if (closing || server.listening) throw new Error('授权接口无法再次启动');
      await listenOn(server, host, port);
      if (externalServer) {
        try { await listenOn(externalServer, gateway.bind, server.address().port); }
        catch (cause) { await drain(server); throw cause; }
      }
      return server.address();
    },
    close() {
      if (!closePromise) closePromise = (async () => {
        closing = true;
        await Promise.all(sockets.map(drain));
        await service.close();
      })();
      return closePromise;
    },
  };
}
