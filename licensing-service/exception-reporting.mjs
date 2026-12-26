import { randomUUID } from 'node:crypto';

// Fixed summaries only: customer inputs, credentials and raw exception messages never leave here.
export function createExceptionReporter(env = process.env) {
  const address = env.EXCEPTION_REPORT_URL ?? '', token = env.EXCEPTION_INGEST_TOKEN ?? '';
  if (!address) return { report() {}, async close() {} };
  let url; try { url = new URL(address); } catch { throw new Error('异常上报部署地址无效'); }
  if (!(url.protocol === 'https:' || url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname)) || url.pathname !== '/api/exception-events/v1' || url.username || url.password || url.search || url.hash || !/^[a-f0-9]{64}$/.test(token)) throw new Error('异常上报部署配置无效');
  const pending = new Set(); let closed = false;
  return {
    report({ requestId, status }) {
      if (closed || status < 500 || pending.size >= 16) return;
      const event = { schema_version: '1.0', event_id: randomUUID(), occurred_at: new Date().toISOString(), release: env.APP_RELEASE || 'unknown',
        source: 'server', category: 'system', severity: 'error', error: { code: 'system.licensing_http', type: 'HttpError', message: '授权服务请求暂未完成' },
        request: { request_id: requestId, status_code: status } };
      const task = fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify(event), redirect: 'error', signal: AbortSignal.timeout(3000) })
        .then(async response => { await response.body?.cancel(); }).catch(() => {}).finally(() => pending.delete(task));
      pending.add(task);
    },
    async close() { closed = true; await Promise.allSettled([...pending]); },
  };
}
