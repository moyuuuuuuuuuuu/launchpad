import { mkdir, readdir, lstat, readFile, writeFile, realpath } from 'node:fs/promises';
import { resolve, dirname, join, sep, parse } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
const args = Object.fromEntries(process.argv.slice(2).map((v, i, all) => v.startsWith('--') ? [v.slice(2), v === '--dry-run' ? true : all[i + 1]] : []).filter(v => v.length));
if (!args.target || !/^[a-z][a-z0-9-]{2,25}$/.test(String(args.name ?? ''))) throw new Error('用法：node scripts/create-project.mjs --target <空目录> --name <3～26位英文项目名> [--port 18081] [--test-port 34001] [--dry-run]');
const source = await realpath(resolve(dirname(fileURLToPath(import.meta.url)), '..'));
const target = resolve(String(args.target)); const name = String(args.name); const database = name.replace(/-/g, '_');
const port = Number(args.port ?? 18080); const testPort = Number(args['test-port'] ?? 34000 + createHash('sha256').update(name).digest().readUInt16BE(0) % 2000); const uiPort = testPort + 2000;
if (![port, testPort, uiPort].every(v => Number.isInteger(v) && v >= 1024 && v <= 65535) || new Set([port, testPort, uiPort]).size !== 3) throw new Error('端口无效或重复');
if (target === parse(target).root || target === source || target.startsWith(source + sep) || source.startsWith(target + sep)) throw new Error('目标目录必须在底座仓库之外，且不能为文件系统根目录或底座父目录');
try {
  const info = await lstat(target); if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('目标必须是真实目录');
  const entries = await readdir(target); if (entries.some(entry => entry !== '.git')) throw new Error('目标目录非空，拒绝覆盖；现有项目应按Skill的接入模式处理');
} catch (error) { if (error.code !== 'ENOENT') throw error; }
const roots = ['apps', 'packages', 'scripts', 'tests', 'docs', 'licenses', '.agents', '.dockerignore', '.editorconfig', '.gitattributes', '.env.example', '.gitignore', 'AGENTS.md', 'Dockerfile', 'LICENSE', 'README.md', 'compose.yaml', 'compose.test.yaml', 'package.json', 'package-lock.json', 'playwright.config.ts'];
const skip = new Set(['node_modules', 'dist', '.git', 'work', 'verification.md']);
const files = [];
async function inventory(path) {
  const info = await lstat(join(source, path)); if (info.isSymbolicLink()) throw new Error(`底座包含未允许的符号链接：${path}`);
  if (info.isDirectory()) { for (const name of await readdir(join(source, path))) if (!skip.has(name) && (!name.startsWith('.env') || name === '.env.example')) await inventory(join(path, name)); }
  else files.push(path);
}
for (const path of roots) { try { await inventory(path); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
if (args['dry-run']) { console.log(JSON.stringify({ source, target, project: name, files: files.length, database, testDatabase: `${database}_test`, appPort: port, testDbPort: testPort, testUiPort: uiPort }, null, 2)); process.exit(0); }
await mkdir(target, { recursive: true });
const resolvedTarget = await realpath(target);
if (resolvedTarget === source || resolvedTarget.startsWith(source + sep) || source.startsWith(resolvedTarget + sep)) throw new Error('目标真实路径必须在底座仓库之外');
for (const path of files) {
  const output = join(target, path); await mkdir(dirname(output), { recursive: true });
  const parent = await realpath(dirname(output)); if (parent !== resolvedTarget && !parent.startsWith(resolvedTarget + sep)) throw new Error('目标路径越界');
  await writeFile(output, await readFile(join(source, path)), { flag: 'wx' });
}
const replaceIn = async (path, change) => { const full = join(target, path); const text = await readFile(full, 'utf8'); await writeFile(full, change(text)); };
await replaceIn('.env.example', text => text.replace(/^COMPOSE_PROJECT_NAME=.*/m, `COMPOSE_PROJECT_NAME=${name}`).replace(/^APP_PORT=.*/m, `APP_PORT=${port}`).replace(/^DB_NAME=.*/m, `DB_NAME=${database}`).replace(/^DB_USER=.*/m, `DB_USER=${database}`));
await replaceIn('compose.yaml', text => text.replaceAll('common-admin-foundation:local', `${name}:local`).replaceAll('admin_starter', database));
await replaceIn('.env.example', text => text.replace(/^EXCEPTION_APP_ID=.*/m, `EXCEPTION_APP_ID=${name}`));
await replaceIn('compose.yaml', text => text.replaceAll('EXCEPTION_APP_ID:-admin-foundation', `EXCEPTION_APP_ID:-${name}`));
const scoped = ['compose.test.yaml', 'scripts/test-db.mjs', 'tests/helpers.ts', 'tests/serve.ts', 'playwright.config.ts', 'README.md', 'AGENTS.md', 'docs/development.md'];
for (const path of scoped) await replaceIn(path, text => text.replaceAll('launchpad-management-test', `${name}-test`).replaceAll('launchpad_management_test', `${database}_test`).replaceAll('34128', String(testPort)).replaceAll('36128', String(uiPort)));
await replaceIn('README.md', text => text.replace('# Common Admin Foundation', `# ${name} 管理后台`));
for (const path of ['package.json', 'package-lock.json']) await replaceIn(path, text => { const data = JSON.parse(text); data.name = name; if (data.packages?.['']) data.packages[''].name = name; return JSON.stringify(data, null, 2) + '\n'; });
console.log(`已生成 ${name}：${files.length} 个源码文件，独立库 ${database}，应用端口 ${port}。未安装依赖、未连接数据库、未部署或复制凭据。`);

