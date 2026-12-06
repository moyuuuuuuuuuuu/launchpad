import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addCalendarMonths, calculateSubscription, canUseProVersion } from '../subscription-policy.mjs';

const date = day => `${day}T00:00:00.000Z`;
const start = date('2027-01-10');
const releases = [
  { version: '1.0.0', channel: 'stable', releasedAt: date('2027-01-01') },
  { version: '1.1.0', channel: 'stable', releasedAt: date('2027-02-01') },
  { version: '1.6.0', channel: 'stable', releasedAt: date('2027-10-01') },
  { version: '1.0.1', channel: 'stable', releasedAt: date('2028-03-01') },
  { version: '2.0.0', channel: 'stable', releasedAt: date('2028-06-01') },
];
function period(id, plan, begins = start, extra = {}) {
  return { id, plan, status: 'paid', startsAt: begins,
    endsAt: addCalendarMonths(begins, plan === 'annual' ? 12 : 1), paidAt: begins, ...extra };
}
function monthly(count, begins = start) {
  const anchorDay = new Date(begins).getUTCDate();
  return Array.from({ length: count }, (_, index) => {
    const beginsAt = addCalendarMonths(begins, index, anchorDay);
    return period(`m-${index}`, 'monthly', beginsAt, { anchorDay,
      endsAt: addCalendarMonths(begins, index + 1, anchorDay) });
  });
}
const evaluate = (periods, at, extra = {}) => calculateSubscription({ periods, releases, at, ...extra });

test('account progress reports paid natural months from begun terms without counting an early renewal twice',()=>{
  assert.equal(evaluate(monthly(3),date('2027-03-10')).subscription.continuousPaidMonths,3);
  const prepaid=monthly(12).map(value=>({...value,paidAt:start}));
  assert.equal(evaluate(prepaid,start).subscription.continuousPaidMonths,1);
  assert.equal(evaluate(prepaid,date('2027-12-10')).subscription.continuousPaidMonths,12);
  assert.equal(evaluate(prepaid,date('2028-01-10')).subscription.continuousPaidMonths,0);
  const annual=[period('annual','annual'),period('renew','annual',date('2028-01-10'),{paidAt:date('2027-12-01')})];
  assert.equal(evaluate(annual,date('2027-12-10')).subscription.continuousPaidMonths,12);
  assert.equal(evaluate(annual,date('2028-01-10')).subscription.continuousPaidMonths,24);
  assert.equal(evaluate(monthly(2,date('2027-01-31')),date('2027-02-28')).subscription.continuousPaidMonths,2);
});

test('monthly expiry without twelve months returns to free, with no permanent Pro', () => {
  const periods = monthly(1);
  assert.equal(evaluate(periods, start).access, 'subscription');
  const expired = evaluate(periods, date('2027-02-10'));
  assert.equal(expired.access, 'free');
  assert.equal(expired.fallback.qualified, false);
  assert.deepEqual(expired.allowedVersions, []);
});

test('eleven monthly payments do not qualify; twelve paid months grant the starting version', () => {
  assert.equal(evaluate(monthly(11), date('2027-11-10')).fallback.qualified, false);
  const result = evaluate(monthly(12), date('2027-12-10'));
  assert.equal(result.fallback.featureVersion, '1.0');
  assert.equal(result.fallback.date, start);
  assert.equal(result.access, 'subscription');
  assert.equal(evaluate(monthly(12), date('2028-01-10')).access, 'fallback');
});

test('continued monthly coverage advances the fallback, including after expiry', () => {
  const result = evaluate(monthly(13), date('2028-02-10'));
  assert.equal(result.access, 'fallback');
  assert.equal(result.fallback.date, date('2027-02-10'));
  assert.equal(result.fallback.featureVersion, '1.1');
  assert.equal(canUseProVersion(result, '1.1.0'), true);
  assert.equal(canUseProVersion(result, '1.6.0'), false);
});

test('annual prepayment grants a fallback immediately and newer versions only during coverage', () => {
  const periods = [period('a', 'annual')];
  assert.equal(evaluate(periods, start).fallback.featureVersion, '1.0');
  assert.equal(canUseProVersion(evaluate(periods, date('2027-10-10')), '1.6.0'), true);
  const expired = evaluate(periods, date('2028-01-10'));
  assert.equal(canUseProVersion(expired, '1.6.0'), false);
  assert.equal(canUseProVersion(expired, '1.0.0'), true);
});

test('early annual renewal cannot advance to its starting version until the new term starts', () => {
  const periods = [period('a', 'annual'), period('b', 'annual', date('2028-01-10'), { paidAt: date('2027-12-01') })];
  assert.equal(evaluate(periods, date('2027-12-10')).fallback.featureVersion, '1.0');
  assert.equal(evaluate(periods, date('2027-12-10')).subscription.endsAt, date('2029-01-10'));
  assert.equal(evaluate(periods, date('2028-01-10')).fallback.featureVersion, '1.6');
});

test('monthly-to-annual change carries forward continuous paid coverage', () => {
  const periods = [...monthly(3), period('annual', 'annual', date('2027-04-10'))];
  const result = evaluate(periods, date('2027-04-10'));
  assert.equal(result.subscription.continuousSince, start);
  assert.equal(result.fallback.date, date('2027-04-10'));
  assert.equal(result.fallback.featureVersion, '1.1');
});

test('annual-to-monthly change advances the already-earned fallback', () => {
  const periods = [period('annual', 'annual'), period('monthly', 'monthly', date('2028-01-10'))];
  const result = evaluate(periods, date('2028-01-10'));
  assert.equal(result.subscription.plan, 'monthly');
  assert.equal(result.fallback.date, date('2027-02-10'));
});

