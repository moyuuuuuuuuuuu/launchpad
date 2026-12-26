import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import multipart from '@fastify/multipart';
import type { Pool } from 'mysql2/promise';
import type { FastifyRequest } from 'fastify';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import type { Config } from './config.js';
import { AppError } from './errors.js';
import { authenticate, authorize } from './access.js';
import { exec, rows } from './db.js';
import { authRoutes } from './routes-auth.js';
import { adminRoutes } from './routes-admins.js';
import { rbacRoutes } from './routes-rbac.js';
import { menuRoutes } from './routes-menus.js';
import { auditRoutes } from './routes-audit.js';
import { settingsRoutes } from './routes-settings.js';
import { integrationRoutes } from './routes-integrations.js';
import type { Transport } from './integrations/transport.js';
import { ExceptionService } from './exceptions/service.js';
import { ownEvent } from './exceptions/own-events.js';
import { exceptionRoutes } from './routes-exceptions.js';
import { managementClient, type BridgeCall } from './launchpad-client.js';
import { launchpadRoutes } from './routes-launchpad.js';

declare module 'fastify' {
  interface FastifyContextConfig { permission?: string; public?: boolean; auditAction?: string; multipart?: boolean; exceptionIngress?: boolean }
  interface FastifyInstance { exceptions: ExceptionService }
  interface FastifyRequest { exceptionRecorded: boolean }
}
const isApiRequest = (request: FastifyRequest) => request.routeOptions.url?.startsWith('/api/') || /^\/api(?:\/|\?|$)/.test(request.url);

