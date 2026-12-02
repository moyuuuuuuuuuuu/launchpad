window.createLaunchpadRunningApps = function (context) {
  'use strict';
  const { root, api, device, devices, isDemo, state, save, icon, icons, toast, showView, selectDevice, touch } = context;
  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const button = (label, cls, fn, symbol) => {
    const node = el('button', cls); node.type = 'button';
    if (symbol) node.append(icon(symbol));
    if (label) node.append(el('span', 'lp-running-button-label', label));
    node.addEventListener('click', fn); return node;
  };
  let apps = [], selected = '', hostId = '', epoch = 0, loading = false, failure = '', active = false, timer;
  let lastFocus, focusAfterLoad = false;
  const busy = new Set(), pending = new Set(), demoApps = new Map();
  const entry = button('运行中应用', 'lp-running-entry', () => showView('running'), 'layers');
  root.querySelector('.lp-app-sectiontitle').append(entry);
  const page = el('section', 'lp-page lp-runningview'); page.hidden = true;
  page.setAttribute('aria-labelledby', 'lp-running-title');
  const back = button('', 'lp-back lp-running-back', () => showView('home'), 'chevron-left');
  back.setAttribute('aria-label', '返回启动台');
  const heading = el('div', 'lp-running-heading');
  const titleWrap = el('div');
  const titleLine = el('div', 'lp-running-titleline');
  const title = el('h1', '', '运行中应用'); title.id = 'lp-running-title'; title.tabIndex = -1;
  const count = el('span', 'lp-running-count'); titleLine.append(title, count);
  titleWrap.append(titleLine);
  const controls = el('div', 'lp-running-controls');
  const host = el('select', 'lp-running-host'); host.setAttribute('aria-label', '选择要查看的电脑');
  host.addEventListener('change', () => selectDevice(host.value));
  const refreshButton = button('', 'lp-localbutton lp-running-refresh', () => refresh(true), 'rotate-cw');
  refreshButton.setAttribute('aria-label', '刷新运行中应用');
  controls.append(host, refreshButton); heading.append(back, titleWrap, controls);
  const toolbar = el('div', 'lp-running-toolbar');
  const hint = el('p', 'lp-running-hint', '↑ 退出　↓ 最小化　· 点击切换');
  const layouts = el('div', 'lp-running-layouts'); layouts.setAttribute('role', 'group'); layouts.setAttribute('aria-label', '应用展示方式');
  for (const [mode, name, symbol] of [['stack', '层叠', 'layers'], ['grid', '平铺', 'layout-grid']]) {
    const b = button(name, '', () => { state.runningAppsLayout = mode; save(); renderCards(); }, symbol);
    b.dataset.layout = mode; layouts.append(b);
  }
  toolbar.append(hint, layouts);
  const message = el('div', 'lp-running-message'); message.setAttribute('role', 'status'); message.setAttribute('aria-live', 'polite');
  const stage = el('div', 'lp-running-stage');
  const rail = el('div', 'lp-running-rail'); rail.setAttribute('aria-label', '已开启的应用');
  const empty = el('div', 'lp-running-empty'); empty.hidden = true;
  stage.append(rail, empty);
  const bottom = el('div', 'lp-running-bottom');
  const position = el('span', 'lp-running-position');
  const arrows = el('div', 'lp-running-arrows');
  const previous = button('', 'lp-iconbtn', () => step(-1), 'chevron-left'); previous.setAttribute('aria-label', '上一个应用');
  const next = button('', 'lp-iconbtn', () => step(1), 'chevron-right'); next.setAttribute('aria-label', '下一个应用');
  arrows.append(previous, next); bottom.append(position, arrows);
  const note = el('p', 'lp-running-note', '退出时如需保存，请在电脑上完成确认。');
  page.append(heading, toolbar, message, stage, bottom, note);
  root.querySelector('.lp-foot').before(page);
  const mode = () => state.runningAppsLayout === 'grid' ? 'grid' : 'stack';
  function renderHint() { hint.textContent = mode() === 'stack' ? '← → 浏览　↑ 退出　↓ 最小化' : '← 退出　→ 最小化　· 点击切换'; }
  const stillHere = (d, version) => active && hostId === d.id && device()?.id === d.id && version === epoch;
  function errorText(error) {
    return /接口不存在|未知操作|更新电脑控制端/.test(error.message) ? '此电脑控制端暂不支持，请更新后重试。' : error.message;
  }
  function demoSnapshot(d) {
    if (!demoApps.has(d.id)) {
      const names = d.apps?.length ? d.apps : [{ name: 'Safari', icon: 'globe' }, { name: '备忘录', icon: 'notebook-pen' }, { name: '音乐', icon: 'music-2' }, { name: '终端', icon: 'terminal' }];
      demoApps.set(d.id, names.map((app, i) => ({ id: 'demo-' + i, name: app.name, symbol: app.icon || 'app-window', active: i === 0, minimized: false, canMinimize: true, canQuit: true })));
    }
    return demoApps.get(d.id).map(app => ({ ...app }));
  }
  function appArt(app, cls) {
    const art = el('span', cls);
    if (app.iconData && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(app.iconData)) {
      const image = el('img'); image.src = app.iconData; image.alt = ''; image.draggable = false;
      image.addEventListener('error', () => art.replaceChildren(icon(app.symbol || 'app-window')), { once: true });
      art.append(image);
    } else art.append(icon(app.symbol || 'app-window'));
    return art;
  }
  function updateSelection(scroll = false) {
    const index = Math.max(0, apps.findIndex(app => app.id === selected));
    if (apps[index]) selected = apps[index].id;
    [...rail.children].forEach((card, i) => {
      const distance = Math.abs(i - index);
      card.dataset.selected = String(i === index);
      card.style.setProperty('--task-depth', Math.min(distance, 3));
      card.style.zIndex = String(apps.length - distance);
    });
    position.textContent = apps.length ? String(index + 1).padStart(2, '0') + ' / ' + String(apps.length).padStart(2, '0') : '';
    previous.disabled = index <= 0; next.disabled = index >= apps.length - 1;
    if (scroll && mode() === 'stack') rail.children[index]?.scrollIntoView?.({ behavior: state.motion === false ? 'instant' : 'smooth', block: 'nearest', inline: 'center' });
  }
  function step(delta) {
    touch(); const i = Math.max(0, apps.findIndex(app => app.id === selected));
    selected = apps[Math.max(0, Math.min(apps.length - 1, i + delta))]?.id || ''; updateSelection(true);
    rail.querySelector('[data-selected="true"] .lp-task-open')?.focus({ preventScroll: true });
  }
  function renderCards() {
    cancelPan();
    page.dataset.layout = mode();
    renderHint();
    layouts.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.layout === mode())));
    const focused = document.activeElement?.closest('.lp-task-card');
    const focusedId = focused?.dataset.appId;
    const focusedAction = document.activeElement?.classList.contains('lp-task-close') ? '.lp-task-close' : document.activeElement?.classList.contains('lp-task-minimize') ? '.lp-task-minimize' : '.lp-task-open';
    rail.replaceChildren();
    apps.forEach((app, i) => {
      const card = el('article', 'lp-task-card'); card.dataset.appId = app.id;
      card.dataset.pending = String(pending.has(app.id)); card.dataset.active = String(app.active);
      card.dataset.minimized = String(!!app.minimized);
      card.setAttribute('aria-label', app.name + (app.minimized ? '，已最小化' : app.active ? '，当前应用' : ''));
      card.style.setProperty('--task-tone', String((i * 47 + 155) % 360));
      const head = el('div', 'lp-task-head');
      const name = el('strong', '', app.name);
      const close = button('', 'lp-task-close', () => act(app, 'quit'), 'x'); close.setAttribute('aria-label', '退出 ' + app.name);
      close.disabled = !app.canQuit || busy.size > 0;
      close.title = app.canQuit ? '退出应用' : '请在电脑上退出此应用';
      const minimize = button('', 'lp-task-minimize', () => act(app, 'minimize'), 'minus');
      minimize.setAttribute('aria-label', '最小化 ' + app.name);
      minimize.title = app.minimized ? '已最小化' : app.minimizeReason || '最小化应用';
      minimize.disabled = app.canMinimize !== true || !!app.minimized || busy.size > 0;
      head.append(appArt(app, 'lp-task-small-art'), name, minimize, close);
      const open = button('', 'lp-task-open', () => { if (!card._suppressClick) act(app, 'activate'); });
      open.disabled = busy.size > 0; open.setAttribute('aria-label', (app.minimized ? '恢复 ' : '切换到 ') + app.name);
      const surface = el('span', 'lp-task-surface');
      const status = el('span', 'lp-task-status', pending.has(app.id) ? '等待退出确认' : app.minimized ? '已最小化' : app.active ? '当前应用' : '后台运行');
      const appName = el('strong', 'lp-task-appname', app.name);
      surface.append(status, appArt(app, 'lp-task-art'), appName);
      const footer = el('span', 'lp-task-footer', busy.has(app.id) ? '正在处理…' : pending.has(app.id) ? '请在电脑上检查保存提示' : app.minimized ? '恢复到前台' : '切换到应用');
      footer.append(icon('arrow-up-right')); open.append(surface, footer);
      const handle = el('span', 'lp-task-handle'); handle.setAttribute('aria-hidden', 'true');
      card.append(head, open, handle); attachGesture(card, open, app); rail.append(card);
    });
    updateSelection();
    if (focusedId) rail.querySelector(`[data-app-id="${CSS.escape(focusedId)}"] ${focusedAction}`)?.focus({ preventScroll: true });
    else if (focused) back.focus({ preventScroll: true });
    count.textContent = loading && !apps.length ? '读取中' : apps.length + ' 个应用';
    message.textContent = failure;
    message.dataset.error = String(!!failure); message.hidden = !message.textContent;
    rail.hidden = apps.length === 0;
    empty.hidden = apps.length > 0;
    empty.replaceChildren(icon(loading ? 'loader-circle' : failure ? 'wifi-off' : 'layers'));
    empty.append(el('h2', '', loading ? '正在获取已开启的应用' : failure ? '暂时无法读取应用' : '现在，一切都收好了'), el('p', '', loading ? '正在连接 ' + (device()?.name || '电脑') + '…' : failure ? '检查电脑连接后，点击刷新重试。' : '电脑上开启应用后，会显示在这里。'));
    bottom.hidden = !apps.length || mode() === 'grid';
    note.hidden = !apps.length;
    note.textContent = isDemo() ? '演示模式 · 不影响实际应用' : '退出时如需保存，请在电脑上完成确认。';
    refreshButton.disabled = loading;
    icons();
  }
  async function refresh(manual = false) {
    if (context.isSleeping?.()) return;
    const d = device();
    if (!active || !d || loading || busy.size || pan?.active || rail.querySelector('.lp-task-dragging')) return;
    const version = epoch; loading = true;
    if (manual || !apps.length) renderCards();
    try {
      const data = isDemo() ? { apps: demoSnapshot(d) } : await api('running-apps', 'GET', undefined, d);
      if (!stillHere(d, version)) return;
      if (!Array.isArray(data.apps)) throw new Error('电脑返回的应用列表无效，请更新控制端');
      const updated = data.apps.filter(app => typeof app.id === 'string' && typeof app.name === 'string');
      const changed = JSON.stringify(updated) !== JSON.stringify(apps) || !!failure;
      apps = updated; failure = '';
      for (const id of pending) if (!apps.some(app => app.id === id)) pending.delete(id);
      loading = false;
      if (changed || manual || !apps.length || focusAfterLoad) renderCards();
    } catch (error) {
      if (!stillHere(d, version)) return;
      // Do not leave actionable stale cards on a failed connection.
      apps = []; failure = errorText(error); loading = false; renderCards();
    } finally {
      if (stillHere(d, version)) { loading = false; refreshButton.disabled = false; if (focusAfterLoad) { title.focus({ preventScroll: true }); focusAfterLoad = false; } }
    }
  }
  async function act(app, action) {
    const d = device();
    if (!active || !d || busy.size || (action === 'quit' && !app.canQuit)) return;
    if (action === 'minimize' && app.minimized) return toast(app.name + ' 已最小化', 'info');
    if (action === 'minimize' && app.canMinimize !== true) return toast(app.minimizeReason || '此应用当前没有可最小化的窗口', 'info');
    const version = ++epoch; loading = false;
    touch(); busy.add(app.id); renderCards();
    try {
      let result;
      if (isDemo()) {
        if (action === 'quit') demoApps.set(d.id, demoSnapshot(d).filter(item => item.id !== app.id));
        else if (action === 'minimize') demoApps.set(d.id, demoSnapshot(d).map(item => item.id === app.id ? { ...item, active: false, minimized: true } : item));
        else demoApps.set(d.id, demoSnapshot(d).map(item => ({ ...item, active: item.id === app.id, minimized: item.id === app.id ? false : item.minimized })));
        result = { status: {quit:'exited', minimize:'minimized', activate:'activated'}[action] };
      } else result = await api('running-apps/action', 'POST', { appId: app.id, action }, d);
      if (!stillHere(d, version)) return;
      if (action === 'quit') {
        if (result.status === 'exited') { apps = apps.filter(item => item.id !== app.id); pending.delete(app.id); toast('已退出 ' + app.name); }
        else if (result.status === 'pending') { pending.add(app.id); toast('退出请求已发送，' + app.name + ' 仍在运行，请检查保存提示或后台状态', 'info'); }
        else throw new Error('未能确认应用退出，请刷新检查');
      } else if (action === 'minimize') {
        if (result.status !== 'minimized') throw new Error('未能确认最小化，请在电脑上检查');
        apps = apps.map(item => item.id === app.id ? { ...item, active: false, minimized: true } : item);
        toast('已最小化 ' + app.name);
      } else {
        if (result.status !== 'activated') throw new Error('未能切换到应用，请在电脑上检查');
        apps = apps.map(item => ({ ...item, active: item.id === app.id, minimized: item.id === app.id ? false : item.minimized })); selected = app.id; toast('已切换到 ' + app.name);
      }
    } catch (error) { if (stillHere(d, version)) toast(errorText(error), 'error'); }
    finally {
      if (stillHere(d, version)) { busy.delete(app.id); renderCards(); void refresh(); }
    }
  }
  function attachGesture(card, surface, app) {
    let drag;
    const status = card.querySelector('.lp-task-status'), originalStatus = status.textContent;
    const reset = () => { drag = null; card.classList.remove('lp-task-dragging'); card.style.removeProperty('--task-lift'); card.style.removeProperty('--task-shift'); card.style.removeProperty('--task-opacity'); delete card.dataset.gesture; status.textContent = originalStatus; };
    surface.addEventListener('pointerdown', e => {
      if (e.isPrimary === false || (e.button !== undefined && e.button !== 0) || busy.size) return;
      card._suppressClick = false;
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, started: performance.now(), lift: 0, recognized: false, horizontal: mode() === 'grid' };
    });
    surface.addEventListener('pointermove', e => {
      if (!drag || drag.id !== e.pointerId) return;
      const travel = drag.horizontal ? drag.x - e.clientX : drag.y - e.clientY;
      const cross = drag.horizontal ? e.clientY - drag.y : e.clientX - drag.x;
      if (!drag.recognized && Math.abs(cross) > 12 && Math.abs(cross) > Math.abs(travel)) { card._suppressClick = true; reset(); return; }
      if (!drag.recognized && Math.abs(travel) > 10 && Math.abs(travel) > Math.abs(cross) * 1.2) {
        drag.recognized = true; card._suppressClick = true;
        surface.setPointerCapture?.(e.pointerId); card.classList.add('lp-task-dragging');
      }
      if (!drag.recognized) return;
      e.preventDefault();
      drag.lift = travel > 0 ? (app.canQuit ? travel : 0) : travel;
      card.style.setProperty(drag.horizontal ? '--task-shift' : '--task-lift', -drag.lift + 'px');
      card.style.setProperty('--task-opacity', String(Math.max(.3, 1 - Math.abs(drag.lift) / 360)));
      card.dataset.gesture = drag.lift < 0 ? 'minimize' : 'quit';
      if (drag.lift) status.textContent = drag.lift < 0 ? (drag.horizontal ? '→ 松开最小化' : '↓ 松开最小化') : (drag.horizontal ? '← 松开退出' : '↑ 松开退出');
      touch();
    });
    surface.addEventListener('pointerup', e => {
      if (!drag || drag.id !== e.pointerId) return;
      const box = card.getBoundingClientRect();
      const threshold = drag.horizontal ? Math.min(95, Math.max(56, box.width * .26)) : Math.min(110, Math.max(72, box.height * .26));
      const travel = Math.abs(drag.lift);
      const action = drag.lift < 0 ? 'minimize' : 'quit';
      const commit = drag.recognized && (travel >= threshold || (travel > 36 && travel / Math.max(1, performance.now() - drag.started) > .7));
      reset(); if (surface.hasPointerCapture?.(e.pointerId)) surface.releasePointerCapture(e.pointerId);
      if (commit) void act(app, action);
    });
    surface.addEventListener('pointercancel', reset);
    surface.addEventListener('lostpointercapture', e => { if (e.target === surface) reset(); });
    surface.addEventListener('click', e => { if (card._suppressClick) { e.preventDefault(); e.stopImmediatePropagation(); card._suppressClick = false; } }, true);
  }
  let scrollFrame, pan = null, suppressClickUntil = 0;
  function cancelPan() {
    const pointer = pan?.id; pan = null;
    rail.classList.remove('lp-task-panning');
    if (pointer !== undefined && rail.hasPointerCapture?.(pointer)) rail.releasePointerCapture(pointer);
  }
  rail.addEventListener('pointerdown', e => {
    if (mode() !== 'stack' || e.isPrimary === false || (e.button !== undefined && e.button !== 0) || busy.size || e.target.closest('.lp-task-close,.lp-task-minimize')) return;
    pan = { id: e.pointerId, x: e.clientX, y: e.clientY, scroll: rail.scrollLeft, index: Math.max(0, apps.findIndex(app => app.id === selected)), start: performance.now(), active: false };
  });
  rail.addEventListener('pointermove', e => {
    if (!pan || pan.id !== e.pointerId) return;
    const dx = e.clientX - pan.x, dy = e.clientY - pan.y;
    if (!pan.active && Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { cancelPan(); return; }
    if (!pan.active && Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      pan.active = true; rail.classList.add('lp-task-panning');
      rail.setPointerCapture?.(e.pointerId);
    }
    if (!pan.active) return;
    e.preventDefault(); suppressClickUntil = performance.now() + 400;
    rail.scrollLeft = pan.scroll - dx; touch();
  });
  rail.addEventListener('pointerup', e => {
    if (!pan || pan.id !== e.pointerId) return;
    if (!pan.active) { cancelPan(); return; }
    const dx = e.clientX - pan.x, velocity = Math.abs(dx) / Math.max(1, performance.now() - pan.start);
    const center = rail.getBoundingClientRect().left + rail.clientWidth / 2;
    let index = pan.index, distance = Infinity;
    [...rail.children].forEach((card, i) => { const box = card.getBoundingClientRect(), delta = Math.abs(box.left + box.width / 2 - center); if (delta < distance) { index = i; distance = delta; } });
    // A short flick still advances one card; a slow drag lands on the nearest card.
    if (index === pan.index && Math.abs(dx) > 30 && velocity > .4) index = Math.max(0, Math.min(apps.length - 1, pan.index + (dx < 0 ? 1 : -1)));
    suppressClickUntil = performance.now() + 400;
    cancelPan(); selected = apps[index]?.id || ''; updateSelection(true);
  });
  rail.addEventListener('pointercancel', cancelPan);
  rail.addEventListener('lostpointercapture', e => { if (e.target === rail) cancelPan(); });
  rail.addEventListener('click', e => {
    if (e.detail !== 0 && performance.now() < suppressClickUntil) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
  rail.addEventListener('scroll', () => {
    if (mode() !== 'stack') return;
    cancelAnimationFrame(scrollFrame); scrollFrame = requestAnimationFrame(() => {
      const center = rail.getBoundingClientRect().left + rail.clientWidth / 2;
      let nearest, distance = Infinity;
      [...rail.children].forEach(card => { const box = card.getBoundingClientRect(), delta = Math.abs(box.left + box.width / 2 - center); if (delta < distance) { distance = delta; nearest = card; } });
      if (nearest) { selected = nearest.dataset.appId; updateSelection(); }
    });
  }, { passive: true });
  page.addEventListener('keydown', e => {
    if (e.target.matches('select')) return;
    if (e.key === 'Escape') { e.preventDefault(); showView('home'); }
    if (mode() === 'stack' && ['ArrowLeft', 'ArrowRight'].includes(e.key)) { e.preventDefault(); step(e.key === 'ArrowLeft' ? -1 : 1); }
  });
  function update() {
    entry.disabled = !device();
    if (!active) return;
    host.replaceChildren(...devices().map(d => { const option = el('option', '', d.name); option.value = d.id; return option; }));
    host.value = device()?.id || '';
    if (hostId !== device()?.id) {
      epoch++; hostId = device()?.id || ''; apps = []; busy.clear(); pending.clear(); failure = ''; loading = false; selected = '';
      renderCards(); void refresh();
    }
  }
  function show() {
    lastFocus = document.activeElement; active = true; focusAfterLoad = true; page.hidden = false;
    update(); if (!loading) void refresh(true);
    if (context.power) { timer?.dispose(); timer = context.power.schedule(5000, () => document.hidden ? undefined : refresh()); }
    else { clearInterval(timer); timer = setInterval(() => { if (document.visibilityState !== 'hidden') void refresh(); }, 5000); }
  }
  function hide() {
    if (!active) return;
    active = false; epoch++; loading = false; busy.clear(); if (context.power) timer?.dispose(); else clearInterval(timer); cancelAnimationFrame(scrollFrame); page.hidden = true;
    cancelPan();
    if (page.contains(document.activeElement)) lastFocus?.focus({ preventScroll: true });
  }
  return { show, hide, update, setLayout(layout) { if (['stack', 'grid'].includes(layout)) { state.runningAppsLayout = layout; renderCards(); } } };
};
