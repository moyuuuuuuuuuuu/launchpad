// Isolated manual UI preview. Never starts the installed app or real OS controls.
import { createAgent } from '../../agent/server.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const dataDir = await mkdtemp(path.join(os.tmpdir(), 'launchpad-ui-preview-'));
let agent, closing = false;
async function close() {
  if (closing) return;
  closing = true;
  if (agent?.server.listening) await new Promise(resolve => agent.server.close(resolve));
  await rm(dataDir, { recursive: true, force: true });
}
try {
  agent = await createAgent({ dataDir, receiveDir: path.join(dataDir, 'received'), discovery: false,
    platform: { system: { os: 'windows', name: '启动台隔离预览' }, actions: [], listInstalledApps: async () => [], getAudio: async () => ({ available: false }) } });
  await new Promise((resolve, reject) => { agent.server.once('error', reject); agent.server.listen(0, '127.0.0.1', resolve); });
  console.log(`PREVIEW_URL=http://127.0.0.1:${agent.server.address().port}`);
  console.log('在页面选择“体验界面”使用示例数据；Ctrl+C 关闭并清理本次预览数据。');
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => void close().then(() => process.exit(0)));
} catch (error) { await close(); throw error; }
