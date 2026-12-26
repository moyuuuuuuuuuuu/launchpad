import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { existsSync, writeSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import type { Config } from '../config.js';
import type { FastifyInstance } from 'fastify';
import { defaultSettings, sanitize, type ExceptionEvent } from './contract.js';

export function ownEvent(config: Config, error: unknown, request?: { id: string; method: string; route?: string; status: number }, fatal = false): ExceptionEvent {
  const detail = error as { name?: string; code?: string; stack?: string } | null;
  const code = typeof detail?.code === 'string' ? detail.code : 'unhandled';
  const category = /^business\./.test(code) ? 'business'
    : /^(?:ER_|E(?:CONN|TIMED|PIPE|HOST|NET|NOSPC|NOMEM))/.test(code) || /^(?:integrations\.|assets\.persist_failed)/.test(code) ? 'system'
    : /^(?:mail\.|storage\.|assets\.)/.test(code) ? 'third_party'
    : /^logic\./.test(code) || ['TypeError', 'ReferenceError', 'SyntaxError', 'RangeError', 'EvalError', 'URIError'].includes(detail?.name ?? '') ? 'logic' : 'unknown';
  const frames: NonNullable<ExceptionEvent['error']['frames']> = [];
  for (const line of (detail?.stack ?? '').split('\n').slice(1, 33)) {
    const match = /(?:at\s+(.*?)\s+\()?((?:file:\/\/\/|[A-Za-z]:[\\/]|\/)[^()]+):(\d+):(\d+)\)?$/.exec(line.trim());
    if (!match) continue;
    let path = match[2]; try { if (path.startsWith('file:')) path = fileURLToPath(path); } catch { continue; }
    path = path.replaceAll('\\', '/'); const marker = path.lastIndexOf('/apps/server/');
    if (marker < 0 || path.includes('/node_modules/')) continue;
    const module = path.slice(marker + 1);
    if (!/^[\w./-]+$/.test(module) || module.includes('..')) continue;
    frames.push({ module, ...(match[1] ? { function: match[1] } : {}), line: Number(match[3]), column: Number(match[4]) });
  }
  return { schema_version: '1.0', event_id: randomUUID(), occurred_at: new Date().toISOString(), app_id: config.EXCEPTION_APP_ID, environment: config.EXCEPTION_ENVIRONMENT,
    release: config.APP_RELEASE, runtime: `node-${process.versions.node}`, source: 'server', severity: fatal ? 'fatal' : 'error', category,
    error: { code: `${category}.${code}`.slice(0, 100), type: detail?.name ?? 'Exception', message: '内部异常', frames },
    ...(request ? { request: { request_id: request.id, method: request.method as 'GET', ...(request.route ? { route: request.route } : {}), status_code: request.status } } : {}) };
}

export function installFatalCapture(app: FastifyInstance, config: Config) {
  process.on('uncaughtException', error => {
    // 崩溃进程不恢复事件循环；由隔离的短生命周期进程尽力保存，主进程同步等待且限时退出。
    try {
      try { app.server.close(); } catch { /* 可能尚未开始监听 */ }
      const event = sanitize(ownEvent(config, error, undefined, true), defaultSettings);
      writeSync(2, `进程发生未捕获异常，即将退出；异常编号 ${event.event_id}\n`);
      const compiled = fileURLToPath(new URL('./crash-relay.js', import.meta.url));
      const args = existsSync(compiled) ? [compiled] : ['--import', 'tsx', fileURLToPath(new URL('./crash-relay.ts', import.meta.url))];
      spawnSync(process.execPath, args, { input: JSON.stringify(event), timeout: 3000, stdio: ['pipe', 'ignore', 'ignore'],
        env: { ...process.env, ...Object.fromEntries(Object.entries(config).map(([key, value]) => [key, String(value ?? '')])) } });
    } catch { try { writeSync(2, '进程崩溃，异常持久化未完成，请检查运行环境\n'); } catch { /* 直接退出 */ } }
    process.exit(1);
  });
}
