import { chown } from 'node:fs/promises';
import { licensingFixture } from './licensing-fixture.mjs';
const fixture = await licensingFixture({ bridgePort: 7195, tokenDirectory: '/bridge' });
await chown('/bridge/token', 1000, 1000);
console.log('隔离业务容器管理通道已就绪；仅使用临时账户和签发身份。');
const stop = async () => { await fixture.close(); process.exit(0); };
process.once('SIGTERM', stop); process.once('SIGINT', stop);
