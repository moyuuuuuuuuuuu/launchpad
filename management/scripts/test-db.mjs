import { mkdir, writeFile, readFile, appendFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
await mkdir('work', { recursive: true });
const secret = () => randomBytes(24).toString('hex');
const contents = `NODE_ENV=test\nDB_HOST=127.0.0.1\nDB_PORT=34128\nDB_NAME=launchpad_management_test\nDB_USER=launchpad_management_test\nDB_PASSWORD=${secret()}\nTEST_ROOT_PASSWORD=${secret()}\nADMIN_USERNAME=admin\nADMIN_PASSWORD=${secret()}\nCOOKIE_SECURE=false\nSESSION_HOURS=8\nCONFIG_ENCRYPTION_KEY=${randomBytes(32).toString('hex')}\nEXCEPTION_REPORT_URL=http://127.0.0.1:36128/api/exception-events/v1\nEXCEPTION_INGEST_TOKEN=${randomBytes(32).toString('hex')}\n`;
try { await writeFile('work/test.env', contents, { flag: 'wx', mode: 0o600 }); console.log('已创建隔离测试配置 work/test.env（不输出凭据）。'); }
catch (error) {
  if (error.code !== 'EEXIST') throw error;
  const current = await readFile('work/test.env', 'utf8');
  const additions = [];
  if (!/^CONFIG_ENCRYPTION_KEY=/m.test(current)) additions.push(`CONFIG_ENCRYPTION_KEY=${randomBytes(32).toString('hex')}`);
  if (!/^EXCEPTION_REPORT_URL=/m.test(current)) additions.push('EXCEPTION_REPORT_URL=http://127.0.0.1:36128/api/exception-events/v1');
  if (!/^EXCEPTION_INGEST_TOKEN=/m.test(current)) additions.push(`EXCEPTION_INGEST_TOKEN=${randomBytes(32).toString('hex')}`);
  if (additions.length) await appendFile('work/test.env', `\n${additions.join('\n')}\n`);
  console.log('复用现有隔离测试配置，不输出凭据。');
}
