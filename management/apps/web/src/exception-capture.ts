import type { App } from 'vue';
import type { Router } from 'vue-router';

// 仅基座自己的页面采集，不作为业务前台或各语言客户端分发。
export function installExceptionCapture(app: App, router: Router) {
  const queue: { body: { event_id: string; occurred_at: string; kind: string; module?: string }; attempts: number }[] = [];
  let active = false;
  const id = () => globalThis.crypto?.randomUUID?.() ?? 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.floor(Math.random() * 16); return (c === 'x' ? r : r & 3 | 8).toString(16); });
  async function drain() {
    if (active || !queue.length) return; active = true;
    const item = queue[0];
    try {
      const response = await fetch('/api/exceptions/browser', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Admin-Request': '1' }, body: JSON.stringify(item.body), signal: AbortSignal.timeout(3000) });
      if (response.ok || response.status >= 400 && response.status < 500 && response.status !== 429 || ++item.attempts >= 4) queue.shift();
    } catch { if (++item.attempts >= 4) queue.shift(); }
    finally { active = false; if (queue.length) setTimeout(() => void drain(), queue[0] === item ? 30000 : 0); }
  }
  function capture(kind: string, raw?: string) {
    let module: string | undefined;
    if (raw) { try { const path = new URL(raw, location.origin).pathname.replace(/^\//, ''); if (/^assets\/[\w.-]+\.(?:js|css)$/.test(path)) module = path; } catch { /* 不收集任意URL */ } }
    if (queue.length >= 20) return;
    queue.push({ body: { event_id: id(), occurred_at: new Date().toISOString(), kind, ...(module ? { module } : {}) }, attempts: 0 }); void drain();
  }
  window.addEventListener('error', event => {
    const target = event.target;
    if (target instanceof HTMLScriptElement) capture('resource', target.src);
    else if (target instanceof HTMLLinkElement && target.rel === 'stylesheet') capture('resource', target.href);
    else if (event instanceof ErrorEvent) capture('script', event.filename);
  }, true);
  window.addEventListener('unhandledrejection', () => capture('promise'));
  app.config.errorHandler = () => capture('vue');
  router.onError(() => capture('router'));
}
