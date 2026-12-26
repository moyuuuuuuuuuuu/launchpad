import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { openLicensingDatabase } from '../database.mjs';
import { testDatabase } from './mysql-fixture.mjs';
import { createAdminStatistics } from '../admin-statistics.mjs';

async function fixture(run, sessionTimeZone = '+00:00') {
  const store = await openLicensingDatabase(testDatabase(randomUUID()), () => Date.parse('2027-02-03T04:00:00.000Z'));
  const query = sql => store.db.prepare(sql);
  const api = createAdminStatistics({ tx: operation => store.transaction(async at => {
    await query('SET time_zone=?').run(sessionTimeZone);
    try { return await operation(at); } finally { await query("SET time_zone='+00:00'").run(); }
  }),
    get: (sql, ...args) => query(sql).get(...args), all: (sql, ...args) => query(sql).all(...args),
    fail: (message, status = 400) => { throw Object.assign(new Error(message), { status }); } });
  try { await run(api, query); } finally { await store.close(); }
}

test('statistics deduplicate current coverage, keep refunded/revoked history and honor local date boundaries', () => fixture(async (api, sql) => {
  const users = [['u1', '2027-01-31T15:59:00Z'], ['u2', '2027-01-31T16:00:00Z'], ['u3', '2027-02-01T10:00:00Z'], ['u4', '2027-02-02T10:00:00Z'], ['u5', '2027-02-03T01:00:00Z']];
  for (const [id, created] of users) await sql('INSERT INTO licensing_accounts(id,email,password_hash,recovery_hash,state,created_at) VALUES(?,?,?,?,?,?)').run(id, id + '@example.test', 'fixture', 'fixture', id === 'u5' ? 'disabled' : 'active', Date.parse(created));
  await sql('UPDATE licensing_accounts SET trial_start=?,trial_end=? WHERE id=?').run(Date.parse('2027-02-02T00:00:00Z'), Date.parse('2027-02-09T00:00:00Z'), 'u3');
  for (const [id, user, state, created] of [['d1', 'u1', 'active', '2027-01-31T12:00:00Z'], ['d2', 'u2', 'active', '2027-02-01T17:00:00Z'], ['d3', 'u3', 'released', '2027-02-03T01:00:00Z']]) {
    await sql('INSERT INTO licensing_devices(id,account_id,public_key,name,state,revision,reason,created_at,last_seen) VALUES(?,?,?,?,?,?,?,?,?)').run(id, user, '{}', id, state, 1, 'fixture', Date.parse(created), Date.parse(created));
  }
  for (const [id, user, state, paid] of [['p1', 'u1', 'paid', '2027-01-31T16:00:00.000Z'], ['p2', 'u4', 'refunded', '2027-02-01T18:00:00.000Z']]) {
    await sql('INSERT INTO licensing_periods(id,account_id,provider,external_id,plan,status,starts_at,ends_at,paid_at,anchor_day,amount_fen,currency) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(id, user, 'fixture', id, 'monthly', state, '2027-02-01T00:00:00.000Z', '2027-03-01T00:00:00.000Z', paid, 1, 900, 'CNY');
  }
  for (const [id, user, state, start, created] of [
    ['g1', 'u1', 'active', '2027-02-01T00:00:00.000Z', '2027-02-01T01:00:00Z'],
    ['g2', 'u2', 'active', '2027-02-01T00:00:00.000Z', '2027-02-02T01:00:00Z'],
    ['g3', 'u3', 'revoked', '2027-02-01T00:00:00.000Z', '2027-01-31T16:00:00Z'],
    ['g4', 'u5', 'active', '2027-02-05T00:00:00.000Z', '2027-02-03T01:00:00Z'],
  ]) await sql('INSERT INTO licensing_manual_subscriptions(id,account_id,request_id,fingerprint,plan,state,starts_at,ends_at,anchor_day,counts_for_fallback,operator,reason,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id, user, id, 'fixture', 'monthly', state, start, '2027-03-05T00:00:00.000Z', 1, 0, 'fixture', 'isolated test', Date.parse(created));
  const result = await api.adminStatistics({ dateFrom: '2027-02-01', dateTo: '2027-02-03', tzOffset: -480 });
  assert.deepEqual(result.summary, { users: 5, activeUsers: 4, disabledUsers: 1, devices: 3, boundDevices: 2, releasedDevices: 1, subscribedUsers: 2, subscriptionCoverage: 40, activeSubscriptionRecords: 3, paidSubscriptionRecords: 1, manualSubscriptionRecords: 2, trialUsers: 1 });
  assert.deepEqual(result.distribution.map(item => item.value), [1, 1, 1, 2]);
  assert.deepEqual(result.daily.map(row => [row.date, row.newUsers, row.newDevices, row.newSubscriptions]), [['2027-02-01', 2, 0, 3], ['2027-02-02', 1, 1, 2], ['2027-02-03', 1, 1, 1]]);
  assert.deepEqual(result.daily.map(row => [row.totalUsers, row.totalDevices, row.totalSubscriptions]), [[3, 1, 3], [4, 2, 5], [5, 3, 6]]);
  assert.deepEqual(result.periodTotals, { newUsers: 4, newDevices: 2, newSubscriptions: 6 });
  assert.ok(!JSON.stringify(result).includes('@example.test'));
}));

test('UTC payment date buckets do not depend on the MySQL session time zone', () => fixture(async (api, sql) => {
  await sql('INSERT INTO licensing_accounts(id,email,password_hash,recovery_hash,state,created_at) VALUES(?,?,?,?,?,?)').run('u1','zone@example.test','fixture','fixture','active',Date.parse('2027-02-01T00:30:00Z'));
  await sql('INSERT INTO licensing_periods(id,account_id,provider,external_id,plan,status,starts_at,ends_at,paid_at,anchor_day,amount_fen,currency) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run('p1','u1','fixture','zone','monthly','paid','2027-02-01T00:00:00.000Z','2027-03-01T00:00:00.000Z','2027-02-01T00:30:00.000Z',1,900,'CNY');
  const result=await api.adminStatistics({dateFrom:'2027-02-01',dateTo:'2027-02-03',tzOffset:0});
  assert.deepEqual(result.daily.map(row=>row.newSubscriptions),[1,0,0]);
}, '+08:00'));

test('empty statistics are real zeros and invalid or excessive date ranges are rejected', () => fixture(async api => {
  const result = await api.adminStatistics({ dateFrom: '2027-02-01', dateTo: '2027-02-03', tzOffset: 0 });
  assert.equal(result.summary.users, 0); assert.equal(result.summary.subscriptionCoverage, 0);
  assert.equal(result.daily.length, 3); assert.ok(result.daily.every(row => row.newSubscriptions === 0));
  await assert.rejects(api.adminStatistics({ dateTo: 'invalid' }), { status: 400 });
  for (const input of [{ dateFrom: '2027-02-30' }, { dateFrom: '2027-02-04' }, { dateFrom: '2025-01-01' }, { dateTo: '2027-02-04' }, { tzOffset: 999 }, { tzOffset: 1.5 }]) {
    await assert.rejects(api.adminStatistics({ dateFrom: '2027-02-01', dateTo: '2027-02-03', tzOffset: 0, ...input }), { status: 400 });
  }
}));
