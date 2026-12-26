import { cp, mkdir, lstat } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
const source = fileURLToPath(new URL('../.agents/skills/common-admin-foundation/', import.meta.url));
const root = resolve(process.env.CODEX_HOME ?? join(homedir(), '.codex'));
const target = join(root, 'skills', 'common-admin-foundation');
try { await lstat(target); if (!process.argv.includes('--update')) throw new Error('同名Skill已存在；核对内容后可使用 --update 更新本技能文件。'); }
catch (error) { if (error.code !== 'ENOENT') throw error; }
await mkdir(join(root, 'skills'), { recursive: true });
await cp(source, target, { recursive: true, force: process.argv.includes('--update'), errorOnExist: !process.argv.includes('--update') });
console.log(`Skill 已安装：${target}`);
