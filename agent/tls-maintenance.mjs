import { X509Certificate } from 'node:crypto';
import { verifyPinnedCertificate } from './tls-identity.mjs';

export const TLS_CHECK_INTERVAL = 60 * 60 * 1000;
export const TLS_RETRY_INTERVAL = 60 * 1000;

/** Owns one listener's maintenance, under the agent's existing data-directory lock. */
export function createTlsMaintenance({ initial, hostId, load, install, changed, now = Date.now, elapsed = () => performance.now(), schedule = setTimeout, cancel = clearTimeout }) {
  const trusted = new X509Certificate(initial.public.certificate).publicKey;
  let current = initial, from, until, active = false, closed = false, timer, pending, pendingRepair = false;
  let lastWall = now(), lastAttempt = -Infinity, error = '', generation = 0;
  function dates() { const cert = new X509Certificate(current.public.certificate); from = Date.parse(cert.validFrom); until = Date.parse(cert.validTo); }
  dates();
  function status() {
    const at = now(), valid = Number.isFinite(at) && at >= from && at < until;
    return { certificateValid: valid, renewalError: error || (valid ? '' : '电脑安全证书尚未生效或已过期，请检查系统时间并重试更新'), checking: !!pending };
  }
  function arm() {
    cancel(timer); timer = undefined; const ticket=++generation;
    if (active && !closed) {
      timer = schedule(() => { if(ticket!==generation||closed||!active)return; timer = undefined; void check().catch(() => {}); }, error ? TLS_RETRY_INTERVAL : TLS_CHECK_INTERVAL);
      timer?.unref?.();
    }
  }
  function check({repairClock=false}={}) {
    if (closed) return Promise.reject(new Error('安全证书维护已关闭'));
    if (pending) return repairClock===true&&!pendingRepair ? pending.catch(()=>{}).then(()=>check({repairClock:true})) : pending;
    if (!active) return Promise.resolve(status());
    lastWall = now(); lastAttempt = elapsed();pendingRepair=repairClock===true;
    const operation = (async () => {
      // Defer loading until pending is assigned, including synchronous adapters.
      await Promise.resolve();
      try {
        const next = await load({repairClock:pendingRepair});
        if (closed) return status();
        const metadata = verifyPinnedCertificate(next.public.certificate, trusted, { hostId, now: now() });
        if (next.options.cert !== next.public.certificate) throw new Error('证书安装内容与身份不一致');
        const replaced = next.public.certificate !== current.public.certificate;
        if (replaced) {
          install(next.options);
          current = { ...next, public: { ...metadata, certificate: next.public.certificate } }; dates();
        }
        error = '';
        if (replaced) { try { changed?.(current); } catch {} }
        return {...status(),checking:false};
      } catch (failure) {
        error = '电脑安全证书更新失败，请检查系统时间、控制端存储并重试；不会改用 HTTP';
        throw failure;
      } finally {
        if (pending === operation) pending = undefined;
        arm();
      }
    })();
    pending = operation; return operation;
  }
  function observe() {
    if (!active || closed || pending || elapsed() - lastAttempt < TLS_RETRY_INTERVAL) return;
    const at = now();
    if (!status().certificateValid || at < lastWall || at - lastWall >= TLS_CHECK_INTERVAL) void check().catch(() => {});
  }
  return {
    get current() { return current; }, status, observe, check,
    start() { if (!closed && !active) { active = true; arm(); } },
    async close() { closed = true; active = false; generation++; cancel(timer); timer = undefined; await pending?.catch(() => {}); }
  };
}
