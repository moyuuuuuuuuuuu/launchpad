import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import worker from '../../deploy/mail-worker/worker.mjs';

const token = 'isolated-launchpad-fixture-token-not-production';
const digest = value => createHash('sha256').update(value).digest('hex');
const input = { to: 'fixture@example.test', subject: '隔离测试', text: 'only an isolated fixture' };
const env = () => ({ PROJECTS_JSON: '{}', PROJECTS_JSON_ADDITIONAL: '{}', RESEND_API_KEY: 'fixture-primary', RESEND_MAIL_API_KEY: 'fixture-mail', LAUNCHPAD_TOKEN_SHA256: digest(token) });
const request = (key = token, data = input, id = 'fixture-message') => new Request('https://mail.example.test/v1/send', { method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', 'Idempotency-Key': id }, body: JSON.stringify(data) });

test('the dedicated Launchpad digest uses the fixed sender and existing mail provider without leaking project tokens', async t => {
  const calls = []; t.mock.method(globalThis, 'fetch', async (url, options) => { calls.push({ url, options }); return Response.json({ id: 'fixture-provider-id' }); });
  const response = await worker.fetch(request(token, { ...input, from: 'attacker@example.test' }), env());
  assert.equal(response.status, 202); assert.deepEqual(await response.json(), { id: 'fixture-provider-id' }); assert.equal(calls.length, 1);
  const sent = calls[0]; assert.equal(sent.url, 'https://api.resend.com/emails'); assert.equal(sent.options.headers.Authorization, 'Bearer fixture-mail');
  assert.equal(sent.options.headers['Idempotency-Key'], digest(token) + '/fixture-message');
  assert.deepEqual(JSON.parse(sent.options.body), { from: '启动台 <launchpad@mail.moyuu.ink>', to: [input.to], subject: input.subject, text: input.text });
  assert(!JSON.stringify(sent).includes(token));
});

test('existing primary and additional projects retain their sender provider and authentication', async t => {
  const sent = []; t.mock.method(globalThis, 'fetch', async (_url, options) => { sent.push(options); return Response.json({ id: 'fixture-id' }); });
  const settings = env(), primary = 'isolated-existing-primary-token-20261206', additional = 'isolated-existing-additional-token-20261206';
  settings.PROJECTS_JSON = JSON.stringify({ [digest(primary)]: { from: 'original@example.test' } });
  settings.PROJECTS_JSON_ADDITIONAL = JSON.stringify({ [digest(additional)]: { from: 'additional@example.test', provider: 'mail' } });
  assert.equal((await worker.fetch(request(primary), settings)).status, 202); assert.equal((await worker.fetch(request(additional), settings)).status, 202);
  assert.equal(sent[0].headers.Authorization, 'Bearer fixture-primary'); assert.equal(JSON.parse(sent[0].body).from, 'original@example.test');
  assert.equal(sent[1].headers.Authorization, 'Bearer fixture-mail'); assert.equal(JSON.parse(sent[1].body).from, 'additional@example.test');
});

test('missing or malformed dedicated digests and unknown tokens cannot send mail', async t => {
  let calls = 0; t.mock.method(globalThis, 'fetch', async () => { calls++; throw new Error('must not send'); });
  for (const value of [undefined, '', 'invalid', digest('another-isolated-token')]) {
    const settings = env(); settings.LAUNCHPAD_TOKEN_SHA256 = value; assert.equal((await worker.fetch(request(), settings)).status, 401);
  }
  assert.equal((await worker.fetch(request('another-unknown-isolated-token-20261206'), env())).status, 401); assert.equal(calls, 0);
});

test('invalid messages and missing provider configuration cannot invoke an external mail provider', async t => {
  let calls = 0; t.mock.method(globalThis, 'fetch', async () => { calls++; throw new Error('must not send'); });
  for (const changes of [{ to: 'a@example.test,b@example.test' }, { subject: 'x\r\nBcc:x@example.test' }, { text: '' }, { text: 'x'.repeat(100001) }]) assert.equal((await worker.fetch(request(token, { ...input, ...changes }), env())).status, 400);
  assert.equal((await worker.fetch(request(token, input, 'bad key'), env())).status, 400);
  const settings = env(); delete settings.RESEND_MAIL_API_KEY; assert.equal((await worker.fetch(request(), settings)).status, 503);
  assert.equal(calls, 0);
});

test('provider failure is not reported as accepted and a request is never automatically resent', async t => {
  let calls = 0; t.mock.method(globalThis, 'fetch', async () => { calls++; return Response.json({ name: 'validation_error' }, { status: 422 }); });
  const response = await worker.fetch(request(), env()); assert.equal(response.status, 422); assert.deepEqual(await response.json(), { error: 'validation_error' }); assert.equal(calls, 1);
});
