import type { FastifyInstance } from 'fastify';
import type { Pool } from 'mysql2/promise';
import { z } from 'zod';
import { rows, exec } from './db.js';
import { write } from './access.js';
import { parse } from './validation.js';
import { fail } from './errors.js';

const settingsSchema = z.strictObject({ site_name: z.string().trim().min(1).max(50), admin_title: z.string().trim().min(1).max(60), logo_data: z.string().max(360000) });
export async function settingsRoutes(app: FastifyInstance, db: Pool): Promise<void> {
  const getSettings = async () => {
    const [settings] = await rows(db, "SELECT site_name,admin_title,COALESCE(logo_data,'') AS logo_data FROM admin_settings WHERE id=1");
    return settings;
  };
  app.get('/api/public/settings', { config: { public: true } }, getSettings);
  app.get('/api/settings', { config: { permission: 'settings.read' } }, getSettings);
  app.get('/api/settings/session', { config: { permission: 'settings.read' } }, async () => {
    const [policy] = await rows<{session_hours:number}>(db, 'SELECT session_hours FROM admin_session_settings WHERE id=1');
    if (!policy) fail(503, 'settings.not_initialized', '登录有效期尚未初始化');
    return policy;
  });
  app.put('/api/settings/session', { config: { permission: 'settings.write', auditAction: '更新登录有效期' } }, async request => {
    const body = parse(z.strictObject({ session_hours: z.number().int().min(1).max(72) }), request.body);
    await write(db, request, 'settings.write', '更新登录有效期', async connection => {
      const [previous] = await rows<{session_hours:number}>(connection, 'SELECT session_hours FROM admin_session_settings WHERE id=1');
      if (!previous) fail(503, 'settings.not_initialized', '登录有效期尚未初始化');
      await exec(connection, 'UPDATE admin_session_settings SET session_hours=? WHERE id=1', [body.session_hours]);
      request.audit!.target = `登录有效期：${previous.session_hours} → ${body.session_hours} 小时，后续新登录生效`;
    });
    return { message: '登录有效期已保存，后续新登录生效' };
  });
  app.put('/api/settings', { config: { permission: 'settings.write', auditAction: '更新基础设置' } }, async request => {
    const body = parse(settingsSchema, request.body);
    if (body.logo_data) {
      const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(body.logo_data);
      if (!match) fail(400, 'settings.logo', 'Logo仅支持PNG、JPEG、WebP图片');
      const buffer = Buffer.from(match[2], 'base64');
      const png = buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
      const jpeg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
      const webp = buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP';
      if (buffer.length > 256 * 1024 || !(match[1] === 'png' ? png : match[1] === 'jpeg' ? jpeg : webp)) fail(400, 'settings.logo', 'Logo格式无效或超过256KB');
    }
    await write(db, request, 'settings.write', '更新基础设置', async connection => {
      await exec(connection, 'UPDATE admin_settings SET site_name=?,admin_title=?,logo_data=? WHERE id=1', [body.site_name, body.admin_title, body.logo_data || null]);
      request.audit!.target = '网站名称、后台标题及Logo';
    });
    return { message: '基础设置已保存' };
  });
}
