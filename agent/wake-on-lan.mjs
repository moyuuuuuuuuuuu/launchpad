import os from 'node:os';
import dgram from 'node:dgram';
import { createRequire } from 'node:module';
import { readWakeAdapterTypes } from './wake-adapters.mjs';
const { mac, ipv4, privateIPv4, normalize, packet } = createRequire(import.meta.url)('../web/wake-on-lan.js');
const number = bytes => bytes.reduce((n, b) => ((n << 8) | b) >>> 0, 0);
const address = n => [n >>> 24, n >>> 16 & 255, n >>> 8 & 255, n & 255].join('.');
export function wakeInterfaces(interfaces = os.networkInterfaces()) {
  const result = [];
  for (const [name, entries] of Object.entries(interfaces)) for (const entry of entries || []) {
    if (entry.internal || !['IPv4', 4].includes(entry.family) || !privateIPv4(entry.address)) continue;
    const mask = ipv4(entry.netmask); if (!mask) continue;
    const inverse = (~number(mask)) >>> 0;
    if (inverse < 3 || ((inverse & (inverse + 1)) >>> 0) !== 0) continue;
    const local=number(ipv4(entry.address)),network=address((local&number(mask))>>>0),broadcast=address((local|inverse)>>>0);
    if(!privateIPv4(network)||!privateIPv4(broadcast))continue;
    let normalized; try { normalized = mac(entry.mac); } catch { continue; }
    result.push({ name: String(name).slice(0, 100), address: entry.address, netmask: entry.netmask, mac: normalized, broadcast });
  }
  return result.slice(0, 32);
}
export function createWakeSender({ interfaces = () => os.networkInterfaces(), adapterTypes = readWakeAdapterTypes, socket = () => dgram.createSocket('udp4'), now = Date.now } = {}) {
  let last = -Infinity, busy = false;
  return {
    async interfaces() {
      const candidates = wakeInterfaces(interfaces());
      const types = await Promise.resolve().then(() => adapterTypes()).catch(() => new Map());
      return candidates.map(entry => ({ ...entry, type: types.get(entry.name) || 'unknown' }));
    },
    async send(input) {
      const config = normalize(input), candidates = wakeInterfaces(interfaces());
      const chosen = config.broadcast === 'auto' || config.broadcast === '255.255.255.255' ? candidates : candidates.filter(n => n.broadcast === config.broadcast);
      if (!chosen.length) throw new Error('发送设备未连接到指定广播子网，请检查网络或广播地址');
      if (busy || now() - last < 5000) throw Object.assign(new Error('唤醒发送过于频繁，请 5 秒后重试'), { status: 429 });
      busy = true; last = now();
      const data = Buffer.from(packet(config.mac)); let sent = 0;
      try {
        await Promise.allSettled(chosen.map(async entry => {
          const udp = socket();
          await new Promise((resolve, reject) => {
            let finished = false;
            const timer = setTimeout(() => done(new Error('发送唤醒包超时，请检查网络')), 3000);
            function done(error) { if (finished) return; finished = true; clearTimeout(timer); try { udp.close(); } catch {} error ? reject(error) : resolve(); }
            udp.on('error', done);
            try { udp.bind(0, entry.address, () => {
              if (finished) return;
              try { udp.setBroadcast(true); udp.send(data, config.port, config.broadcast === '255.255.255.255' ? config.broadcast : entry.broadcast, error => done(error)); }
              catch (error) { done(error); }
            }); } catch (error) { done(error); }
          }).then(() => sent++, () => {});
        }));
        if (!sent) throw new Error('唤醒包发送失败，请检查发送设备的网络和防火墙');
        return { sent: true, packets: sent, confirmedOnline: false };
      } finally { busy = false; }
    },
  };
}
