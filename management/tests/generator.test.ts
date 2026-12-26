import { it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, readdir, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
const command = (target: string, more: string[] = []) => spawnSync(process.execPath, ['scripts/create-project.mjs', '--target', target, '--name', 'fresh-project', '--port', '18083', '--test-port', '34568', ...more], { encoding: 'utf8' });
it('项目生成器复制可复用源码并隔离项目、数据库、端口和凭据', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'foundation-scaffold-'));
  try {
    const generated = command(folder); assert.equal(generated.status, 0, generated.stderr);
    const entries = await readdir(folder); for (const excluded of ['.env', 'work', 'node_modules', '.git']) assert.ok(!entries.includes(excluded));
    assert.ok(entries.includes('packages')); assert.ok(entries.includes('.agents'));
    const env = await readFile(join(folder, '.env.example'), 'utf8'); assert.match(env, /COMPOSE_PROJECT_NAME=fresh-project/); assert.match(env, /DB_NAME=fresh_project/); assert.match(env, /APP_PORT=18083/); assert.match(env, /CONFIG_ENCRYPTION_KEY=replace-/);
    assert.match(await readFile(join(folder, 'tests/helpers.ts'), 'utf8'), /fresh_project_test/); assert.match(await readFile(join(folder, 'playwright.config.ts'), 'utf8'), /36568/);
    assert.equal(JSON.parse(await readFile(join(folder, 'package.json'), 'utf8')).name, 'fresh-project');
    assert.ok((await readFile(join(folder, 'apps/server/migrations/002_integrations.sql'), 'utf8')).includes('admin_assets'));
    assert.ok((await readFile(join(folder, '.agents/skills/common-admin-foundation/SKILL.md'), 'utf8')).includes('common-admin-foundation'));
    await writeFile(join(folder, 'keep.txt'), 'original'); const blocked = command(folder); assert.notEqual(blocked.status, 0); assert.equal(await readFile(join(folder, 'keep.txt'), 'utf8'), 'original');
  } finally {
    const actual = await realpath(folder); const root = await realpath(tmpdir());
    if (!actual.startsWith(root + sep) || !actual.includes('foundation-scaffold-')) throw new Error('拒绝清理非本测试创建的临时目录');
    await rm(actual, { recursive: true });
  }
});
it('项目生成器拒绝在来源仓库内部复制，避免污染或递归', () => {
  const result = command(resolve('work/invalid-self-copy')); assert.notEqual(result.status, 0); assert.match(result.stderr, /仓库之外/);
  const longName = command(resolve(tmpdir(), 'foundation-unused'), ['--name', 'a'.repeat(30)]); assert.notEqual(longName.status, 0); assert.match(longName.stderr, /26/);
});
