import { createAdminStatistics } from './admin-statistics.mjs';
const iso = value => new Date(value).toISOString();
export function createAdminManagement({ tx, get, all, run, fail, audit, accountView, api }) {
  function note(value) {
    if (typeof value !== 'string' || !value.trim() || value.length > 300 || /[\x00-\x1f]/.test(value)) fail('操作人和原因需要 1–300 个可见字符');
    return value.trim();
  }
  const record = async (id, action, input, at) => (await audit(id, action, JSON.stringify({ operator: note(input.operator), reason: note(input.reason), target: input.id, state: input.state }), at));
  return {
    ...createAdminStatistics({ tx, get, all, fail }),
    async adminOverview() { return (await tx(async at => ({
      accounts: (await get('SELECT COUNT(*) n FROM licensing_accounts')).n,
      activeAccounts: (await get("SELECT COUNT(*) n FROM licensing_accounts WHERE state='active'")).n,
      devices: (await get("SELECT COUNT(*) n FROM licensing_devices WHERE state='active'")).n,
      subscriptions: (await get(`SELECT COUNT(DISTINCT account_id) n FROM (
        SELECT account_id FROM licensing_manual_subscriptions WHERE state='active' AND starts_at<=? AND ends_at>?
        UNION SELECT account_id FROM licensing_periods WHERE status='paid' AND starts_at<=? AND ends_at>?
      ) AS subscription_accounts`, iso(at), iso(at), iso(at), iso(at))).n,
      serverTime: iso(at),
    }))); },
    async adminSearch(kind, input = {}) {
      const page = input.page ?? 1, pageSize = input.pageSize ?? 20, q = input.q ?? '', state = input.state ?? '';
      if (!Number.isInteger(page) || page < 1 || page > 1000000 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100 || typeof q !== 'string' || q.length > 254 || typeof state !== 'string') fail('查询条件或分页无效');
      const definitions = {
        accounts: { from: 'licensing_accounts a', search: ['a.email', 'a.id'], state: 'a.state', states: ['active', 'disabled'], columns: `a.id,a.email,a.state,a.created_at,
          (SELECT COUNT(*) FROM licensing_devices d WHERE d.account_id=a.id AND d.state='active') seats_used`, order: 'a.created_at DESC,a.id',
          view: r => ({ id: r.id, email: r.email, state: r.state, createdAt: iso(r.created_at), seatsUsed: r.seats_used }) },
        devices: { from: 'licensing_devices d JOIN licensing_accounts a ON a.id=d.account_id', search: ['a.email', 'd.id', 'd.name'], state: 'd.state', states: ['active', 'released'],
          columns: 'd.id,d.name,d.state,d.revision,d.created_at,d.last_seen,a.email', order: 'd.last_seen DESC,d.id',
          view: r => ({ id: r.id, name: r.name, state: r.state, revision: r.revision, email: r.email, createdAt: iso(r.created_at), lastSeenAt: iso(r.last_seen) }) },
        grants: { from: 'licensing_manual_subscriptions g JOIN licensing_accounts a ON a.id=g.account_id', search: ['a.email', 'g.id'], state: 'g.state', states: ['active', 'revoked'],
          columns: 'g.id,g.plan,g.state,g.starts_at,g.ends_at,g.operator,g.reason,g.counts_for_fallback,a.email', order: 'g.created_at DESC,g.id',
          view: r => ({ id: r.id, email: r.email, plan: r.plan, state: r.state, startsAt: r.starts_at, endsAt: r.ends_at, operator: r.operator, reason: r.reason, countsForFallback: r.counts_for_fallback === 1 }) },
        audit: { from: 'licensing_audit e LEFT JOIN licensing_accounts a ON a.id=e.account_id', search: ['a.email', 'e.action'], states: [],
          columns: 'e.id,e.action,e.target,e.at,a.email', order: 'e.at DESC,e.id',
          view: r => ({ id: r.id, email: r.email, action: r.action, target: r.target, at: iso(r.at) }) },
        orders: { from: 'licensing_purchase_orders o JOIN licensing_accounts a ON a.id=o.account_id LEFT JOIN licensing_periods p ON p.id=o.period_id', search: ['a.email', 'o.id', 'o.merchant_order_id', 'o.transaction_id'],
          state: "CASE WHEN p.status='refunded' THEN 'refunded' ELSE o.state END", states: ['pending', 'paid', 'closed', 'refunded'],
          columns: "o.id,o.provider,o.merchant_order_id,o.transaction_id,o.plan,o.amount_fen,o.currency,o.created_at,o.expires_at,a.email,CASE WHEN p.status='refunded' THEN 'refunded' ELSE o.state END AS state", order: 'o.created_at DESC,o.id',
          view: r => ({ id: r.id, email: r.email, provider: r.provider, merchantOrderId: r.merchant_order_id, transactionId: r.transaction_id, plan: r.plan, amountFen: r.amount_fen, currency: r.currency, state: r.state, createdAt: iso(r.created_at), expiresAt: iso(r.expires_at) }) },
        notifications: { from: 'licensing_payment_notifications n', search: ['n.id', 'n.provider', 'n.event_id', 'n.merchant_order_id', 'n.transaction_id', 'n.reason'], state: 'n.state', states: ['pending', 'applied', 'review'],
          columns: 'n.id,n.provider,n.type,n.state,n.merchant_order_id,n.received_at,n.updated_at,n.attempts,n.retry_at,n.reason,n.order_id', order: 'n.received_at DESC,n.id',
          view: r => ({ id: r.id, provider: r.provider, type: r.type, state: r.state, merchantOrderId: r.merchant_order_id, receivedAt: iso(r.received_at), updatedAt: iso(r.updated_at), attempts: r.attempts, retryAt: r.state === 'pending' ? iso(r.retry_at) : null, reason: r.reason, orderId: r.order_id }) },
      };
      if (!Object.hasOwn(definitions, kind)) fail('查询类型无效');
      const d = definitions[kind], conditions = [], args = [];
      if (q.trim()) { conditions.push('(' + d.search.map(column => `instr(lower(${column}),lower(?))>0`).join(' OR ') + ')'); args.push(...d.search.map(() => q.trim())); }
      if (state) { if (!d.states.includes(state)) fail('查询状态无效'); conditions.push(d.state + '=?'); args.push(state); }
      const where = conditions.length ? ' WHERE ' + conditions.join(' AND ') : '';
      return (await tx(async () => ({ total: (await get('SELECT COUNT(*) n FROM ' + d.from + where, ...args)).n, page, pageSize,
        items: (await all('SELECT ' + d.columns + ' FROM ' + d.from + where + ' ORDER BY ' + d.order + ' LIMIT ? OFFSET ?', ...args, pageSize, (page - 1) * pageSize)).map(d.view) })));
    },
    async adminAccountDetail(input) { return (await tx(async at => {
      const result = (await api().inspectManualSubscriptions(input));
      const account = (await get('SELECT * FROM licensing_accounts WHERE id=?', result.account.id));
      return { ...result, account: { ...(await accountView(account, at)), state: account.state } };
    })); },
    async adminOrderDetail(input) { return (await tx(async () => {
      if (typeof input.id !== 'string' || !/^order_[a-f0-9]{32}$/.test(input.id)) fail('订单编号无效');
      const order = (await get('SELECT o.provider,o.merchant_order_id,a.email FROM licensing_purchase_orders o JOIN licensing_accounts a ON a.id=o.account_id WHERE o.id=?', input.id));
      if (!order) fail('订单不存在', 404);
      return { ...(await api().getPurchaseOrder({ provider: order.provider, merchantOrderId: order.merchant_order_id })), email: order.email };
    })); },
    async adminSetAccountState(input) { return (await tx(async at => {
      note(input.operator); note(input.reason);
      if (typeof input.id !== 'string' || !/^acct_[a-f0-9]{32}$/.test(input.id)) fail('账户编号无效');
      const result = (await api().setAccountState(input.id, input.state));
      (await record(input.id, 'admin-account-state', input, at)); return result;
    })); },
    async adminReleaseDevice(input) { return (await tx(async at => {
      note(input.operator); note(input.reason);
      if (typeof input.id !== 'string' || !/^d_[a-f0-9]{64}$/.test(input.id)) fail('设备编号无效');
      const device = (await get('SELECT id,account_id,state FROM licensing_devices WHERE id=?', input.id));
      if (!device) fail('设备不存在', 404);
      if (device.state === 'active') {
        (await run("UPDATE licensing_devices SET state='released',revision=revision+1,reason='seat-release' WHERE id=?", device.id));
        (await record(device.account_id, 'admin-device-release', input, at));
      }
      return { ok: true };
    })); },
  };
}
