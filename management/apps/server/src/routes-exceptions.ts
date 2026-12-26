import type { FastifyInstance } from 'fastify';
import type { Pool } from 'mysql2/promise';
import { z } from 'zod';
import { exec, rows } from './db.js';
import { write } from './access.js';
import { fail } from './errors.js';
import { like, listSchema, pagination, parse } from './validation.js';
import { readIntegration, unseal } from './integrations/configuration.js';
import { categories, json, settingsSchema } from './exceptions/contract.js';
import type { ExceptionService } from './exceptions/service.js';
import type { Config } from './config.js';

const idOf = (input: unknown) => parse(z.object({ id: z.uuid() }), input).id;
const querySchema = listSchema.extend({ status: z.enum(['all', 'warning', 'error', 'fatal']).default('all'),
  category: z.enum(['all', ...categories]).default('all') });
export async function exceptionRoutes(app: FastifyInstance, db: Pool, config: Config, service: ExceptionService) {
  app.post('/api/exception-events/v1', { bodyLimit: 65536, config: { exceptionIngress: true, rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (request, reply) => {
    if (config.NODE_ENV === 'production' && request.protocol !== 'https') fail(400, 'exceptions.https', '异常上报必须使用HTTPS');
    const token = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.authorization ?? '')?.[1] ?? '';
    try { const result = await service.receive(request.body, token, request.ip); return reply.status(result.status === 'accepted' ? 202 : 200).send(result); }
    catch (error) { if (error && typeof error === 'object' && 'status' in error && error.status === 429) reply.header('Retry-After', '60'); throw error; }
  });
  app.post('/api/exceptions/browser', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async request => {
    const body = parse(z.strictObject({ event_id: z.uuid(), occurred_at: z.iso.datetime(), kind: z.enum(['script', 'promise', 'resource', 'vue', 'router']), module: z.string().max(240).optional() }), request.body);
    const module = body.module && /^assets\/[\w.-]+\.(?:js|css)$/.test(body.module) ? body.module : undefined;
    return service.capture({ schema_version: '1.0', event_id: body.event_id, occurred_at: body.occurred_at, app_id: config.EXCEPTION_APP_ID, environment: config.EXCEPTION_ENVIRONMENT, release: config.APP_RELEASE,
      source: 'browser', category: body.kind === 'resource' ? 'system' : 'logic', severity: 'error', error: { code: `browser.${body.kind}`, type: 'BrowserError', message: 'Browser error', frames: module ? [{ module }] : [] } });
  });
  app.get('/api/exceptions/status', { config: { permission: 'exceptions.read' } }, async () => {
    const [metrics] = await rows(db, 'SELECT throttled_count,dropped_count,last_accepted_at FROM admin_exception_settings WHERE id=1');
    const statuses = await rows(db, 'SELECT status,COUNT(*) AS total FROM admin_exception_deliveries WHERE app_id=? AND environment=? GROUP BY status', [config.EXCEPTION_APP_ID, config.EXCEPTION_ENVIRONMENT]);
    const settings = await service.settings();
    const mail = await readIntegration(db, 'mail');
    return { ...metrics, statuses, enabled: settings.enabled, mail_ready: Boolean(mail.enabled && mail.encrypted.project_token && config.CONFIG_ENCRYPTION_KEY), own_app_id: config.EXCEPTION_APP_ID, own_environment: config.EXCEPTION_ENVIRONMENT };
  });
  app.get('/api/exceptions', { config: { permission: 'exceptions.read' } }, async request => {
    const q = parse(querySchema, request.query), values: unknown[] = [config.EXCEPTION_APP_ID, config.EXCEPTION_ENVIRONMENT, like(q.q), like(q.q)];
    let filter = 'WHERE app_id=? AND environment=? AND (error_code LIKE ? OR message LIKE ?)';
    for (const [column, value] of [['severity', q.status], ['category', q.category]]) if (value !== 'all') { filter += ` AND ${column}=?`; values.push(value); }
    const items = await rows(db, `SELECT id,app_id,environment,source,category,severity,error_code,error_type,message,total_count,pending_count,digest_count,first_seen_at,last_seen_at FROM admin_exception_groups ${filter} ORDER BY last_seen_at DESC${pagination(q)}`, values);
    const [count] = await rows<{ total: number }>(db, `SELECT COUNT(*) AS total FROM admin_exception_groups ${filter}`, values);
    return { items, total: count.total, page: q.page, pageSize: q.pageSize };
  });
  app.get('/api/exceptions/:id', { config: { permission: 'exceptions.read' } }, async request => {
    const id = idOf(request.params), [group] = await rows<Record<string, unknown>>(db, 'SELECT * FROM admin_exception_groups WHERE id=? AND app_id=? AND environment=?', [id, config.EXCEPTION_APP_ID, config.EXCEPTION_ENVIRONMENT]);
    if (!group) fail(404, 'exceptions.missing', '异常组不存在');
    const events = await rows<{ content_json: unknown }>(db, 'SELECT event_id,content_json,occurred_at,received_at FROM admin_exception_events WHERE group_id=? ORDER BY id DESC LIMIT 50', [id]);
    return { group: { ...group, sample_json: json(group.sample_json) }, events: events.map(e => ({ ...e, content_json: json(e.content_json) })) };
  });
  app.get('/api/exception-deliveries', { config: { permission: 'exceptions.read' } }, async request => {
    const q = parse(listSchema.extend({ status: z.enum(['all', 'pending', 'sending', 'accepted', 'uncertain', 'failed']).default('all') }), request.query);
    const values: unknown[] = [config.EXCEPTION_APP_ID, config.EXCEPTION_ENVIRONMENT, like(q.q)], filter = `WHERE app_id=? AND environment=? AND last_error LIKE ?${q.status === 'all' ? '' : ' AND status=?'}`;
    if (q.status !== 'all') values.push(q.status);
    const items = await rows(db, `SELECT id,notification_id,group_id,app_id,environment,kind,status,attempts,retry_at,last_error,gateway_message_id,created_at,accepted_at FROM admin_exception_deliveries ${filter} ORDER BY created_at DESC,id${pagination(q)}`, values);
    const [count] = await rows<{ total: number }>(db, `SELECT COUNT(*) AS total FROM admin_exception_deliveries ${filter}`, values);
    return { items, total: count.total, page: q.page, pageSize: q.pageSize };
  });
  app.post('/api/exception-deliveries/:id/retry', { config: { permission: 'exceptions.retry', auditAction: '重试异常通知' } }, async request => {
    const id = idOf(request.params);
    await write(db, request, 'exceptions.retry', '重试异常通知', async connection => {
      const settings = await service.settings(connection, true), mail = await readIntegration(connection, 'mail');
      if (!settings.enabled || !mail.enabled) fail(409, 'exceptions.disabled', '请先启用异常告警和邮件网关');
      const [delivery] = await rows<{ status: string; leased: number }>(connection, 'SELECT status,lease_until>UTC_TIMESTAMP() AS leased FROM admin_exception_deliveries WHERE id=? AND app_id=? AND environment=? FOR UPDATE', [id, config.EXCEPTION_APP_ID, config.EXCEPTION_ENVIRONMENT]);
      if (!delivery) fail(404, 'exceptions.delivery_missing', '通知记录不存在');
      if (delivery.status === 'accepted' || delivery.status === 'sending' && delivery.leased) fail(409, 'exceptions.delivery_busy', '通知已受理或正在发送，不能重试');
      await exec(connection, "UPDATE admin_exception_deliveries SET status='pending',retry_at=UTC_TIMESTAMP(),retry_until=DATE_ADD(UTC_TIMESTAMP(),INTERVAL 24 HOUR),lease_owner=NULL,lease_until=NULL,last_error='' WHERE id=?", [id]);
      request.audit!.target = `通知 ${id}，保留原消息及幂等标识`;
    });
    return { message: '已加入重试队列，沿用原收件人与消息' };
  });
  app.get('/api/exception-settings', { config: { permission: 'exceptions.configure' } }, async () => ({ ...await service.settings(), key_configured: Boolean(config.CONFIG_ENCRYPTION_KEY) }));
  app.put('/api/exception-settings', { config: { permission: 'exceptions.configure', auditAction: '配置异常告警' } }, async request => {
    const settings = parse(settingsSchema, request.body);
    await write(db, request, 'exceptions.configure', '配置异常告警', async connection => {
      const current = await service.settings(connection, true);
      if (settings.enabled) { const mail = await readIntegration(connection, 'mail'); if (!mail.enabled || !mail.encrypted.project_token) fail(409, 'exceptions.mail_missing', '请先配置并启用邮件网关'); unseal(mail.encrypted.project_token, config.CONFIG_ENCRYPTION_KEY); }
      if (settings.enabled !== current.enabled || !settings.enabled) {
        await exec(connection, 'UPDATE admin_exception_groups SET pending_count=0,digest_count=0,digest_since=NULL WHERE app_id=? AND environment=?', [config.EXCEPTION_APP_ID, config.EXCEPTION_ENVIRONMENT]);
        if (!settings.enabled) await exec(connection, "UPDATE admin_exception_deliveries SET status='failed',last_error='alerts.disabled' WHERE app_id=? AND environment=? AND status IN ('pending','uncertain','sending')", [config.EXCEPTION_APP_ID, config.EXCEPTION_ENVIRONMENT]);
      }
      await exec(connection, 'UPDATE admin_exception_settings SET config_json=? WHERE id=1', [JSON.stringify(settings)]);
      request.audit!.target = settings.enabled ? '启用异常告警，固定收件人及安全摘要配置' : '关闭异常告警，停止待发送任务';
    });
    return { message: '异常告警设置已保存' };
  });
}
