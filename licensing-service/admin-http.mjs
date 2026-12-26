import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { checkPassword, hashPassword, passwordInput, equal, randomToken, sha256 } from './auth-crypto.mjs';
import { serviceOrigin } from './http.mjs';

const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
export function validAdminPasswordHash(value) {
  return typeof value === 'string' && /^scrypt\$32768\$8\$1\$[a-f0-9]{32}\$[A-Za-z0-9_-]{86}$/.test(value);
}
async function body(request, allowed) {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers['content-type'] || '') || request.headers['content-encoding']) fail('请使用未压缩的 JSON 请求', 415);
  if (Number(request.headers['content-length']) > 16384) fail('请求过大', 413);
  const chunks = []; let size = 0;
  for await (const chunk of request) { size += chunk.length; if (size > 16384) fail('请求过大', 413); chunks.push(chunk); }
  let input; try { input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); } catch { fail('JSON 无效'); }
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !allowed.includes(key))) fail('请求字段无效');
  return input;
}

/** Separate listener: customer sessions and customer CORS origins never grant operator access. */
export function createAdminHttpServer({ service, origin, username, passwordHash, persistPassword, development = false, now = Date.now,
  uiDir = fileURLToPath(new URL('../admin/dist/', import.meta.url)) }) {
  const url = serviceOrigin(origin, development), secure = url.protocol === 'https:';
  if (typeof username !== 'string' || !/^[A-Za-z0-9_.@-]{1,64}$/.test(username) || !validAdminPasswordHash(passwordHash)) throw new Error('管理员用户名或密码摘要无效');
  const cookieName = secure ? '__Host-launchpad-admin' : 'launchpad-admin';
  const sessions = new Map(); let attempts = [], passwordAttempts = [], hashing = 0, closing = false, passwordChanging = false, passwordVersion = 0;
  const cookie = token => `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${token ? 28800 : 0}${secure ? '; Secure' : ''}`;
  const server = createServer({ maxHeaderSize: 8192 }, async (request, response) => {
    response.setHeader('Cache-Control', 'no-store'); response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    if (secure) response.setHeader('Strict-Transport-Security', 'max-age=31536000');
    const send = (status, data) => { if (!response.writableEnded && !response.destroyed) { response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); response.end(JSON.stringify(data)); } };
    try {
      if (closing) fail('管理服务正在关闭', 503);
      for (const name of ['host', 'origin', 'cookie', 'x-csrf-token']) {
        let count = 0; for (let i = 0; i < request.rawHeaders.length; i += 2) if (request.rawHeaders[i].toLowerCase() === name) count++;
        if (count > 1) fail('重复的请求身份字段');
      }
      const address = server.address(), local = address && typeof address === 'object' ? `${address.family === 'IPv6' ? '[' + address.address + ']' : address.address}:${address.port}` : '';
      if (![url.host, local].includes(request.headers.host)) fail('请求主机无效', 421);
      if (request.headers.origin !== undefined && request.headers.origin !== url.origin) fail('管理界面来源无效', 403);
      const route = request.url;
      if (typeof route !== 'string' || !/^\/[A-Za-z0-9/_.-]*$/.test(route)) fail('请求路径无效');
      if (request.method === 'POST' && request.headers.origin !== url.origin) fail('管理操作需要同源请求', 403);
      const at = now();
      for (const [key, value] of sessions) if (value.expiresAt <= at) sessions.delete(key);
      if (route === '/api/login' && request.method === 'POST') {
        attempts = attempts.filter(value => value > at - 60000);
        if (attempts.length >= 10 || hashing >= 2 || passwordChanging) fail('登录过于频繁，请稍后重试', 429);
        attempts.push(at);
        const version = passwordVersion;
        hashing++; let valid;
        let input;
        try { input = await body(request, ['username', 'password']); valid = await checkPassword(input.password, passwordHash); } finally { hashing--; }
        if (closing) fail('管理服务正在关闭', 503);
        if (!valid || !equal(input.username, username) || version !== passwordVersion || passwordChanging) fail('管理员账号或密码错误', 401);
        if (sessions.size >= 20) sessions.delete(sessions.keys().next().value);
        const token = randomToken(), session = { csrf: randomToken(), expiresAt: at + 8 * 3600000 };
        sessions.set(sha256(token), session); response.setHeader('Set-Cookie', cookie(token));
        send(200, { username, csrf: session.csrf, expiresAt: new Date(session.expiresAt).toISOString() }); return;
      }
      if (route.startsWith('/api/')) {
        const cookies = (request.headers.cookie || '').split(';').map(value => value.trim()).filter(value => value.startsWith(cookieName + '='));
        const token = cookies.length === 1 ? cookies[0].slice(cookieName.length + 1) : '';
        const key = sha256(token), session = sessions.get(key);
        if (!session) fail('请登录管理后台', 401);
        if (request.method === 'POST' && !equal(request.headers['x-csrf-token'], session.csrf)) fail('操作校验已失效，请刷新页面', 403);
        if (request.method === 'GET' && route === '/api/session') { send(200, { username, csrf: session.csrf }); return; }
        if (request.method === 'GET' && route === '/api/overview') { send(200, await service.adminOverview()); return; }
        if (request.method === 'POST' && route === '/api/password') {
          if (typeof persistPassword !== 'function') fail('当前环境暂不支持修改管理员密码', 503);
          if (passwordChanging) fail('正在修改密码，请稍后重试', 409);
          passwordAttempts = passwordAttempts.filter(value => value > at - 60000);
          if (passwordAttempts.length >= 5 || hashing >= 2) fail('修改密码过于频繁，请稍后重试', 429);
          passwordAttempts.push(at); passwordChanging = true; hashing++;
          try {
            const input = await body(request, ['currentPassword', 'newPassword', 'confirmPassword']);
            passwordInput(input.newPassword);
            if (!equal(input.newPassword, input.confirmPassword)) fail('两次输入的新密码不一致');
            if (!await checkPassword(input.currentPassword, passwordHash)) fail('当前密码不正确');
            if (equal(input.currentPassword, input.newPassword)) fail('新密码不能与当前密码相同');
            const nextHash = await hashPassword(input.newPassword);
            if (closing || sessions.get(key) !== session || session.expiresAt <= now()) fail('请重新登录管理后台', 401);
            await persistPassword(nextHash);
            passwordHash = nextHash; passwordVersion++; sessions.clear();
            response.setHeader('Set-Cookie', cookie(''));
            send(200, { ok: true, reauthenticate: true }); return;
          } finally { passwordChanging = false; hashing--; }
        }
        const routes = {
          '/api/logout': [[], () => { sessions.delete(key); response.setHeader('Set-Cookie', cookie('')); return { ok: true }; }],
          ...Object.fromEntries(['accounts', 'devices', 'grants', 'audit'].map(kind => [`/api/${kind}/search`, [['q', 'state', 'page', 'pageSize'], input => service.adminSearch(kind, input)]])),
          '/api/accounts/detail': [['email'], input => service.adminAccountDetail(input)],
          '/api/accounts/state': [['id', 'state', 'reason'], input => service.adminSetAccountState({ ...input, operator: username })],
          '/api/devices/release': [['id', 'reason'], input => service.adminReleaseDevice({ ...input, operator: username })],
          '/api/grants/create': [['email', 'requestId', 'plan', 'startsAt', 'countsForFallback', 'reason'], input => service.grantManualSubscription({ ...input, operator: username })],
          '/api/grants/revoke': [['email', 'grantId', 'reason'], input => service.revokeManualSubscription({ ...input, operator: username })],
        };
        if (request.method !== 'POST' || !Object.hasOwn(routes, route)) fail('管理接口不存在', 404);
        const [allowed, execute] = routes[route]; send(200, await execute(await body(request, allowed))); return;
      }
      if (request.method !== 'GET') fail('页面不存在', 404);
      const files = { '/': ['index.html', 'text/html; charset=utf-8'], '/assets/admin.js': ['assets/admin.js', 'text/javascript; charset=utf-8'], '/assets/admin.css': ['assets/admin.css', 'text/css; charset=utf-8'] };
      if (!Object.hasOwn(files, route)) fail('页面不存在', 404);
      const [file, type] = files[route]; let bytes;
      try { bytes = await readFile(path.join(uiDir, file)); } catch (error) { if (error.code === 'ENOENT') fail('请先运行 npm ci --prefix admin 和 npm run build --prefix admin', 503); throw error; }
      response.writeHead(200, { 'Content-Type': type }); response.end(bytes);
    } catch (error) {
      const status = error.status >= 400 && error.status <= 599 ? error.status : 500;
      if (status === 429) response.setHeader('Retry-After', '60');
      if (!request.complete) response.setHeader('Connection', 'close');
      send(status, { error: status >= 500 ? '管理服务暂不可用，请检查服务配置和页面构建' : error.message });
    }
  });
  server.requestTimeout = 15000; server.headersTimeout = 10000; server.keepAliveTimeout = 3000; server.maxRequestsPerSocket = 100;
  let closePromise;
  return { server, async listen({ host = '127.0.0.1', port = 0 } = {}) {
    if (!['127.0.0.1', '::1'].includes(host) || closing || server.listening) throw new Error('管理接口仅允许本机监听');
    await new Promise((resolve, reject) => { const failed = error => { server.off('listening', ready); reject(error); }; const ready = () => { server.off('error', failed); resolve(); }; server.once('error', failed); server.once('listening', ready); server.listen(port, host); });
    return server.address();
  }, close() {
    if (!closePromise) closePromise = (async () => { closing = true; sessions.clear(); if (server.listening) await new Promise(resolve => { const timer = setTimeout(() => server.closeAllConnections(), 16000); timer.unref(); server.close(() => { clearTimeout(timer); resolve(); }); server.closeIdleConnections(); }); })();
    return closePromise;
  } };
}
