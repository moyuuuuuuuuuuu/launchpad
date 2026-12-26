import type { FastifyInstance } from 'fastify';
import type { Pool } from 'mysql2/promise';
import { z } from 'zod';
import type { Config } from './config.js';
import { write } from './access.js';
import { parse } from './validation.js';
import { publicIntegration, saveIntegration, storageConfig, mailConfig, type MailConfig } from './integrations/configuration.js';
import { AssetStorage } from './integrations/assets.js';
import { MailGateway } from './integrations/mailer.js';
import type { Transport } from './integrations/transport.js';
import { fail } from './errors.js';

export async function integrationRoutes(app: FastifyInstance, db: Pool, config: Config, transport?: Transport): Promise<void> {
  const assets = new AssetStorage(db, config.CONFIG_ENCRYPTION_KEY, transport);
  const mailer = new MailGateway(db, config.CONFIG_ENCRYPTION_KEY, transport);
  app.get('/api/integrations', { config: { permission: 'integrations.read' } }, async () => ({
    key_configured: Boolean(config.CONFIG_ENCRYPTION_KEY), storage: await publicIntegration(db, 'storage'), mail: await publicIntegration(db, 'mail'),
  }));
  app.put('/api/integrations/storage', { config: { permission: 'integrations.write', auditAction: '更新BOS配置' } }, async request => {
    const body = parse(z.strictObject({ enabled: z.boolean(), config: storageConfig, clear_credentials: z.boolean().default(false), secrets: z.strictObject({ access_key_id: z.string().max(128).optional(), access_key_secret: z.string().max(256).optional() }) }), request.body);
    for (const value of Object.values(body.secrets)) if (value && (!/^[A-Za-z0-9_/-]{8,256}$/.test(value))) fail(400, 'integrations.credential', 'BOS凭据格式无效');
    await write(db, request, 'integrations.write', '更新BOS配置', async connection => {
      await saveIntegration(connection, config.CONFIG_ENCRYPTION_KEY, 'storage', body.enabled, body.config, body.secrets, body.clear_credentials); request.audit!.target = '对象存储配置';
    });
    return { message: 'BOS配置已保存' };
  });
  app.put('/api/integrations/mail', { config: { permission: 'integrations.write', auditAction: '更新邮件网关配置' } }, async request => {
    const body = parse(z.strictObject({ enabled: z.boolean(), config: mailConfig, clear_credentials: z.boolean().default(false), secrets: z.strictObject({ project_token: z.string().regex(/^(?:[A-Za-z0-9_-]{32,128})?$/).optional() }) }), request.body);
    await write(db, request, 'integrations.write', '更新邮件网关配置', async connection => {
      await saveIntegration(connection, config.CONFIG_ENCRYPTION_KEY, 'mail', body.enabled, body.config, body.secrets, body.clear_credentials); request.audit!.target = '邮件网关配置';
    });
    return { message: '邮件网关配置已保存' };
  });
  app.post('/api/integrations/storage/test', { config: { permission: 'integrations.test', auditAction: '检查BOS连接', rateLimit: { max: 10, timeWindow: '1 minute' } } }, async request => {
    await write(db, request, 'integrations.test', '检查BOS连接', async () => {});
    const { bos } = await assets.connection(); await bos.check(); return { message: 'BOS连接检查通过' };
  });
  app.post('/api/integrations/mail/test', { config: { permission: 'integrations.test', auditAction: '发送网关测试邮件', rateLimit: { max: 3, timeWindow: '1 hour' } } }, async request => {
    const body = parse(z.strictObject({ to: z.email().max(254), idempotency_key: z.uuid() }), request.body);
    await write(db, request, 'integrations.test', '发送网关测试邮件', async () => {});
    const info = await publicIntegration(db, 'mail');
    return mailer.sendMessage({ to: body.to, subject: `【${(info.config as MailConfig).project_name}】邮件网关测试`, text: '这是一封用于验证项目邮件网关配置的测试邮件。如收到此邮件，说明网关发信链路已完成本次投递。', idempotency_key: `admin-test-${request.actor!.id}-${body.idempotency_key}` });
  });
  app.post('/api/uploads', { bodyLimit: 21 * 1024 * 1024, config: { permission: 'assets.upload', multipart: true, auditAction: '上传文件', rateLimit: { max: 20, timeWindow: '1 minute' } } }, async request => {
    const part = await request.file(); if (!part) fail(400, 'assets.file_required', '请选择一个文件');
    const bytes = await part.toBuffer();
    const actor = await write(db, request, 'assets.upload', '上传文件', async (_connection, current) => current);
    const asset = await assets.upload({ type: 'admin', id: String(actor.id) }, 'general', part.filename, bytes);
    request.audit!.target = `文件 ${asset.id}`;
    return { ...asset, url: `/api/uploads/${asset.id}/content` };
  });
  app.get('/api/uploads/:id/content', async (request, reply) => {
    const id = parse(z.object({ id: z.uuid() }), request.params).id;
    const { asset, bytes } = await assets.read(id, { type: 'admin', id: String(request.actor!.id) });
    reply.type(asset.content_type).header('Cache-Control', 'private, no-store');
    if (asset.content_type === 'application/pdf') reply.header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(asset.original_name)}`);
    return reply.send(bytes);
  });
}
