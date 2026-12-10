import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

// Keep the assertion owner alive. macOS withdraws user activity when its
// process exits, even if the configured display-idle timeout has not elapsed.
export function createMacDisplayWake({ spawnWorker = () => spawn(fileURLToPath(new URL('./native/mac-control', import.meta.url)), ['wake-display-worker'], { stdio: ['pipe', 'pipe', 'pipe'] }), timeoutMs = 5000 } = {}) {
  let active, sequence = 0, closed = false;
  function stop(session, error = new Error('Mac 屏幕唤醒服务已关闭')) {
    if (session.closed) return;
    session.closed = true;
    if (active === session) active = undefined;
    session.lines.close();
    session.child.stdin.destroy();
    session.child.kill();
    for (const pending of session.pending.values()) {
      clearTimeout(pending.timer); pending.reject(error);
    }
    session.pending.clear();
  }
  function worker() {
    if (active) return active;
    const child = spawnWorker();
    const session = { child, pending: new Map(), lines: createInterface({ input: child.stdout }), closed: false };
    active = session;
    child.stdin.on('error', error => stop(session, error));
    child.stderr.resume();
    child.on('error', error => stop(session, error));
    child.on('exit', () => stop(session));
    session.lines.on('line', line => {
      if (line.length > 4096) return stop(session, new Error('Mac 屏幕唤醒响应无效'));
      let reply;
      try { reply = JSON.parse(line); } catch { return stop(session, new Error('Mac 屏幕唤醒响应无效')); }
      const pending = session.pending.get(reply.id);
      if (!pending) return;
      session.pending.delete(reply.id); clearTimeout(pending.timer);
      if (reply.ok === true) pending.resolve();
      else pending.reject(new Error(reply.error || 'Mac 屏幕唤醒失败'));
    });
    return session;
  }
  return {
    wake() {
      if (closed) return Promise.reject(new Error('Mac 屏幕唤醒服务已关闭'));
      let session;
      try { session = worker(); } catch (error) { return Promise.reject(error); }
      return new Promise((resolve, reject) => {
        const id = ++sequence;
        const timer = setTimeout(() => stop(session, new Error('Mac 屏幕唤醒响应超时')), timeoutMs);
        session.pending.set(id, { resolve, reject, timer });
        session.child.stdin.write(JSON.stringify({ id }) + '\n', error => { if (error) stop(session, error); });
      });
    },
    close() { closed = true; if (active) stop(active); },
  };
}
