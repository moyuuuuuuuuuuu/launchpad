import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { createPresenceAgent } from './presence-agent.mjs';
import { createServiceCoordinator } from './service-coordinator.mjs';
import { serveServiceRpc, callServiceRpc } from './service-rpc.mjs';
import { selectTransportPolicy } from './transport-policy.mjs';

export function validateServiceConnection(value) {
  if (value?.schema !== 1 || typeof value.enabled !== 'boolean' || !/^S-1-5-21-(\d+-){3}\d+$/.test(value.ownerSid) ||
      !/^[a-f0-9]{64}$/.test(value.secret) || !/^\\\\\.\\pipe\\launchpad-service-[a-f0-9]{32}$/.test(value.endpoint) ||
      typeof value.dataDir !== 'string' || !/^[A-Za-z]:\\/.test(value.dataDir) || value.dataDir.includes('\0') ||
      !Number.isInteger(value.port) || value.port < 1024 || value.port > 65535) throw new Error('Windows 后台服务配置无效，原配对数据已保留');
  selectTransportPolicy({ version: value.version });
  return value;
}

export async function runWindowsService({ connection, version, startPresence } = {}) {
  const coordinator = createServiceCoordinator({ startPresence: startPresence || (async () => {
    const agent = await createPresenceAgent({ dataDir: connection.dataDir, version });
    try { await new Promise((resolve, reject) => { agent.server.once('error', reject); agent.server.listen(connection.port, '0.0.0.0', resolve); }); return agent; }
    catch (error) { await agent.close(); throw error; }
  }) });
  let stopping, timer, rpc;
  const stop = () => stopping ||= (async () => { clearInterval(timer); await coordinator.close(); await rpc?.close(); })();
  rpc = await serveServiceRpc({ endpoint: connection.endpoint, secret: connection.secret,
    dispatch: async request => {
      if (request?.op === 'stop') { setTimeout(() => void stop(), 100).unref(); return { stopping: true }; }
      return coordinator.dispatch(request);
    } });
  timer = setInterval(() => void coordinator.tick().catch(() => {}), 2000);
  await coordinator.tick();
  return { stop, coordinator };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.platform !== 'win32') throw new Error('Windows 服务入口仅可在 Windows 运行');
  const filename = process.argv[process.argv.indexOf('--connection') + 1];
  if (!filename || !process.argv.includes('--connection')) throw new Error('缺少后台服务配置路径');
  const connection = validateServiceConnection(JSON.parse(await readFile(filename, 'utf8')));
  if (process.argv.includes('--stop')) {
    await callServiceRpc({ endpoint: connection.endpoint, secret: connection.secret, request: { op: 'stop' }, timeout: 20000 });
  } else {
    if (!connection.enabled) throw new Error('Windows 后台服务已停用');
    const version = connection.version;
    const service = await runWindowsService({ connection, version });
    for (const signal of ['SIGTERM', 'SIGINT', 'SIGBREAK']) process.on(signal, () => void service.stop());
  }
}
