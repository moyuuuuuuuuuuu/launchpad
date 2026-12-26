import { createPurchasePricing } from './purchase-pricing.mjs';

// Keep business configuration with its owning ledger, including normal backups.
export async function createBusinessSettings({ tx, get, run, fail, audit, pricing }) {
  const key = 'management-pricing-v1';
  // Preserve deployment edits until the first explicit management save, with revisions across restarts.
  const initial = { launchedAt: pricing?.launchedAt ?? null, monthlyAmountFen: pricing?.monthlyAmountFen ?? null };
  (await tx(async () => {
    const saved = (await get('SELECT value FROM licensing_meta WHERE meta_key=?', key)), old = saved ? JSON.parse(saved.value) : null;
    if (!old || old.managed === false && (old.launchedAt !== initial.launchedAt || old.monthlyAmountFen !== initial.monthlyAmountFen)) {
      (await run('INSERT INTO licensing_meta(meta_key,value) VALUES(?,?) ON DUPLICATE KEY UPDATE value=VALUES(value)', key, JSON.stringify({ version: old ? old.version + 1 : 1, ...initial, managed: false })));
    }
  }));
  const current = async () => JSON.parse((await get('SELECT value FROM licensing_meta WHERE meta_key=?', key)).value);
  const view = ({ managed: _managed, ...data }) => ({ ...data, annualAmountFen: 6900, launchAnnualAmountFen: 4900, launchOfferDays: 30,
    trialDays: 7, seatLimit: 3, maximumLeaseDays: 30, paymentsEnabled: false });
  return {
    async adminBusinessSettings() { return (await tx(async () => view((await current())))); },
    async adminUpdateBusinessSettings(input) { return (await tx(async at => {
      const fields = ['version', 'launchedAt', 'monthlyAmountFen', 'operator', 'reason'];
      if (!input || typeof input !== 'object' || Object.keys(input).length !== fields.length || fields.some(field => !Object.hasOwn(input, field))) fail('业务配置字段无效');
      const old = (await current());
      if (!Number.isSafeInteger(input.version) || input.version !== old.version) fail('配置已被其他操作更新，请重新加载', 409);
      for (const field of ['operator', 'reason']) if (typeof input[field] !== 'string' || !input[field].trim() || input[field].length > 300 || /[\x00-\x1f]/.test(input[field])) fail('请填写有效的操作人和修改原因');
      if (input.monthlyAmountFen !== null && (!Number.isSafeInteger(input.monthlyAmountFen) || input.monthlyAmountFen <= 0 || input.monthlyAmountFen > 100000000)) fail('月付金额必须为正整数分或未配置');
      if (input.launchedAt !== null) createPurchasePricing({ launchedAt: input.launchedAt, ...(input.monthlyAmountFen === null ? {} : { monthlyAmountFen: input.monthlyAmountFen }) });
      const next = { version: old.version + 1, launchedAt: input.launchedAt, monthlyAmountFen: input.monthlyAmountFen, managed: true };
      (await run('INSERT INTO licensing_meta(meta_key,value) VALUES(?,?) ON DUPLICATE KEY UPDATE value=VALUES(value)', key, JSON.stringify(next)));
      (await audit(null, 'admin-settings-update', JSON.stringify({ operator: input.operator.trim(), reason: input.reason.trim(), before: old, after: next }), at));
      return view(next);
    })); },
    async quote(input) {
      const saved = (await current());
      if (saved.launchedAt === null) fail('正式价格策略尚未配置，暂不能下单', 503);
      return (await createPurchasePricing({ launchedAt: saved.launchedAt, ...(saved.monthlyAmountFen === null ? {} : { monthlyAmountFen: saved.monthlyAmountFen }) }).quote(input));
    },
  };
}
