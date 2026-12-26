import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { Executor } from '../db.js';
import { rows, exec } from '../db.js';
import { fail } from '../errors.js';
import { z } from 'zod';

export const storageConfig = z.strictObject({ endpoint: z.string().regex(/^https:\/\/[a-z][a-z0-9-]*\.bcebos\.com$/), bucket: z.string().regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/).or(z.literal('')),
  prefix: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9/_-]{0,99}$/), max_upload_mb: z.number().int().min(1).max(20) });
export const mailConfig = z.strictObject({ project_name: z.string().trim().min(1).max(50).regex(/^[^\x00-\x1f\x7f]+$/) });
export type StorageConfig = z.infer<typeof storageConfig>;
export type MailConfig = z.infer<typeof mailConfig>;
export type Kind = 'storage' | 'mail';
export const gatewayUrl = 'https://mail.moyuu.ink/v1/send';
export const defaults = { storage: { endpoint: 'https://bj.bcebos.com', bucket: '', prefix: 'project', max_upload_mb: 10 }, mail: { project_name: '我的项目' } };
export const secretKeys: Record<Kind, string[]> = { storage: ['access_key_id', 'access_key_secret'], mail: ['project_token'] };
interface IntegrationRow { enabled: boolean; config_json: Record<string, unknown> | string; secrets_json: Record<string, string> | string }
const json = <T>(value: T | string): T => typeof value === 'string' ? JSON.parse(value) : value;
function encryptionKey(key: string): Buffer {
  if (!/^[a-f0-9]{64}$/i.test(key)) fail(503, 'integrations.key_missing', '请先在服务器配置独立的 CONFIG_ENCRYPTION_KEY');
  return Buffer.from(key, 'hex');
}
export function seal(value: string, key: string): string {
  const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', encryptionKey(key), iv);
  const content = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), content.toString('base64')].join('.');
}
export function unseal(value: string, key: string): string {
  try {
    const [version, iv, tag, content] = value.split('.'); if (version !== 'v1') throw new Error('version');
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey(key), Buffer.from(iv, 'base64')); decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(content, 'base64')), decipher.final()]).toString('utf8');
  } catch { fail(503, 'integrations.decrypt_failed', '第三方凭据无法解密，请核对配置密钥或重新填写凭据'); }
}
export async function readIntegration(db: Executor, kind: Kind) {
  const [row] = await rows<IntegrationRow>(db, 'SELECT enabled,config_json,secrets_json FROM admin_integrations WHERE kind=?', [kind]);
  if (!row) fail(503, 'integrations.not_initialized', '第三方配置尚未初始化');
  return { enabled: Boolean(row.enabled), config: { ...defaults[kind], ...json(row.config_json) }, encrypted: json<Record<string, string>>(row.secrets_json) };
}
export async function publicIntegration(db: Executor, kind: Kind) {
  const row = await readIntegration(db, kind);
  return { kind, enabled: row.enabled, config: row.config, secrets_configured: Object.fromEntries(secretKeys[kind].map(name => [name, Boolean(row.encrypted[name])])), ...(kind === 'mail' ? { gateway_url: gatewayUrl } : {}) };
}
export async function saveIntegration(db: Executor, key: string, kind: Kind, enabled: boolean, config: Record<string, unknown>, secrets: Record<string, string | undefined>, clear = false) {
  const current = await readIntegration(db, kind);
  const encrypted = clear ? {} as Record<string, string> : { ...current.encrypted };
  for (const name of secretKeys[kind]) {
    const value = secrets[name];
    // 未填写或空字符串保留已有凭据，避免用掩码覆盖密钥。
    if (value) encrypted[name] = seal(value, key);
  }
  if (enabled && (secretKeys[kind].some(name => !encrypted[name]) || (kind === 'storage' && !config.bucket))) fail(400, 'integrations.incomplete', '启用前请补全必填配置和访问凭据');
  if (enabled) for (const name of secretKeys[kind]) unseal(encrypted[name], key);
  await exec(db, 'UPDATE admin_integrations SET enabled=?,config_json=?,secrets_json=? WHERE kind=?', [enabled, JSON.stringify(config), JSON.stringify(encrypted), kind]);
}
export async function resolvedIntegration(db: Executor, key: string, kind: Kind) {
  const current = await readIntegration(db, kind);
  if (!current.enabled) fail(503, 'integrations.disabled', kind === 'storage' ? '对象存储尚未启用' : '邮件网关尚未启用');
  const secrets: Record<string, string> = {};
  for (const name of secretKeys[kind]) {
    if (!current.encrypted[name]) fail(503, 'integrations.incomplete', '第三方访问凭据不完整');
    secrets[name] = unseal(current.encrypted[name], key);
  }
  return { ...current, secrets };
}
