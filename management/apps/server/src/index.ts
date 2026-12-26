import { loadConfig } from './config.js';
import { createDb, migrate } from './db.js';
import { initialize } from './foundation.js';
import { createApp } from './app.js';
import { installFatalCapture } from './exceptions/own-events.js';

const config = loadConfig();
const db = createDb(config);
let connected = false;
for (let attempt = 0; attempt < 40; attempt++) {
  try { await db.query('SELECT 1'); connected = true; break; }
  catch { if (attempt === 39) break; await new Promise(resolve => setTimeout(resolve, 1500)); }
}
if (!connected) { await db.end(); throw new Error('数据库连接失败，请检查独立数据库和连接配置'); }
await migrate(db);
await initialize(db, config);
const app = await createApp(db, config);
installFatalCapture(app, config);
await app.listen({ host: config.HOST, port: config.PORT });
const stop = async () => { await app.close(); await db.end(); process.exit(0); };
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
