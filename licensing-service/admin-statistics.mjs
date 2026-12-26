const DAY = 86400000, iso = value => new Date(value).toISOString();
const count = value => Number(value ?? 0);

/** Aggregate business facts only; no identities, invented samples or reconstructed online status. */
export function createAdminStatistics({ tx, get, all, fail }) {
  return {
    async adminStatistics(input = {}) {
      if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['dateFrom', 'dateTo', 'tzOffset'].includes(key))) fail('统计查询字段无效');
      const tzOffset = input.tzOffset ?? 0;
      if (!Number.isInteger(tzOffset) || tzOffset < -840 || tzOffset > 840) fail('统计时区偏移无效');
      const offset = tzOffset * 60000;
      return tx(async at => {
        const today = iso(at - offset).slice(0, 10);
        const dateTo = input.dateTo ?? today;
        const date = value => {
          if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail('统计日期格式无效');
          const parsed = Date.parse(value + 'T00:00:00.000Z');
          if (!Number.isFinite(parsed) || iso(parsed).slice(0, 10) !== value) fail('统计日期无效');
          return parsed;
        };
        const last = date(dateTo), dateFrom = input.dateFrom ?? iso(last - 29 * DAY).slice(0, 10);
        const first = date(dateFrom), days = (last - first) / DAY + 1;
        if (days < 1 || days > 366 || dateTo > today) fail('请选择截至今天、最多366天的有效统计区间');
        const start = first + offset, end = last + offset + DAY, now = iso(at);
        const row = await get(`WITH paid_records AS (
          SELECT account_id FROM licensing_periods WHERE status='paid' AND starts_at<=? AND ends_at>?
        ), manual_records AS (
          SELECT account_id FROM licensing_manual_subscriptions WHERE state='active' AND starts_at<=? AND ends_at>?
        ), paid AS (SELECT DISTINCT account_id FROM paid_records), manual AS (SELECT DISTINCT account_id FROM manual_records)
        SELECT COUNT(*) users, COALESCE(SUM(a.state='active'),0) activeUsers,
          COALESCE(SUM(p.account_id IS NOT NULL),0) paidUsers,
          COALESCE(SUM(p.account_id IS NULL AND m.account_id IS NOT NULL),0) manualOnlyUsers,
          COALESCE(SUM(p.account_id IS NULL AND m.account_id IS NULL AND a.trial_start<=? AND a.trial_end>?),0) trialUsers,
          (SELECT COUNT(*) FROM licensing_devices) devices,
          (SELECT COUNT(*) FROM licensing_devices WHERE state='active') boundDevices,
          (SELECT COUNT(*) FROM licensing_devices WHERE state='released') releasedDevices,
          (SELECT COUNT(*) FROM paid_records) paidRecords,
          (SELECT COUNT(*) FROM manual_records) manualRecords
        FROM licensing_accounts a LEFT JOIN paid p ON p.account_id=a.id LEFT JOIN manual m ON m.account_id=a.id`, now, now, now, now, at, at);
        const users = count(row.users), paidUsers = count(row.paidUsers), manualUsers = count(row.manualOnlyUsers), trialUsers = count(row.trialUsers);
        const subscribedUsers = paidUsers + manualUsers;
        const summary = { users, activeUsers: count(row.activeUsers), disabledUsers: users - count(row.activeUsers),
          devices: count(row.devices), boundDevices: count(row.boundDevices), releasedDevices: count(row.releasedDevices),
          subscribedUsers, subscriptionCoverage: users ? Math.round(subscribedUsers / users * 10000) / 100 : 0,
          activeSubscriptionRecords: count(row.paidRecords) + count(row.manualRecords), paidSubscriptionRecords: count(row.paidRecords),
          manualSubscriptionRecords: count(row.manualRecords), trialUsers };
        const baseline = await get(`SELECT
          (SELECT COUNT(*) FROM licensing_accounts WHERE created_at<?) users,
          (SELECT COUNT(*) FROM licensing_devices WHERE created_at<?) devices,
          (SELECT COUNT(*) FROM licensing_periods WHERE paid_at<?)+(SELECT COUNT(*) FROM licensing_manual_subscriptions WHERE created_at<?) subscriptions`, start, start, iso(start), start);
        const userDays = await all(`SELECT FLOOR((created_at-?)/${DAY}) day, COUNT(*) n FROM licensing_accounts WHERE created_at>=? AND created_at<? GROUP BY day`, offset, start, end);
        const deviceDays = await all(`SELECT FLOOR((created_at-?)/${DAY}) day, COUNT(*) n FROM licensing_devices WHERE created_at>=? AND created_at<? GROUP BY day`, offset, start, end);
        const paidDays = await all(`SELECT FLOOR((TIMESTAMPDIFF(MICROSECOND,'1970-01-01 00:00:00',STR_TO_DATE(paid_at,'%Y-%m-%dT%H:%i:%s.%fZ'))/1000-?)/${DAY}) day, COUNT(*) n
          FROM licensing_periods WHERE paid_at>=? AND paid_at<? GROUP BY day`, offset, iso(start), iso(end));
        const manualDays = await all(`SELECT FLOOR((created_at-?)/${DAY}) day, COUNT(*) n FROM licensing_manual_subscriptions WHERE created_at>=? AND created_at<? GROUP BY day`, offset, start, end);
        const buckets = rows => new Map(rows.map(item => [Number(item.day), count(item.n)]));
        const u = buckets(userDays), d = buckets(deviceDays), p = buckets(paidDays), m = buckets(manualDays);
        let totalUsers = count(baseline.users), totalDevices = count(baseline.devices), totalSubscriptions = count(baseline.subscriptions);
        const daily = Array.from({ length: days }, (_, index) => {
          const day = first / DAY + index, newUsers = u.get(day) ?? 0, newDevices = d.get(day) ?? 0, newSubscriptions = (p.get(day) ?? 0) + (m.get(day) ?? 0);
          totalUsers += newUsers; totalDevices += newDevices; totalSubscriptions += newSubscriptions;
          return { date: iso(first + index * DAY).slice(0, 10), newUsers, newDevices, newSubscriptions, totalUsers, totalDevices, totalSubscriptions };
        });
        return { summary, daily, periodTotals: { newUsers: daily.reduce((n, item) => n + item.newUsers, 0), newDevices: daily.reduce((n, item) => n + item.newDevices, 0), newSubscriptions: daily.reduce((n, item) => n + item.newSubscriptions, 0) },
          distribution: [{ key: 'paid', label: '付费订阅', value: paidUsers }, { key: 'manual', label: '手动授权', value: manualUsers }, { key: 'trial', label: '试用中', value: trialUsers }, { key: 'other', label: '其他账户', value: users - subscribedUsers - trialUsers }],
          range: { dateFrom, dateTo, tzOffset }, serverTime: now };
      });
    },
  };
}
