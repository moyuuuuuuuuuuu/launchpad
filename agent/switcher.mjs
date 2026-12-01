import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { powershellArguments } from "./windows-shell.mjs";
const here = path.dirname(fileURLToPath(import.meta.url));
export function createSwitcher({ spawnWorker, leaseMs = 8000, rpcTimeoutMs = 4500, startupTimeoutMs = 10000 } = {}) {
  let active = null,
    sequence = 0;
  async function worker() {
    if (spawnWorker) return spawnWorker();
    if (process.platform === "darwin")
      return spawn(path.join(here, "native/mac-control"), ["switcher"], {
        stdio: ["pipe", "pipe", "pipe"],
      });
    if (process.platform === "win32")
      return spawn(
        "powershell.exe",
        powershellArguments(
          await readFile(path.join(here, "switcher-windows.ps1"), "utf8"),
        ),
        { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
      );
    throw new Error("当前系统不支持应用切换");
  }
  function rpc(session, command, delta) {
    return new Promise((resolve, reject) => {
      if (session.closed) return reject(new Error("切换会话已经结束"));
      const id = ++sequence,
        timer = setTimeout(() => {
          session.pending.delete(id);
          reject(new Error("应用切换响应超时"));
          session.child.stdin.end();
        }, command === 'begin' ? startupTimeoutMs : rpcTimeoutMs);
      session.pending.set(id, { resolve, reject, timer });
      session.child.stdin.write(
        JSON.stringify({ id, command, delta }) + "\n",
        (error) => {
          if (error) {
            clearTimeout(timer);
            session.pending.delete(id);
            reject(error);
          }
        },
      );
    });
  }
  function refresh(session) {
    clearTimeout(session.timer);
    session.timer = setTimeout(() => {
      void end(session, "cancel").catch(() => {});
    }, leaseMs);
    session.timer.unref();
  }
  async function end(session, command) {
    if (session.ending) return session.ending;
    clearTimeout(session.timer);
    session.ending = session.queue
      .catch(() => {})
      .then(() => rpc(session, command))
      .finally(() => {
        session.child.stdin.end();
        if (active === session) active = null;
      });
    return session.ending;
  }
  function attach(session) {
    let buffer = "";
    session.child.stdin.on("error", () => {});
    session.child.stderr.on("data", () => {});
    session.child.stdout.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      if (buffer.length > 16384) {
        session.child.stdin.end();
        return;
      }
      let newline;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        let reply;
        try {
          reply = JSON.parse(line);
        } catch {
          continue;
        }
        const pending = session.pending.get(reply.id);
        if (!pending) continue;
        clearTimeout(pending.timer);
        session.pending.delete(reply.id);
        reply.error
          ? pending.reject(new Error(reply.error))
          : pending.resolve({ ok: true });
      }
    });
    const closed = () => {
      session.closed = true;
      clearTimeout(session.timer);
      for (const pending of session.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(
          new Error("切换会话已关闭，请确认辅助功能权限和电脑解锁状态"),
        );
      }
      session.pending.clear();
      if (active === session) active = null;
    };
    session.child.on("error", closed);
    session.child.on("exit", closed);
  }
  return {
    async begin(owner) {
      if (active) throw new Error("另一台设备正在切换应用");
      const session = {
        id: randomBytes(16).toString("hex"),
        owner,
        pending: new Map(),
        queue: Promise.resolve(),
        closed: false,
        last: 0,
      };
      active = session;
      try {
        session.child = await worker();
        attach(session);
        await rpc(session, "begin");
        refresh(session);
        return { session: session.id, sequence: 0 };
      } catch (error) {
        session.child?.stdin.end();
        if (active === session) active = null;
        throw error;
      }
    },
    command(owner, input) {
      const s = active;
      if (!s || s.owner !== owner || s.id !== input.session || s.ending)
        throw new Error("切换会话已失效，请重新按住滑动区");
      if (!["step", "ping", "commit", "cancel"].includes(input.command))
        throw new Error("切换命令无效");
      if (
        input.command === "step" &&
        (!Number.isInteger(input.delta) ||
          Math.abs(input.delta) > 5 ||
          input.delta === 0)
      )
        throw new Error("切换步数无效");
      refresh(s);
      if (["commit", "cancel"].includes(input.command))
        return end(s, input.command);
      if (!Number.isSafeInteger(input.sequence) || input.sequence < 1)
        throw new Error("切换序号无效");
      if (input.sequence <= s.last) return { ok: true, sequence: s.last };
      if (input.sequence !== s.last + 1)
        throw new Error("切换顺序不一致，请重新开始");
      s.last = input.sequence;
      s.queue = s.queue.then(() => rpc(s, input.command, input.delta));
      return s.queue.then(() => ({ ok: true, sequence: s.last }));
    },
    close() {
      if (active?.child) active.child.stdin.end();
      active = null;
    },
  };
}
