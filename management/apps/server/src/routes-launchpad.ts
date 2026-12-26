import type { FastifyInstance } from 'fastify';
import type { Pool } from 'mysql2/promise';
import { z } from 'zod';
import { parse } from './validation.js';
import { write } from './access.js';
import type { BridgeCall } from './launchpad-client.js';

const note = z.string().trim().min(1).max(300).regex(/^[^\x00-\x1f]+$/);
const accountId = z.string().regex(/^acct_[a-f0-9]{32}$/);
const email = z.email().max(254);
const search = z.strictObject({ q: z.string().max(254).default(''), state: z.string().max(20).default(''), page: z.coerce.number().int().min(1).max(1000000).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(20) });
export async function launchpadRoutes(app: FastifyInstance, db: Pool, call: BridgeCall) {
  app.get('/api/launchpad/overview', { config: { permission: 'statistics.read' } }, () => call('overview'));
  app.get('/api/launchpad/statistics', { config: { permission: 'statistics.read' } }, request => call('statistics', parse(z.strictObject({ dateFrom: z.iso.date().optional(), dateTo: z.iso.date().optional(), tzOffset: z.coerce.number().int().min(-840).max(840).default(0) }), request.query)));
  for (const kind of ['accounts', 'devices', 'grants', 'audit', 'orders', 'notifications']) {
    app.get(`/api/launchpad/${kind}`, { config: { permission: `launchpad.${kind}.read` } }, request => call('search', { kind, ...parse(search, request.query) }));
  }
  app.get('/api/launchpad/accounts/detail', { config: { permission: 'launchpad.accounts.read' } }, request => call('accounts/detail', parse(z.strictObject({ email }), request.query)));
  for (const [kind, prefix] of [['orders', 'order'], ['notifications', 'notice']]) {
    app.get(`/api/launchpad/${kind}/:id`, { config: { permission: `launchpad.${kind}.read` } }, request => call(`${kind}/detail`, parse(z.strictObject({ id: z.string().regex(new RegExp(`^${prefix}_[a-f0-9]{32}$`)) }), request.params)));
  }
  app.get('/api/launchpad/notifications/summary', { config: { permission: 'launchpad.notifications.read' } }, () => call('notifications/summary'));
  app.get('/api/launchpad/settings', { config: { permission: 'launchpad.settings.read' } }, () => call('settings'));
  const writes = [
    ['accounts/state', 'launchpad.accounts.state', z.strictObject({ id: accountId, state: z.enum(['active', 'disabled']), reason: note })],
    ['devices/release', 'launchpad.devices.release', z.strictObject({ id: z.string().regex(/^d_[a-f0-9]{64}$/), reason: note })],
    ['grants/create', 'launchpad.grants.create', z.strictObject({ email, requestId: z.string().regex(/^[A-Za-z0-9_-]{16,100}$/), plan: z.enum(['monthly', 'annual']), startsAt: z.iso.datetime().optional(), countsForFallback: z.boolean(), reason: note })],
    ['grants/revoke', 'launchpad.grants.revoke', z.strictObject({ email, grantId: z.string().regex(/^grant_[a-f0-9]{32}$/), reason: note })],
    ['settings/update', 'launchpad.settings.write', z.strictObject({ version: z.number().int().positive(), launchedAt: z.iso.datetime().nullable(), monthlyAmountFen: z.number().int().positive().max(100000000).nullable(), reason: note })],
  ] as const;
  for (const [action, permission, schema] of writes) {
    app.post(`/api/launchpad/${action}`, { config: { permission, auditAction: action } }, async request => {
      const input = parse(schema as z.ZodType<Record<string, unknown>>, request.body);
      return write(db, request, permission, action, async (_connection, actor) => {
        request.audit!.target = String(input.id ?? input.email ?? '业务配置');
        return call(action, { ...input, operator: actor.username });
      });
    });
  }
}
