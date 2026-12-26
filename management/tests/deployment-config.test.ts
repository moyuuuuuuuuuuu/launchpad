import { it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { parseEnv } from 'node:util';
import { spawnSync } from 'node:child_process';

it('部署初始化自动生成独立上报凭据，旧配置补齐但不覆盖已有或显式留空的值', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'foundation-deployment-'));
  const setup = resolve('scripts/setup.mjs');
  const run = (cwd: string) => { const result = spawnSync(process.execPath, [setup], { cwd, encoding: 'utf8' }); assert.equal(result.status, 0, result.stderr); return result.stdout; };
  try {
    const first = join(folder, 'first'), second = join(folder, 'second'); await mkdir(first); await mkdir(second);
    const output = run(first); run(second);
    const a = parseEnv(await readFile(join(first, '.env'), 'utf8')), b = parseEnv(await readFile(join(second, '.env'), 'utf8'));
    assert.ok(/^[a-f0-9]{64}$/.test(a.EXCEPTION_INGEST_TOKEN)); assert.ok(a.EXCEPTION_INGEST_TOKEN !== b.EXCEPTION_INGEST_TOKEN, '不同部署不能复用上报凭据'); assert.ok(!output.includes(a.EXCEPTION_INGEST_TOKEN));
    const legacy = (await readFile(join(first, '.env'), 'utf8')).split('\n').filter(line => !/^EXCEPTION_(?:REPORT_URL|INGEST_TOKEN)=/.test(line)).join('\n');
    await writeFile(join(first, '.env'), legacy); run(first);
    const patched = parseEnv(await readFile(join(first, '.env'), 'utf8'));
    assert.ok(/^[a-f0-9]{64}$/.test(patched.EXCEPTION_INGEST_TOKEN)); assert.ok(patched.EXCEPTION_INGEST_TOKEN !== a.EXCEPTION_INGEST_TOKEN);
    for (const key of ['DB_PASSWORD', 'DB_ROOT_PASSWORD', 'ADMIN_PASSWORD', 'CONFIG_ENCRYPTION_KEY']) assert.ok(patched[key] === a[key], '不得改写已有敏感配置');
    const configured = `${legacy}\nexport EXCEPTION_INGEST_TOKEN = ${'e'.repeat(64)}\nEXCEPTION_REPORT_URL=https://admin.example.com/api/exception-events/v1\n`;
    await writeFile(join(first, '.env'), configured); run(first); assert.equal(await readFile(join(first, '.env'), 'utf8'), configured);
    const disabled = `${legacy}\nEXCEPTION_INGEST_TOKEN=\nEXCEPTION_REPORT_URL=\n`;
    await writeFile(join(first, '.env'), disabled); run(first); assert.equal(await readFile(join(first, '.env'), 'utf8'), disabled);
  } finally {
    const actual = await realpath(folder), root = await realpath(tmpdir());
    if (!actual.startsWith(root + sep) || !actual.includes('foundation-deployment-')) throw new Error('拒绝清理非本测试创建的目录');
    await rm(actual, { recursive: true });
  }
});
