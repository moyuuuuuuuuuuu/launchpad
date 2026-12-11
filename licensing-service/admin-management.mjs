const iso = value => new Date(value).toISOString();
export function createAdminManagement({ tx, get, all, run, fail, audit, accountView, api }) {
  function note(value) {
    if (typeof value !== 'string' || !value.trim() || value.length > 300 || /[\x00-\x1f]/.test(value)) fail('操作人和原因需要 1–300 个可见字符');
    return value.trim();
  }
  const record = (id, action, input, at) => audit(id, action, JSON.stringify({ operator: note(input.operator), reason: note(input.reason), target: input.id, state: input.state }), at);
  return {
    adminOverview() { return tx(at => ({
      accounts: get('SELECT COUNT(*) n FROM accounts').n,
      activeAccounts: get("SELECT COUNT(*) n FROM accounts WHERE state='active'").n,
      devices: get("SELECT COUNT(*) n FROM devices WHERE state='active'").n,
      subscriptions: get(`SELECT COUNT(DISTINCT account_id) n FROM (
        SELECT account_id FROM manual_subscriptions WHERE state='active' AND starts_at<=? AND ends_at>?
        UNION SELECT account_id FROM periods WHERE status='paid' AND starts_at<=? AND ends_at>?
      )`, iso(at), iso(at), iso(at), iso(at)).n,
      serverTime: iso(at),
    })); },
    adminSearch(kind, input = {}) {
      const page = input.page ?? 1, pageSize = input.pageSize ?? 20, q = input.q ?? '', state = input.state ?? '';
      if (!Number.isInteger(page) || page < 1 || page > 1000000 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100 || typeof q !== 'string' || q.length > 254 || typeof state !== 'string') fail('查询条件或分页无效');
      const definitions = {
        accounts: { from: 'accounts a', search: ['a.email', 'a.id'], state: 'a.state', states: ['active', 'disabled'], columns: `a.id,a.email,a.state,a.created_at,
          (SELECT COUNT(*) FROM devices d WHERE d.account_id=a.id AND d.state='active') seats_used`, order: 'a.created_at DESC,a.id',
          view: r => ({ id: r.id, email: r.email, state: r.state, createdAt: iso(r.created_at), seatsUsed: r.seats_used }) },
        devices: { from: 'devices d JOIN accounts a ON a.id=d.account_id', search: ['a.email', 'd.id', 'd.name'], state: 'd.state', states: ['active', 'released'],
          columns: 'd.id,d.name,d.state,d.revision,d.created_at,d.last_seen,a.email', order: 'd.last_seen DESC,d.id',
          view: r => ({ id: r.id, name: r.name, state: r.state, revision: r.revision, email: r.email, createdAt: iso(r.created_at), lastSeenAt: iso(r.last_seen) }) },
        grants: { from: 'manual_subscriptions g JOIN accounts a ON a.id=g.account_id', search: ['a.email', 'g.id'], state: 'g.state', states: ['active', 'revoked'],
          columns: 'g.id,g.plan,g.state,g.starts_at,g.ends_at,g.operator,g.reason,g.counts_for_fallback,a.email', order: 'g.created_at DESC,g.id',
          view: r => ({ id: r.id, email: r.email, plan: r.plan, state: r.state, startsAt: r.starts_at, endsAt: r.ends_at, operator: r.operator, reason: r.reason, countsForFallback: r.counts_for_fallback === 1 }) },
        audit: { from: 'audit e LEFT JOIN accounts a ON a.id=e.account_id', search: ['a.email', 'e.action'], states: [],
          columns: 'e.id,e.action,e.target,e.at,a.email', order: 'e.at DESC,e.id',
          view: r => ({ id: r.id, email: r.email, action: r.action, target: r.target, at: iso(r.at) }) },
      };
      if (!Object.hasOwn(definitions, kind)) fail('查询类型无效');
      const d = definitions[kind], conditions = [], args = [];
      if (q.trim()) { conditions.push('(' + d.search.map(column => `instr(lower(${column}),lower(?))>0`).join(' OR ') + ')'); args.push(...d.search.map(() => q.trim())); }
      if (state) { if (!d.states.includes(state)) fail('查询状态无效'); conditions.push(d.state + '=?'); args.push(state); }
      const where = conditions.length ? ' WHERE ' + conditions.join(' AND ') : '';
      return tx(() => ({ total: get('SELECT COUNT(*) n FROM ' + d.from + where, ...args).n, page, pageSize,
        items: all('SELECT ' + d.columns + ' FROM ' + d.from + where + ' ORDER BY ' + d.order + ' LIMIT ? OFFSET ?', ...args, pageSize, (page - 1) * pageSize).map(d.view) }));
    },
    adminAccountDetail(input) { return tx(at => {
      const result = api().inspectManualSubscriptions(input);
      const account = get('SELECT * FROM accounts WHERE id=?', result.account.id);
      return { ...result, account: { ...accountView(account, at), state: account.state } };
    }); },
    adminSetAccountState(input) { return tx(at => {
      note(input.operator); note(input.reason);
      if (typeof input.id !== 'string' || !/^acct_[a-f0-9]{32}$/.test(input.id)) fail('账户编号无效');
      const result = api().setAccountState(input.id, input.state);
      record(input.id, 'admin-account-state', input, at); return result;
    }); },
    adminReleaseDevice(input) { return tx(at => {
      note(input.operator); note(input.reason);
      if (typeof input.id !== 'string' || !/^d_[a-f0-9]{64}$/.test(input.id)) fail('设备编号无效');
      const device = get('SELECT id,account_id,state FROM devices WHERE id=?', input.id);
      if (!device) fail('设备不存在', 404);
      if (device.state === 'active') {
        run("UPDATE devices SET state='released',revision=revision+1,reason='seat-release' WHERE id=?", device.id);
        record(device.account_id, 'admin-device-release', input, at);
      }
      return { ok: true };
    }); },
  };
}