export async function createApp(db: Pool, config: Config, options: { logger?: boolean; serveWeb?: boolean; integrationTransport?: Transport; exceptionWorker?: boolean; exceptionClock?: () => Date; bridgeCall?: BridgeCall } = {}) {
  const proxy = config.TRUST_PROXY.split(',').map(v => v.trim()).filter(Boolean);
  const app = Fastify({ logger: options.logger === false ? false : { redact: ['req.headers.cookie', 'req.headers.authorization', 'res.headers.set-cookie'] },
    bodyLimit: 400000, trustProxy: proxy.length ? proxy : false, requestIdHeader: false, genReqId: () => randomUUID() });
  const exceptions = new ExceptionService(db, config, options.integrationTransport, options.exceptionClock, () => app.log.error('异常告警后台任务未完成，请检查告警状态或本地运行环境'));
  app.decorate('exceptions', exceptions);
  app.addHook('onReady', async () => { if (options.exceptionWorker ?? config.NODE_ENV !== 'test') exceptions.start(); });
  app.addHook('onClose', async () => { await exceptions.stop(); });
  app.decorateRequest('actor', null);
  app.decorateRequest('audit', null);
  app.decorateRequest('exceptionRecorded', false);
  const captureFailure = (request: FastifyRequest, error: unknown, status: number) => {
    if (status >= 500 && !request.exceptionRecorded && !/^\/api\/exception/.test(request.routeOptions.url ?? request.url)) {
      request.exceptionRecorded = true;
      exceptions.enqueue(ownEvent(config, error, { id: request.id, method: request.method, route: request.routeOptions.url, status }));
    }
  };
  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: 20 * 1024 * 1024, files: 1, fields: 0, parts: 1 } });
  await app.register(rateLimit, { global: false, errorResponseBuilder: () => ({ statusCode: 429, code: 'auth.throttled', message: '请求过于频繁，请稍后重试' }) });
  app.addHook('onRequest', async (request, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff').header('Referrer-Policy', 'same-origin').header('X-Frame-Options', 'DENY')
      .header('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
    if (isApiRequest(request)) {
      reply.header('Cache-Control', 'no-store').header('X-Request-Id', request.id);
      if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
        if (request.routeOptions.config.exceptionIngress) {
          if (request.headers.origin || request.headers['sec-fetch-site']) throw new AppError(403, 'exceptions.origin', '浏览器须经所属应用服务端转发');
          if (request.headers['content-encoding'] && request.headers['content-encoding'] !== 'identity') throw new AppError(415, 'exceptions.encoding', '异常上报不接受压缩请求');
        } else if (request.headers['x-admin-request'] !== '1' || request.headers['sec-fetch-site'] === 'cross-site') throw new AppError(403, 'request.origin', '请求来源无效');
        const contentType = request.headers['content-type'] ?? '';
        if (!(request.routeOptions.config.multipart ? contentType.startsWith('multipart/form-data;') : /^application\/json(?:\s*;|$)/i.test(contentType))) throw new AppError(415, 'request.content_type', '请求内容类型无效');
      }
      if (request.routeOptions.config.auditAction) request.audit = { action: request.routeOptions.config.auditAction, target: '' };
    }
  });
  app.addHook('preHandler', async request => {
    if (!isApiRequest(request) || request.routeOptions.config.public || request.routeOptions.config.exceptionIngress) return;
    request.actor = await authenticate(db, request);
    authorize(request.actor, request.routeOptions.config.permission);
    await exec(db, 'UPDATE admin_sessions SET last_seen_at=UTC_TIMESTAMP() WHERE id=? AND last_seen_at<DATE_SUB(UTC_TIMESTAMP(),INTERVAL 1 MINUTE)', [request.actor.session_id]);
  });
  app.addHook('preSerialization', async (request, _reply, payload) => {
    if (!isApiRequest(request) || (payload && typeof payload === 'object' && 'code' in payload && ('message' in payload || 'data' in payload))) return payload;
    return { code: 'success', data: payload, requestId: request.id };
  });
  app.addHook('onResponse', async (request, reply) => {
    captureFailure(request, { name: 'HttpError', code: 'response.failure' }, reply.statusCode);
    if (!request.audit) return;
    try {
      await exec(db, 'INSERT INTO admin_operation_logs (user_id,username,action,target,method,path,status_code,ip,request_id,duration_ms) VALUES (?,?,?,?,?,?,?,?,?,?)',
        [request.actor?.id ?? null, request.actor?.username ?? '', request.audit.action, request.audit.target, request.method,
          request.routeOptions.url?.slice(0, 200) ?? '', reply.statusCode, request.ip, request.id, Math.max(0, Math.round(reply.elapsedTime))]);
    } catch { app.log.error({ requestId: request.id }, '操作日志保存失败'); }
  });
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError) { captureFailure(request, error, error.status); return reply.status(error.status).send({ code: error.code, message: error.message, requestId: request.id }); }
    const detail = error as { code?: string; statusCode?: number; name?: string };
    if (detail.statusCode === 429) return reply.status(429).send({ code: 'auth.throttled', message: '请求过于频繁，请稍后重试', requestId: request.id });
    if (detail.code === 'ER_DUP_ENTRY') return reply.status(409).send({ code: 'data.duplicate', message: '账号、名称、权限码或路径已存在', requestId: request.id });
    if (detail.code === 'ER_ROW_IS_REFERENCED_2') return reply.status(409).send({ code: 'data.in_use', message: '数据仍被引用，请先解除关联', requestId: request.id });
    const status = typeof detail.statusCode === 'number' && detail.statusCode >= 400 && detail.statusCode < 500 ? detail.statusCode : 500;
    captureFailure(request, error, status);
    if (status === 500) app.log.error({ requestId: request.id, errorType: detail.name }, '请求处理失败');
    return reply.status(status).send({ code: status === 500 ? 'server.error' : 'request.invalid', message: status === 500 ? '服务暂时不可用，请稍后重试' : '请求格式无效', requestId: request.id });
  });
  app.get('/healthz', { config: { public: true } }, async () => ({ status: 'ok' }));
  app.get('/readyz', { config: { public: true } }, async (_request, reply) => {
    try { await rows(db, 'SELECT 1'); return { status: 'ready' }; }
    catch { return reply.status(503).send({ status: 'unavailable' }); }
  });
  await authRoutes(app, db, config);
  await adminRoutes(app, db);
  await rbacRoutes(app, db);
  await menuRoutes(app, db);
  await auditRoutes(app, db);
  await settingsRoutes(app, db);
  await integrationRoutes(app, db, config, options.integrationTransport);
  await exceptionRoutes(app, db, config, exceptions);
  await launchpadRoutes(app, db, options.bridgeCall ?? await managementClient(config));
  const webRoot = fileURLToPath(new URL('../../web/dist/', import.meta.url));
  if (options.serveWeb !== false && existsSync(webRoot)) {
    await app.register(fastifyStatic, { root: webRoot, wildcard: false, cacheControl: false });
    app.get('/assets/*', async (request, reply) => {
      const path = (request.params as { '*': string })['*'];
      if (!/^[\w./-]+$/.test(path) || path.includes('..') || path.split('/').some(p => p.startsWith('.'))) return reply.status(404).send({ message: '文件不存在' });
      return reply.header('Cache-Control', 'public, max-age=31536000, immutable').sendFile(`assets/${path}`);
    });
  }
  app.setNotFoundHandler((request, reply) => {
    if (request.method === 'GET' && !request.url.startsWith('/api') && !request.url.split('?')[0].includes('.') && options.serveWeb !== false && existsSync(webRoot)) return reply.header('Cache-Control', 'no-cache').type('text/html').sendFile('index.html');
    return reply.status(404).send({ code: 'request.not_found', message: '页面或接口不存在' });
  });
  return app;
}
