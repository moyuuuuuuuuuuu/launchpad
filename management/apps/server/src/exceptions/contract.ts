import { createHash } from 'node:crypto';
import { z } from 'zod';
import { fail } from '../errors.js';

export const categories = ['business', 'logic', 'third_party', 'system', 'unknown'] as const;
export const sources = ['browser', 'server', 'worker', 'host'] as const;
export const environments = ['production', 'staging', 'development', 'test'] as const;
export const severities = ['warning', 'error', 'fatal'] as const;
export const rank = (value: string) => severities.indexOf(value as typeof severities[number]);
export const appId = z.string().regex(/^[a-z][a-z0-9_-]{2,63}$/);
const correlation = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/);
const eventFields = {
  schema_version: z.literal('1.0'), event_id: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i),
  occurred_at: z.iso.datetime().max(32), app_id: appId, environment: z.enum(environments),
  release: z.string().min(1).max(100).regex(/^[A-Za-z0-9][A-Za-z0-9._+/-]*$/), source: z.enum(sources), category: z.enum(categories), severity: z.enum(severities),
  runtime: z.string().min(1).max(80).optional(), trace_id: correlation.optional(),
  error: z.strictObject({ code: z.string().regex(/^[A-Za-z][A-Za-z0-9_.:-]{0,99}$/), type: z.string().min(1).max(160), message: z.string().min(1).max(1000),
    frames: z.array(z.strictObject({ module: z.string().min(1).max(240).regex(/^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_@.+/-]+$/),
      function: z.string().min(1).max(160).optional(), line: z.number().int().min(1).max(2147483647).optional(), column: z.number().int().min(1).max(2147483647).optional() })).max(32).optional() }),
  request: z.strictObject({ request_id: correlation, method: z.enum(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'CONNECT', 'TRACE']).optional(),
    route: z.string().min(1).max(240).regex(/^\/[^?#\s]*$/).optional(), status_code: z.number().int().min(100).max(599).optional() }).optional(),
  context: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), z.union([z.string().max(200), z.number(), z.boolean(), z.null()])).refine(v => Object.keys(v).length <= 16).optional(),
};
export const eventSchema = z.strictObject(eventFields).refine(v => v.source !== 'browser' || v.severity !== 'fatal');
// 外部业务端无需声明项目或环境；旧字段仅在与本机部署配置一致时兼容接收。
export const reportSchema = z.strictObject({ ...eventFields, app_id: appId.optional(), environment: z.enum(environments).optional() }).refine(v => v.source !== 'browser' || v.severity !== 'fatal');
export type ExceptionEvent = z.infer<typeof eventSchema>;
const safeText = z.string().max(1000).refine(v => !/[\x00-\x1f\x7f]/.test(v));
export const settingsSchema = z.strictObject({
  enabled: z.boolean(), recipients: z.array(z.email().max(254)).max(3).refine(v => new Set(v.map(s => s.toLowerCase())).size === v.length),
  admin_url: z.string().max(250).refine(v => { if (!v) return true; try { const u = new URL(v); return u.protocol === 'https:' && !u.username && !u.password && !u.search && !u.hash && u.pathname === '/'; } catch { return false; } }),
  message_templates: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_.:-]{0,99}$/), safeText.min(1)).refine(v => Object.keys(v).length <= 50),
  context_values: z.partialRecord(z.enum(['operation', 'dependency', 'task_type']), z.array(z.string().regex(/^[a-z][a-z0-9_.-]{0,63}$/)).max(30)).optional().default({}),
}).refine(v => !v.enabled || (v.recipients.length > 0 && Boolean(v.admin_url)));
export type AlertSettings = z.infer<typeof settingsSchema>;
export const defaultSettings: AlertSettings = { enabled: false, recipients: [], admin_url: '', message_templates: {}, context_values: {} };
export const json = <T>(value: T | string): T => typeof value === 'string' ? JSON.parse(value) : value;
export function parseEvent(input: unknown): ExceptionEvent {
  const result = eventSchema.safeParse(input);
  if (!result.success) fail(400, 'exceptions.invalid', '异常事件字段或格式无效');
  return result.data;
}
export function parseReport(input: unknown) {
  const result = reportSchema.safeParse(input);
  if (!result.success) fail(400, 'exceptions.invalid', '异常事件字段或格式无效');
  return result.data;
}
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b, 'en')).map(([k, v]) => [k, sorted(v)]));
  return value;
}
export const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(sorted(value))).digest('hex');
export const summaries: Record<ExceptionEvent['category'], string> = { business: '业务结果不符合预期，请结合错误码和请求编号排查', logic: '程序执行异常，请结合调用位置和请求编号排查', third_party: '第三方服务调用异常，请检查依赖服务状态', system: '系统基础设施异常，请检查运行环境', unknown: '发生未分类异常，请结合请求编号排查' };
// 任意自然语言异常信息不能证明不含个人资料或凭据，默认不落库；仅采用管理员审核的固定摘要。
const identifier = (v: string, fallback: string) => /^[A-Za-z_][A-Za-z0-9_.:\\/-]{0,159}$/.test(v) && !/(?:password|secret|token|authorization|cookie|bearer|\d{7,}|[A-Za-z0-9]{40})/i.test(v) ? v : fallback;
const safeCorrelation = (value: string) => /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value) ? value : identifier(value, 'unknown');
export function sanitize(event: ExceptionEvent, settings: AlertSettings): ExceptionEvent {
  const code = identifier(event.error.code, 'unclassified');
  const safe: ExceptionEvent = { schema_version: '1.0', event_id: event.event_id.toLowerCase(), occurred_at: event.occurred_at, app_id: event.app_id, environment: event.environment,
    release: /(?:password|secret|token|authorization|cookie|bearer)/i.test(event.release) ? 'unknown' : event.release, source: event.source, category: event.category, severity: event.severity,
    error: { code, type: identifier(event.error.type, 'Exception'), message: settings.message_templates[code] ?? summaries[event.category] } };
  if (event.runtime) safe.runtime = identifier(event.runtime, 'unknown');
  if (event.request) safe.request = { request_id: safeCorrelation(event.request.request_id), ...(event.request.method ? { method: event.request.method } : {}), ...(event.request.status_code ? { status_code: event.request.status_code } : {}) };
  // 路由与追踪字段也可能由不可信客户端带入个人信息；只有严格的静态路由模板和关联码保留。
  if (event.request?.route && /^\/(?:[a-z_-]+|:[a-z_]+)(?:\/(?:[a-z_-]+|:[a-z_]+))*$/.test(event.request.route)) safe.request!.route = event.request.route;
  if (event.trace_id) safe.trace_id = safeCorrelation(event.trace_id);
  safe.error.frames = (event.error.frames ?? []).filter(f => identifier(f.module, '') && !f.module.includes('..')).map(f => ({ module: f.module,
    ...(f.function ? { function: identifier(f.function, 'anonymous') } : {}), ...(f.line ? { line: f.line } : {}), ...(f.column ? { column: f.column } : {}) }));
  const context: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(event.context ?? {})) {
    if (key === 'retry_count' && typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 1000) context[key] = value;
    else if (typeof value === 'string' && settings.context_values[key as keyof typeof settings.context_values]?.includes(value)) context[key] = value;
  }
  if (Object.keys(context).length) safe.context = context;
  return safe;
}
export function fingerprint(event: ExceptionEvent): string {
  const frame = event.error.frames?.[0];
  return digest([event.app_id, event.environment, event.source, event.category, event.error.code, event.error.type, frame?.module ?? '', frame?.function ?? '']);
}
