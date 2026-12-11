import { writeFile } from 'node:fs/promises';
import { emitKeypressEvents } from 'node:readline';
import path from 'node:path';
import { hashPassword } from './auth-crypto.mjs';

async function readPassword() {
  if (!process.stdin.isTTY) {
    let result = '';
    for await (const chunk of process.stdin) { result += chunk.toString(); if (Buffer.byteLength(result) > 512) throw new Error('密码过长'); }
    return result.replace(/\r?\n$/, '');
  }
  process.stdout.write('管理员密码（12–128 字符，输入不回显）：');
  emitKeypressEvents(process.stdin); process.stdin.setRawMode(true); process.stdin.resume();
  return new Promise((resolve, reject) => {
    let password = '';
    const finish = (error) => { process.stdin.off('keypress', keypress); process.stdin.setRawMode(false); process.stdin.pause(); process.stdout.write('\n'); error ? reject(error) : resolve(password); };
    const keypress = (value, key) => {
      if (key?.ctrl && key.name === 'c') return finish(new Error('已取消'));
      if (key?.name === 'return') return finish();
      if (key?.name === 'backspace') password = [...password].slice(0, -1).join('');
      else if (value && !key?.ctrl && !key?.meta && !/[\x00-\x1f\x7f]/.test(value)) password += value;
      if (password.length > 128 || Buffer.byteLength(password) > 512) finish(new Error('密码过长'));
    };
    process.stdin.on('keypress', keypress);
  });
}
try {
  const [flag, filename, ...rest] = process.argv.slice(2);
  if (flag !== '--output' || !filename || rest.length) throw new Error('用法：node licensing-service/admin-password.mjs --output <新摘要文件>');
  const hash = await hashPassword(await readPassword());
  await writeFile(path.resolve(filename), hash + '\n', { mode: 0o600, flag: 'wx' });
  console.log('管理员密码摘要已创建。请在服务配置 admin.passwordHashFile 中指定此文件。');
} catch (error) { console.error(error.code === 'EEXIST' ? '目标文件已存在，未覆盖。' : error.message); process.exitCode = 1; }
