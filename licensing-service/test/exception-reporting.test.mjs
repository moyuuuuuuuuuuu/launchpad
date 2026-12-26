import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { createExceptionReporter } from '../exception-reporting.mjs';
test('business exception forwarding uses the existing contract and fixed summaries only', async () => {
  const received = [], token = randomBytes(32).toString('hex');
  const server = createServer(async (request, response) => { let text = ''; for await (const chunk of request) text += chunk; received.push({ headers: request.headers, event: JSON.parse(text) }); response.writeHead(202).end('{}'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const reporter = createExceptionReporter({ EXCEPTION_REPORT_URL: `http://127.0.0.1:${server.address().port}/api/exception-events/v1`, EXCEPTION_INGEST_TOKEN: token });
    reporter.report({ requestId: 'fixture-request', status: 503, message: 'never-upload-personal-data' });
    reporter.report({ requestId: 'normal-rejection', status: 400 });
    await reporter.close(); assert.equal(received.length, 1);
    assert.equal(received[0].headers.authorization, 'Bearer ' + token);
    assert.equal(received[0].event.schema_version, '1.0'); assert.equal(received[0].event.source, 'server');
    assert.ok(!JSON.stringify(received[0].event).includes('never-upload-personal-data'));
  } finally { server.closeAllConnections(); await new Promise(async resolve => (await server.close(resolve))); }
});
