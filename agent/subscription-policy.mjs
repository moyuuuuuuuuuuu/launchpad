// Pure policy calculation for a trusted billing ledger. This does not verify a
// purchase, signature, device binding, or clock, and must not be used on raw
// client-supplied records to unlock Pro. All intervals are [start, end) in UTC.

const DAY = 86400000;
const MAX_RECORDS = 2400;

function timestamp(value, name) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) {
    throw new TypeError(`${name} must be an explicit UTC ISO timestamp`);
  }
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== value.replace(/Z$/, value.includes('.') ? 'Z' : '.000Z')) {
    throw new TypeError(`${name} is not a valid calendar timestamp`);
  }
  return date.getTime();
}

function iso(value) { return new Date(value).toISOString(); }

// Retain the original billing day across short months: Jan 31 -> Feb 28 -> Mar 31.
export function addCalendarMonths(value, months, anchorDay) {
  const time = timestamp(value, 'date');
  if (!Number.isInteger(months) || Math.abs(months) > 2400) throw new TypeError('Invalid month offset');
  const date = new Date(time);
  const day = anchorDay ?? date.getUTCDate();
  if (!Number.isInteger(day) || day < 1 || day > 31) throw new TypeError('Invalid billing day');
  const result = new Date(time);
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() + months);
  const end = new Date(result.getTime());
  end.setUTCMonth(end.getUTCMonth() + 1);
  end.setUTCDate(0);
  result.setUTCDate(Math.min(day, end.getUTCDate()));
  return result.toISOString();
}

function records(value, name) {
  if (!Array.isArray(value) || value.length > MAX_RECORDS) throw new TypeError(`Invalid ${name}`);
  return value;
}

function normalizePeriods(value) {
  const ids = new Set();
  return records(value, 'periods').map(period => {
    if (!period || typeof period.id !== 'string' || !/^[\w-]{1,100}$/.test(period.id) || ids.has(period.id)) {
      throw new TypeError('Invalid or duplicate period ID');
    }
    ids.add(period.id);
    if (!['monthly', 'annual'].includes(period.plan) || !['paid', 'pending', 'refunded'].includes(period.status)) {
      throw new TypeError('Invalid billing plan or payment status');
    }
    const start = timestamp(period.startsAt, 'startsAt');
    const end = timestamp(period.endsAt, 'endsAt');
    const paid = period.status === 'paid' ? timestamp(period.paidAt, 'paidAt') : null;
    const anchorDay = period.anchorDay ?? new Date(start).getUTCDate();
    const startDate = new Date(start);
    const monthEnd = new Date(start);
    monthEnd.setUTCMonth(monthEnd.getUTCMonth() + 1, 0);
    if (!Number.isInteger(anchorDay) || anchorDay < 1 || anchorDay > 31 ||
        startDate.getUTCDate() !== Math.min(anchorDay, monthEnd.getUTCDate()) ||
        iso(end) !== addCalendarMonths(iso(start), period.plan === 'annual' ? 12 : 1, anchorDay)) {
      throw new TypeError('A period must cover exactly one billing month or year using its billing anchor');
    }
    return { id: period.id, plan: period.plan, status: period.status, start, end, paid, anchorDay };
  });
}

function versionParts(version) {
  if (typeof version !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) {
    throw new TypeError('Stable versions must use major.minor.patch');
  }
  const parts = version.split('.').map(Number);
  if (parts.some(part => !Number.isSafeInteger(part))) throw new TypeError('Invalid version number');
  return parts;
}

function compareVersions(a, b) {
  for (let i = 0; i < 3; i++) if (a.parts[i] !== b.parts[i]) return a.parts[i] - b.parts[i];
  return 0;
}

function normalizeReleases(value) {
  const seen = new Set();
  const releases = records(value, 'releases').filter(release => {
    if (!release || !['stable', 'beta'].includes(release.channel)) throw new TypeError('Invalid release channel');
    return release.channel === 'stable';
  }).map(release => {
    const parts = versionParts(release.version);
    if (seen.has(release.version)) throw new TypeError('Duplicate release version');
    seen.add(release.version);
    return { version: release.version, parts, featureVersion: parts.slice(0, 2).join('.'), released: timestamp(release.releasedAt, 'releasedAt') };
  });
  const bases = new Map(releases.filter(release => release.parts[2] === 0).map(release => [release.featureVersion, release]));
  for (const release of releases) {
    const base = bases.get(release.featureVersion);
    if (!base || release.released < base.released) throw new TypeError('A patch requires an earlier or simultaneous stable feature release');
  }
  return releases.sort(compareVersions);
}