test('a coverage gap resets qualification, even if payments total twelve months', () => {
  const periods = [...monthly(11), period('after-gap', 'monthly', date('2028-01-10'))];
  assert.equal(evaluate(periods, date('2028-01-10')).fallback.qualified, false);
});

test('a gap and a short new subscription never remove an earned fallback', () => {
  const periods = [period('annual', 'annual'), period('new-month', 'monthly', date('2028-06-10'))];
  const active = evaluate(periods, date('2028-06-10'));
  assert.equal(active.subscription.continuousSince, date('2028-06-10'));
  assert.equal(active.fallback.featureVersion, '1.0');
  assert.equal(evaluate(periods, date('2028-07-10')).access, 'fallback');
});

test('restarting annual coverage grants the new starting version without gap payments', () => {
  const periods = [period('old', 'annual'), period('new', 'annual', date('2028-06-10'))];
  assert.equal(evaluate(periods, date('2028-06-10')).fallback.featureVersion, '2.0');
});

test('overlapping and duplicate-date payments do not add phantom months', () => {
  const periods = Array.from({ length: 12 }, (_, i) => period(`overlap-${i}`, 'monthly'));
  assert.equal(evaluate(periods, start).fallback.qualified, false);
  assert.throws(() => evaluate([period('same', 'monthly'), period('same', 'monthly')], start), /duplicate/);
});

test('pending, future-paid and refunded periods grant no coverage', () => {
  for (const extra of [{ status: 'pending' }, { status: 'refunded' }, { paidAt: date('2027-01-11') }]) {
    const result = evaluate([period('annual', 'annual', start, extra)], start);
    assert.equal(result.access, 'free');
    assert.equal(result.fallback.qualified, false);
  }
});

test('a refunded monthly invoice breaks uninterrupted coverage', () => {
  const periods = monthly(12);
  periods[5].status = 'refunded';
  assert.equal(evaluate(periods, date('2028-01-10')).fallback.qualified, false);
});

test('cancelling renewal preserves already-paid time', () => {
  const result = evaluate([period('annual', 'annual', start, { autoRenew: false })], date('2027-10-01'));
  assert.equal(result.access, 'subscription');
  assert.equal(result.subscription.endsAt, date('2028-01-10'));
});

test('trial access expires exactly at its boundary and never earns a fallback', () => {
  const trial = { startsAt: start, endsAt: date('2027-01-17') };
  assert.equal(evaluate([], date('2027-01-16'), { trial }).access, 'trial');
  const result = evaluate([], date('2027-01-17'), { trial });
  assert.equal(result.access, 'free');
  assert.equal(result.fallback.qualified, false);
  assert.throws(() => evaluate([], start, { trial: { ...trial, endsAt: date('2028-01-17') } }), /seven days/);
});

test('later fixes of the fallback branch are covered; later feature branches are not', () => {
  const result = evaluate([period('annual', 'annual')], date('2028-04-01'));
  assert.equal(result.fallback.version, '1.0.1');
  assert.equal(canUseProVersion(result, '1.0.1'), true);
  assert.equal(canUseProVersion(result, '1.1.0'), false);
});

test('semantic versions sort numerically, with beta and future releases excluded', () => {
  const catalog = [
    { version: '1.10.0', channel: 'stable', releasedAt: date('2026-12-02') },
    { version: '1.9.0', channel: 'stable', releasedAt: date('2026-12-01') },
    { version: '2.0.0-beta.1', channel: 'beta', releasedAt: date('2026-12-03') },
    { version: '2.0.0', channel: 'stable', releasedAt: date('2028-01-01') },
  ];
  const result = evaluate([period('annual', 'annual')], start, { releases: catalog });
  assert.equal(result.fallback.featureVersion, '1.10');
  assert.deepEqual(result.allowedVersions, ['1.9.0', '1.10.0']);
});

test('no published Pro release cannot accidentally unlock a beta', () => {
  const result = evaluate([period('annual', 'annual')], start, { releases: [] });
  assert.equal(result.fallback.qualified, true);
  assert.equal(result.fallback.version, null);
  assert.deepEqual(result.allowedVersions, []);
});

test('month-end and leap-day billing uses calendar months, not 365-day arithmetic', () => {
  assert.equal(addCalendarMonths(date('2027-01-31'), 1), date('2027-02-28'));
  assert.equal(addCalendarMonths(date('2027-02-28'), 1, 31), date('2027-03-31'));
  const periods = monthly(12, date('2027-01-31'));
  assert.equal(evaluate(periods, date('2027-12-31')).fallback.date, date('2027-01-31'));
  const leap = period('leap', 'annual', date('2024-02-29'), { anchorDay: 29 });
  const result = evaluate([leap], date('2024-02-29'), { releases: [] });
  assert.equal(result.fallback.date, date('2024-02-29'));
  assert.equal(result.subscription.endsAt, date('2025-02-28'));
});

test('invalid inputs fail explicitly and inputs remain unchanged', () => {
  const input = { periods: monthly(12), releases, at: date('2028-01-10') };
  const original = JSON.stringify(input);
  calculateSubscription(input);
  assert.equal(JSON.stringify(input), original);
  for (const at of ['2027-02-30T00:00:00Z', '2027-01-10', null]) {
    assert.throws(() => evaluate([], at), /timestamp/);
  }
  assert.throws(() => evaluate([period('a', 'monthly', start, { endsAt: date('2028-01-10') })], start), /exactly/);
  assert.throws(() => evaluate([period('a', 'monthly', start, { plan: 'lifetime' })], start), /plan/);
  assert.throws(() => evaluate([], start, { releases: [{ version: '1.0.1', channel: 'stable', releasedAt: start }] }), /patch/);
});
