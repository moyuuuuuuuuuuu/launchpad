import { createServer } from 'node:http';
import { equal } from './auth-crypto.mjs';

const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
// Loopback only, independently authenticated, no browser cookies or public RPC forwarding.
export function createManagementBridge({ service, token }) {
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) throw new Error('管理通道需要独立的随机凭据');
  const actions = {
    overview: [[], () => service.adminOverview()],
    statistics: [['dateFrom', 'dateTo', 'tzOffset'], input => service.adminStatistics(input)],
    search: [['kind', 'q', 'state', 'page', 'pageSize'], ({ kind, ...input }) => service.adminSearch(kind, input)],
    'accounts/detail': [['email'], input => service.adminAccountDetail(input)],
    'accounts/state': [['id', 'state', 'reason', 'operator'], input => service.adminSetAccountState(input)],
    'devices/release': [['id', 'reason', 'operator'], input => service.adminReleaseDevice(input)],
    'grants/create': [['email', 'requestId', 'plan', 'startsAt', 'countsForFallback', 'reason', 'operator'], input => service.grantManualSubscription(input)],
    'grants/revoke': [['email', 'grantId', 'reason', 'operator'], input => service.revokeManualSubscription(input)],
    'orders/detail': [['id'], input => service.adminOrderDetail(input)],
    'notifications/detail': [['id'], input => service.getPaymentNotification(input)],
    'notifications/summary': [[], () => service.paymentNotificationSummary()],
    settings: [[], () => service.adminBusinessSettings()],
    'settings/update': [['version', 'launchedAt', 'monthlyAmountFen', 'operator', 'reason'], input => service.adminUpdateBusinessSettings(input)],
  };
  const server = createServer({ maxHeaderSize: 4096 }, async (request, response) => {
    response.setHeader('Content-Type', 'application/json; charset=utf-8'); response.setHeader('Cache-Control', 'no-store');
    const send = (status, data) => { if (!response.destroyed) { response.writeHead(status); response.end(JSON.stringify(data)); } };
    try {
      if (request.headers.origin !== undefined || request.headers.cookie !== undefined || request.headers['sec-fetch-site'] !== undefined) fail('浏览器不能访问内部管理通道', 403);
      const authCount = request.rawHeaders.filter((_, i) => i % 2 === 0 && request.rawHeaders[i].toLowerCase() === 'authorization').length;
      if (authCount !== 1 || !equal(request.headers.authorization, 'Bearer ' + token)) fail('管理通道身份无效', 401);
      if (request.method !== 'POST' || !Object.hasOwn(actions, request.url?.slice(1))) fail('管理操作不存在', 404);
      if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] ?? '') || request.headers['content-encoding']) fail('管理请求格式无效', 415);
      const chunks = []; let size = 0;
      for await (const chunk of request) { size += chunk.length; if (size > 16384) fail('管理请求过大', 413); chunks.push(chunk); }
      let input; try { input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); } catch { fail('管理请求 JSON 无效'); }
      const [fields, action] = actions[request.url.slice(1)];
      if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(field => !fields.includes(field))) fail('管理请求字段无效');
      send(200, await action(input));
    } catch (error) { const status = error.status >= 400 && error.status < 500 ? error.status : 500; send(status, { error: status === 500 ? '授权业务服务暂不可用' : error.message }); }
  });
  server.requestTimeout = 10000; server.headersTimeout = 5000;
  return { server,
    async listen({ port = 7195, host = '127.0.0.1' } = {}) {
      if (!['127.0.0.1', '::1'].includes(host)) throw new Error('管理通道仅允许本机监听');
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, resolve); }); return server.address();
    },
    async close() { if (server.listening) { server.closeIdleConnections(); await new Promise(resolve => server.close(resolve)); } },
  };
}