/**
 * Calculate one user's launchpad-pro entitlement from trusted, paid coverage.
 * Full prepaid annual coverage qualifies immediately; twelve contiguous paid
 * monthly periods qualify too. Neither a trial nor an unpaid renewal counts.
 * Future periods cannot advance a fallback before their start. Billing must
 * retain its original UTC anchor day and supply paidAt from its payment ledger.
 */
export function calculateSubscription({ periods = [], releases = [], trial = null, at } = {}) {
  const now = timestamp(at, 'at');
  const ledger = normalizePeriods(periods);
  const catalog = normalizeReleases(releases).filter(release => release.released <= now);
  const paid = ledger.filter(period => period.status === 'paid' && period.paid <= now)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  function merge(periods) {
    const segments = [];
    for (const period of periods) {
      const last = segments.at(-1);
      if (last && period.start <= last.end) {
        last.end = Math.max(last.end, period.end);
        last.periods.push(period);
      } else segments.push({ start: period.start, end: period.end, anchorDay: period.anchorDay, periods: [period] });
    }
    return segments;
  }
  const segments = merge(paid.filter(period => period.start <= now));
  const currentStarted = segments.find(segment => segment.start <= now && now < segment.end);
  let continuousPaidMonths = 0;
  if (currentStarted) {
    const start = new Date(currentStarted.start), end = new Date(currentStarted.end), lastDay = new Date(currentStarted.end);
    lastDay.setUTCMonth(lastDay.getUTCMonth() + 1, 0);
    const anniversary = new Date(currentStarted.start); anniversary.setUTCDate(1);
    anniversary.setUTCFullYear(end.getUTCFullYear(),end.getUTCMonth(),Math.min(currentStarted.anchorDay,lastDay.getUTCDate()));
    continuousPaidMonths = Math.max(0,(end.getUTCFullYear()-start.getUTCFullYear())*12+end.getUTCMonth()-start.getUTCMonth()-(anniversary.getTime()>currentStarted.end?1:0));
  }

  let fallbackDate = null;
  for (const segment of segments) {
    const anniversary = timestamp(addCalendarMonths(iso(segment.start), 12, segment.anchorDay), 'anniversary');
    if (segment.end < anniversary) continue;
    // Clamp for leap-day anniversaries; an earned fallback never precedes the
    // start of that uninterrupted coverage or points at an unreleased future.
    const cutoff = Math.min(now, Math.max(segment.start,
      timestamp(addCalendarMonths(iso(segment.end), -12, segment.anchorDay), 'fallback date')));
    fallbackDate = Math.max(fallbackDate ?? -Infinity, cutoff);
  }
  // Show the actual paid-through date including early renewals, but determine
  // fallback releases only from terms which have already started.
  const active = merge(paid).find(segment => segment.start <= now && now < segment.end);
  const activePeriod = active?.periods.filter(period => period.start <= now && now < period.end)
    .sort((a, b) => b.start - a.start || b.end - a.end)[0];
  let trialState = { active: false, endsAt: null };
  if (trial !== null) {
    const start = timestamp(trial.startsAt, 'trial.startsAt');
    const end = timestamp(trial.endsAt, 'trial.endsAt');
    if (end - start !== 7 * DAY) throw new TypeError('A trial must last exactly seven days');
    trialState = { active: start <= now && now < end, endsAt: iso(end) };
  }

  const fallbackBase = catalog.filter(release => release.parts[2] === 0 && fallbackDate !== null && release.released <= fallbackDate).at(-1);
  const fallbackReleases = fallbackBase ? catalog.filter(release =>
    release.parts[0] < fallbackBase.parts[0] ||
    release.parts[0] === fallbackBase.parts[0] && release.parts[1] <= fallbackBase.parts[1]) : [];
  const latestFallback = fallbackReleases.at(-1);
  return {
    access: active ? 'subscription' : trialState.active ? 'trial' : latestFallback ? 'fallback' : 'free',
    subscription: {
      active: !!active,
      plan: activePeriod?.plan ?? null,
      startsAt: activePeriod ? iso(activePeriod.start) : null,
      endsAt: active ? iso(active.end) : null,
      continuousSince: active ? iso(active.start) : null,
      continuousPaidMonths,
    },
    trial: trialState,
    fallback: {
      qualified: fallbackDate !== null,
      date: fallbackDate === null ? null : iso(fallbackDate),
      featureVersion: fallbackBase?.featureVersion ?? null,
      version: latestFallback?.version ?? null,
    },
    allowedVersions: (active || trialState.active ? catalog : fallbackReleases).map(release => release.version),
  };
}

export function canUseProVersion(entitlement, version) {
  versionParts(version);
  return entitlement.allowedVersions.includes(version);
}
