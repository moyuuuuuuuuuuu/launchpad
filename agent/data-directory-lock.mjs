import net from 'node:net';
import { stat, realpath, readFile, open, link, rm } from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';

const PROTOCOL = 'LP-DATA-LOCK-1', METADATA = '.launchpad-instance.json', LOW = 12000, RANGE = 20000;
const fail = (message, code = 'ELAUNCHPADLOCK') => { throw Object.assign(new Error(message), { code }); };

// The directory pins one port atomically; the kernel socket owns it until process exit.
// Port assignments never change while acquiring a lock, so collision fallback cannot split owners.
// Only processes on this computer are coordinated. Live hosts must not share an agent data directory.
export async function lockDataDirectory(dataDir, { ports, probeTimeout = 1500 } = {}) {
  const canonical = await realpath(dataDir), identity = await stat(canonical, { bigint: true });
  if (!identity.isDirectory() || identity.ino <= 0n) fail('数据目录不支持可靠的本机占用保护，请使用本机磁盘目录');
  const fingerprint = createHash('sha256').update(`${PROTOCOL}\n${identity.dev}:${identity.ino}`).digest('hex');
  const metadataPath = path.join(canonical, METADATA);
  async function assignment() {
    try {
      const info = await stat(metadataPath); if (!info.isFile() || info.size > 1024) throw 0;
      const value = JSON.parse(await readFile(metadataPath, 'utf8'));
      if (value?.schema !== 1 || !Number.isInteger(value.port) || value.port < 1 || value.port > 65535) throw 0;
      return value.port;
    } catch (error) {
      if (error?.code === 'ENOENT') return null;
      fail('目录占用保护记录无法读取，原文件已保留；请联系支持，不会改写配对或任务数据');
    }
  }
  async function ownerAt(port) {
    return new Promise((resolve, reject) => {
      const nonce = randomBytes(16).toString('hex'), socket = net.createConnection({ host: '127.0.0.1', port });
      let input = '', settled = false;
      const finish = (error, value) => { if (settled) return; settled = true; socket.destroy(); error ? reject(error) : resolve(value); };
      socket.setTimeout(probeTimeout, () => finish(new Error('目录占用保护服务暂未响应')));
      socket.on('connect', () => socket.write(`${PROTOCOL} ${nonce}\n`));
      socket.on('data', chunk => {
        input += chunk.toString('utf8');
        if (input.length > 256) return finish(new Error('目录占用保护端口由其他程序使用'));
        if (!input.includes('\n')) return;
        const [prefix, proof, owner] = input.trim().split(' ');
        if (prefix !== PROTOCOL || proof !== nonce || !/^[a-f0-9]{64}$/.test(owner)) return finish(new Error('目录占用保护端口由其他程序使用'));
        finish(null, owner);
      });
      socket.on('error', error => finish(error)); socket.on('end', () => finish(new Error('目录占用保护响应不完整')));
    });
  }
  async function occupy(port) {
    const sockets = new Set();
    const server = net.createServer(socket => {
      if (sockets.size >= 16) { socket.destroy(); return; }
      sockets.add(socket); let input = '', answered = false;
      socket.setTimeout(1000, () => socket.destroy()); socket.on('close', () => sockets.delete(socket)); socket.on('error', () => {});
      socket.on('data', chunk => {
        if (answered) return;
        input += chunk.toString('utf8');
        if (input.length > 128) { socket.destroy(); return; }
        if (!input.includes('\n')) return;
        answered = true;
        const match = /^LP-DATA-LOCK-1 ([a-f0-9]{32})\n$/.exec(input);
        if (!match) { socket.destroy(); return; }
        socket.end(`${PROTOCOL} ${match[1]} ${fingerprint}\n`);
      });
    });
    await new Promise((resolve, reject) => {
      const failed = error => { server.removeListener('listening', listening); reject(error); };
      const listening = () => { server.removeListener('error', failed); resolve(); };
      server.once('error', failed); server.once('listening', listening);
      server.listen({ host: '127.0.0.1', port, exclusive: true, backlog: 8 });
    });
    server.unref(); let released;
    return { canonical, fingerprint, port,
      release() {
        if (!released) released = new Promise((resolve, reject) => {
          for (const socket of sockets) socket.destroy(); server.close(error => error ? reject(error) : resolve());
        });
        return released;
      },
    };
  }
  async function acquirePinned(port) {
    for (let retry = 0; retry < 2; retry++) {
      try { return await occupy(port); }
      catch (error) { if (error.code !== 'EADDRINUSE') fail('无法创建目录占用保护：' + error.message); }
      let owner;
      try { owner = await ownerAt(port); }
      catch (error) {
        if (retry === 0 && ['ECONNREFUSED', 'ECONNRESET'].includes(error.code)) continue;
        fail(`无法确认数据目录占用状态（本机端口 ${port}）：${error.message}。未启动第二个控制端，也未改写配对和任务文件。`);
      }
      if (owner === fingerprint) fail('此数据目录已由另一个启动台控制端占用，请退出旧进程后重试；配对与任务文件未改写', 'ELAUNCHPADINUSE');
      fail(`目录占用保护端口 ${port} 与另一个数据目录冲突。请联系支持处理分配记录，不要在运行中删除记录。`);
    }
    fail('目录占用保护正在释放，请稍后重试');
  }
  const pinned = await assignment();
  if (pinned !== null) return acquirePinned(pinned);
  const initial = LOW + parseInt(fingerprint.slice(0, 8), 16) % RANGE;
  const candidates = ports || Array.from({ length: 16 }, (_, index) => LOW + (initial - LOW + index * 97) % RANGE);
  if (!candidates.length || candidates.some(port => !Number.isInteger(port) || port < 1 || port > 65535)) fail('目录占用保护端口无效');
  for (const port of candidates) {
    let proposed;
    try { proposed = await occupy(port); }
    catch (error) { if (error.code === 'EADDRINUSE') continue; fail('无法创建目录占用保护：' + error.message); }
    const temporary = path.join(canonical, `.launchpad-instance-${randomBytes(16).toString('hex')}.tmp`);
    let file;
    try {
      file = await open(temporary, 'wx', 0o600); await file.writeFile(JSON.stringify({ schema: 1, port })); await file.sync(); await file.close(); file = null;
      // Atomic create-only publication: every process subsequently uses the winning assignment.
      await link(temporary, metadataPath);
      return proposed;
    } catch (error) {
      await proposed.release();
      if (error.code !== 'EEXIST') fail('无法保存目录占用保护分配，请使用支持本机硬链接的磁盘目录：' + error.message);
      const winner = await assignment();
      if (winner === null) fail('目录占用保护分配被外部移除，请检查数据目录');
      return await acquirePinned(winner);
    } finally { await file?.close(); await rm(temporary, { force: true }); }
  }
  fail('本机目录占用保护端口冲突过多，请退出多余控制端后重试');
}
