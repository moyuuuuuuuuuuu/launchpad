// The screensaver keeps the display on; only idle communication backs off.
window.createLaunchpadPowerPolicy = function ({ now = () => Date.now() } = {}) {
  const minute = 60000, hour = 60 * minute;
  let sleepSince = null, transferActive = false;
  const listeners = new Set();
  function interval(normal) {
    if (sleepSince === null || transferActive) return normal;
    const elapsed = Math.max(0, now() - sleepSince);
    return elapsed < 30 * minute ? normal : elapsed < 3 * hour ? hour : 3 * hour;
  }
  function notify(immediate, followUp = true) { for (const listener of listeners) listener(immediate, followUp); }
  return {
    interval,
    get throttled() { return interval(3000) > 3000; },
    setScreensaver(active) {
      if (active === (sleepSince !== null)) return;
      sleepSince = active ? now() : null;
      notify(!active);
    },
    setTransferActive(active) {
      active = !!active;
      if (active === transferActive) return;
      transferActive = active;
      notify(active, false);
    },
    schedule(normal, check, { initialDelay = normal } = {}) {
      let timer, lastCheck = now() - normal + initialDelay;
      let paused = false, disposed = false, running = false, pending = false;
      function delay() {
        if (lastCheck === null) return 0;
        const current = now();
        let wait = Math.max(0, lastCheck + interval(normal) - current);
        // Re-evaluate at each tier boundary without sending an extra request.
        if (sleepSince !== null && !transferActive) {
          for (const boundary of [sleepSince + 30 * minute, sleepSince + 3 * hour]) {
            if (boundary > current) wait = Math.min(wait, boundary - current);
          }
        }
        return wait;
      }
      function arm() {
        clearTimeout(timer);
        if (!paused && !disposed && !running) timer = setTimeout(run, delay());
      }
      async function run() {
        if (paused || disposed || running) return;
        if (delay() > 0) { arm(); return; }
        running = true; pending = false; lastCheck = now();
        try { await check(); }
        finally {
          running = false;
          // A wake during an outstanding request schedules one fresh check.
          if (pending) lastCheck = null;
          else lastCheck = now();
          arm();
        }
      }
      function changed(immediate, followUp = true) {
        if (immediate) { lastCheck = null; if (running && followUp) pending = true; }
        arm();
      }
      listeners.add(changed); arm();
      return {
        trigger() { changed(true); },
        pause() { paused = true; clearTimeout(timer); },
        resume() { paused = false; changed(true); },
        dispose() { disposed = true; clearTimeout(timer); listeners.delete(changed); },
      };
    },
  };
};
