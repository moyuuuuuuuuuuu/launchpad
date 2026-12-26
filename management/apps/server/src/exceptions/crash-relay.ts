import { readFileSync } from 'node:fs';
import { loadConfig } from '../config.js';
import { createDb } from '../db.js';
import { ExceptionService } from './service.js';
import { parseEvent } from './contract.js';

// 只接收父进程的已脱敏事件，不监听端口、不执行迁移、不发信，也不输出环境配置。
const config = loadConfig(), db = createDb(config);
try {
  const input = readFileSync(0, 'utf8');
  if (Buffer.byteLength(input) > 65536) throw new Error('oversized crash event');
  await new ExceptionService(db, config).capture(parseEvent(JSON.parse(input)));
} catch { process.exitCode = 1; }
finally { await db.end(); }
