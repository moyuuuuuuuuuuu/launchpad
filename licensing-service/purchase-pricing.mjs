const DAY = 86400000, PAYMENT_WINDOW = 15 * 60000;
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
const timestamp = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
    || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) fail('价格策略时间无效');
  return Date.parse(value);
};

/** Internal quotation only. Configuring prices never enables checkout or proves payment. */
export function createPurchasePricing(settings) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)
    || Object.keys(settings).some(key => !['launchedAt', 'monthlyAmountFen'].includes(key))) fail('价格策略配置无效');
  const launch = timestamp(settings.launchedAt), offerEnd = launch + 30 * DAY;
  if (!Number.isFinite(offerEnd) || offerEnd > 8640000000000000 - PAYMENT_WINDOW) fail('价格策略时间无效');
  const monthly = settings.monthlyAmountFen;
  if (monthly !== undefined && (!Number.isSafeInteger(monthly) || monthly <= 0 || monthly > 100000000)) fail('月付价格必须为已经确认的人民币整数分');
  return Object.freeze({
    quote({ plan, hasPaidHistory, at }) {
      const current = timestamp(at);
      if (!['monthly', 'annual'].includes(plan) || typeof hasPaidHistory !== 'boolean') fail('报价条件无效');
      if (current < launch) fail('正式付费发布尚未开始', 503);
      if (plan === 'monthly' && monthly === undefined) fail('月付价格尚未确认，暂不能下单', 503);
      const discounted = plan === 'annual' && !hasPaidHistory && current < offerEnd;
      const expires = Math.min(current + PAYMENT_WINDOW, discounted ? offerEnd - 1 : Infinity);
      // At the last millisecond there is no remaining window for a payable quote.
      if (expires <= current) fail('首发优惠已到结算边界，请刷新报价', 409);
      return Object.freeze({ plan, priceId: plan === 'monthly' ? 'launchpad-monthly-v1' : discounted ? 'launchpad-annual-launch-v1' : 'launchpad-annual-standard-v1',
        amountFen: plan === 'monthly' ? monthly : discounted ? 4900 : 6900, currency: 'CNY', expiresAt: new Date(expires).toISOString() });
    },
  });
}
