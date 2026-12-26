import { z } from 'zod';
import { fail } from './errors.js';
export const idSchema = z.coerce.number().int().positive().max(4294967295);
export const passwordSchema = z.string().min(12, '密码至少12位').max(128, '密码不能超过128位');
export const usernameSchema = z.string().regex(/^[a-zA-Z0-9_.@-]{1,64}$/, '账号需为1～64位字母、数字或_.@-');
export const idsSchema = z.array(z.number().int().positive().max(4294967295)).max(100).refine(ids => new Set(ids).size === ids.length, '不能重复选择');
export const codeSchema = z.string().regex(/^[a-z][a-z0-9_-]*(?:\.[a-z][a-z0-9_-]*)+$/).max(100);
export const listSchema = z.object({ page: z.coerce.number().int().min(1).max(100000).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(20), q: z.string().max(100).default(''), status: z.enum(['all', 'enabled', 'disabled', 'success', 'failure']).default('all'), dateFrom: z.iso.date().optional(), dateTo: z.iso.date().optional(), tzOffset: z.coerce.number().int().min(-840).max(840).default(0) });
export type ListQuery = z.infer<typeof listSchema>;
export function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) fail(400, 'validation.invalid', result.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('；'));
  return result.data;
}
export const pagination = (q: Pick<ListQuery, 'page' | 'pageSize'>) => ` LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`;
export const like = (q: string) => `%${q.replace(/[\\%_]/g, '\\$&')}%`;
