// One listener and one data-directory writer across login/logoff/crash. A lease
// never overrides the OS-backed data lock; stale owners cannot split the data.
export function createServiceCoordinator({ startPresence, now = () => performance.now(), leaseMs = 10000 } = {}) {
  let presence, lease, closing = false, queue = Promise.resolve(), error = '';
  const serial = fn => { const next = queue.catch(() => {}).then(fn); queue = next; return next; };
  const stopPresence = async () => { if (presence) { const previous = presence; presence = null; await previous.close(); } };
  const snapshot = () => ({ mode: presence ? 'pre-login' : lease ? 'desktop' : 'waiting', error });
  return {
    snapshot,
    tick() { return serial(async () => {
      if (closing) return;
      if (lease && now() - lease.seen < leaseMs) return;
      lease = null;
      if (!presence) try { presence = await startPresence(); error = ''; }
      catch (failure) { error = ['ELAUNCHPADINUSE', 'EADDRINUSE'].includes(failure.code) ? '等待桌面控制端释放连接' : String(failure.message).slice(0, 240); }
    }); },
    dispatch(input) { return serial(async () => {
      if (closing) throw new Error('后台服务正在停止');
      const validLease = typeof input.leaseId === 'string' && /^[a-f0-9]{32}$/.test(input.leaseId);
      if (input.op === 'status') return snapshot();
      if (!validLease) throw new Error('桌面会话编号无效');
      if (input.op === 'claim') {
        if (!Number.isSafeInteger(input.pid) || input.pid < 1) throw new Error('桌面进程编号无效');
        if (lease && lease.id !== input.leaseId && now() - lease.seen < leaseMs) throw Object.assign(new Error('另一个桌面会话正在使用控制端'), { code: 'SESSION_BUSY' });
        await stopPresence();
        lease = { id: input.leaseId, pid: input.pid, seen: now() }; error = '';
        return snapshot();
      }
      if (!lease || lease.id !== input.leaseId) throw Object.assign(new Error('桌面会话已失效，请重新连接后台服务'), { code: 'LEASE_EXPIRED' });
      if (input.op === 'heartbeat') { lease.seen = now(); return snapshot(); }
      if (input.op === 'release') { lease = null; return snapshot(); }
      throw new Error('不支持的后台服务操作');
    }); },
    close() { return serial(async () => { closing = true; lease = null; await stopPresence(); }); },
  };
}
