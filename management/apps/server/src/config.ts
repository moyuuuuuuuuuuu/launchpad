import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  HOST: z.string().default('0.0.0.0'),
  DB_HOST: z.string().default('127.0.0.1'),
  DB_PORT: z.coerce.number().int().default(3306),
  DB_NAME: z.string().regex(/^[a-zA-Z0-9_]+$/).default('admin_starter'),
  DB_USER: z.string().min(1).default('admin_starter'),
  DB_PASSWORD: z.string().min(12),
  ADMIN_USERNAME: z.string().regex(/^[a-zA-Z0-9_.-]{3,32}$/).default('admin'),
  ADMIN_PASSWORD: z.string().optional(),
  SESSION_HOURS: z.coerce.number().int().min(1).max(72).default(8),
  COOKIE_SECURE: z.enum(['true', 'false']).default('false').transform(v => v === 'true'),
  TRUST_PROXY: z.string().default(''),
  CONFIG_ENCRYPTION_KEY: z.string().regex(/^(?:[a-fA-F0-9]{64})?$/).default(''),
  EXCEPTION_APP_ID: z.string().regex(/^[a-z][a-z0-9_-]{2,63}$/).default('admin-foundation'),
  EXCEPTION_ENVIRONMENT: z.preprocess(value => value === '' ? undefined : value, z.enum(['production', 'staging', 'development', 'test']).optional()),
  EXCEPTION_REPORT_URL: z.string().max(400).default('').refine(value => {
    if (!value) return true;
    try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash && url.pathname === '/api/exception-events/v1'; }
    catch { return false; }
  }),
  EXCEPTION_INGEST_TOKEN: z.string().regex(/^(?:[a-f0-9]{64})?$/).default(''),
  APP_RELEASE: z.string().min(1).max(100).regex(/^[A-Za-z0-9][A-Za-z0-9._+/-]*$/).default('unknown'),
  LAUNCHPAD_BRIDGE_TOKEN_FILE: z.string().default(''),
  LAUNCHPAD_BRIDGE_URL: z.string().default('http://127.0.0.1:7195').refine(value => {
    try { const url = new URL(value); return url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname) && url.pathname === '/' && !url.username && !url.password && !url.search && !url.hash; } catch { return false; }
  }),
}).transform(config => ({ ...config, EXCEPTION_ENVIRONMENT: config.EXCEPTION_ENVIRONMENT ?? config.NODE_ENV }));

export type Config = z.infer<typeof envSchema>;
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = envSchema.safeParse(env);
  if (!result.success) throw new Error(`环境配置无效：${result.error.issues.map(i => i.path.join('.')).join('、')}`);
  return result.data;
}
