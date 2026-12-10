(() => {
  'use strict';
  const root = document.getElementById('lp-dark');
  const $ = selector => root.querySelector(selector);
  const $$ = selector => [...root.querySelectorAll(selector)];
  const native = window.LaunchpadNative;
  const power = window.createLaunchpadPowerPolicy();
  let statusTask, suspended = document.hidden;
  const defaults = { devices: [], selected: 0, theme: 'dark', lightStart: '07:00', darkStart: '19:00', backgroundShade: 45, backgroundMask: 'soft', saverStyle: 'breath', saverClock: true, saverCaption: '', direction: 'auto', idle: 300, awake: true, dim: 12, switcherPosition: 'bottom', particles: true, background: 'meteor', intensity: 55, surface: 'liquid', autoConnect: true, autoDiscover: true, sound: false, compact: false, accent: 'purple', motion: !matchMedia('(prefers-reduced-motion: reduce)').matches };
  const bgNames = { meteor: '流星雨', aurora: '极光帷幕', prism: '液态棱镜', orbit: '星轨环' };
  const media = matchMedia('(prefers-color-scheme: light)');
  let state, demo = false, transient = new Map(), lastTouch = Date.now(), sleeping = false, toastTimer, catalog = [], selectedApp = null, appMode = 'catalog', lastFocus, atmosphere, pairingBusy = false, polling = false, wakeLock;
  let backgroundMedia = null, saverMedia = null, backgroundURL = '', saverURL = '';
  let volumeDragging = false, volumeTarget = null, volumeSync;
  let view = 'home', detailApp = null, historyEntries = [], historyRequest = 0, discoveryPromise = null, discovered = [], lastScan = 0, audioContext;
  root.dataset.view = view;
  let discoveryPhase = 'idle', discoveryError = '', selectedDiscoveryId = '';
  let wakeOnLan, features, systemSort, fileHub, runningApps, mobileLayout, licensing, accountClient, accountPane, releaseClient, releasePane, workspaces, workspaceModel, templates, sceneJobs, selectedApps = new Map(), cancelAppDrag = null, appClickBlockedUntil = 0, appScrollFrame = 0;
  let mediaBusy = false, mediaGeneration = 0;
  const demoMedia = new Map(); let demoSnapshot=null;
  let saverScroll = {x:0,y:0}, appReturnToManage = false, pairAutoIdentityAddress='';
  function stateFailure(canRestore=false) {
    const card=document.createElement('section');card.className='lp-license-card';card.style.margin='24px';card.setAttribute('role','alert');
    const heading=document.createElement('h2');heading.textContent='本机配置暂时无法读取';
    const text=document.createElement('p');text.className='lp-note';text.textContent='原数据已保留，暂时停止加载与保存。请确认设备已解锁且存储可用后重新读取；不要卸载或清除应用数据。';
    const retry=document.createElement('button');retry.type='button';retry.className='lp-localbutton';retry.textContent='重新读取';retry.addEventListener('click',()=>typeof native?.reloadState==='function'?native.reloadState():location.reload());card.append(heading,text,retry);
    if(canRestore&&typeof native?.recoverState==='function'){const restore=document.createElement('button');restore.type='button';restore.className='lp-localbutton';restore.textContent='恢复升级前配置';restore.addEventListener('click',()=>native.recoverState());card.append(restore);}
    root.replaceChildren(card);root.dataset.stateFailure='true';
  }
  let initialState,canRestoreState=false;
  try {
    if(typeof native?.stateStatus==='function'){
      const status=JSON.parse(native.stateStatus());
      if(status?.schema!==1||status.ready!==true){stateFailure(status?.canRestore===true);return;}
      if(typeof status.state!=='string')throw new Error('Invalid native state');
      canRestoreState=status.canRestore===true;
      initialState=status.state;
    }else initialState=native?native.loadState():localStorage.getItem('launchpad-state')||'{}';
    const parsed=JSON.parse(initialState);if(!parsed||typeof parsed!=='object'||Array.isArray(parsed)||parsed.configurationSchema!==undefined&&parsed.configurationSchema!==1)throw new Error('Invalid or incompatible stored state');
  }catch{stateFailure();return;}
  if(canRestoreState&&typeof native?.recoverState==='function'){
    const card=document.createElement('section');card.className='lp-license-card';const text=document.createElement('p');text.className='lp-note';text.textContent='安装前的加密配置检查点只保存在本机。恢复前请确认，媒体与授权不会回退。';const button=document.createElement('button');button.type='button';button.className='lp-localbutton';button.textContent='恢复升级前配置';button.addEventListener('click',()=>native.recoverState());card.append(text,button);root.querySelector('[data-pref-pane="about"]').append(card);
  }
  try {
    const stored = JSON.parse(initialState);
    state = { ...structuredClone(defaults), ...stored };
    state.configurationSchema=1;
    if (!Array.isArray(state.devices)) state.devices = [];
    state.devices = state.devices.filter(d => d && typeof d.id === 'string' && Array.isArray(d.apps));
    state.selected = Math.max(0, Math.min(Number(state.selected) || 0, state.devices.length - 1));
  } catch { state = structuredClone(defaults); }
  state.dim = saverBrightness(state.dim);
  state.background = ({dust: 'meteor', entangle: 'aurora', ripple: 'prism'})[state.background] || state.background;
  state.surface = ({mixed: 'liquid', glass: 'frosted', etched: 'solid', carbon: 'solid', halo: 'liquid'})[state.surface] || state.surface;
  if (!['liquid','frosted','solid'].includes(state.surface)) state.surface = defaults.surface;
  if (!['soft','gradient','none'].includes(state.backgroundMask)) state.backgroundMask = defaults.backgroundMask;
  const callbacks = new Map(); let sequence = 0;
  window.NativeTransport = { resolve(id, response, error) { const item = callbacks.get(id); if (!item) return; clearTimeout(item.timer); callbacks.delete(id); if (error) item.reject(new Error(error)); else item.resolve(response); } };
  const exportJSONFile=window.createLaunchpadNativeExport?.({native,callbacks,nextId:()=>++sequence,isDemo:()=>demo});
  async function licenseIdentity(operation, input = {}) {
    if (!native || typeof native.licenseIdentity !== 'function') throw new Error('请更新原生平板端以验证安全设备身份');
    if (native.platform === 'ios') return native.licenseIdentity(operation, input);
    return new Promise((resolve, reject) => {
      const id = 'license-' + (++sequence), timer = setTimeout(() => { callbacks.delete(id); reject(new Error('设备身份验证超时，请重试')); }, 10000);
      callbacks.set(id, { resolve, reject, timer });
      try { native.licenseIdentity(id, operation, JSON.stringify(input)); } catch (error) { clearTimeout(timer); callbacks.delete(id); reject(error); }
    });
  }
  async function licenseAccount(operation,input={}) {
    if(!native || typeof native.licenseAccount!=='function')throw new Error('请更新原生平板端以使用账户与试用');
    if(native.platform==='ios')return native.licenseAccount(operation,input);
    return new Promise((resolve,reject)=>{
      const id='account-'+(++sequence),timer=setTimeout(()=>{callbacks.delete(id);reject(new Error('账户操作结果未确认，请刷新后重试'));},25000);
      callbacks.set(id,{resolve,reject,timer});try{native.licenseAccount(id,operation,JSON.stringify(input));}catch(error){clearTimeout(timer);callbacks.delete(id);reject(error);}
    });
  }
  async function localLicense() {
    if(!accountClient || !native?.licenseAccount || demo)return null;
    const status=await accountClient.run('status');return status.hasCredential?status.localLicense:null;
  }
  async function releaseCatalog(operation,input={}) {
    if(!native||typeof native.releaseCatalog!=='function')throw new Error('请更新原生安装版以查看可信版本目录');
    if(native.platform==='ios')return native.releaseCatalog(operation,input);
    return new Promise((resolve,reject)=>{const id='release-'+(++sequence),timer=setTimeout(()=>{callbacks.delete(id);reject(new Error('版本操作未确认，请刷新后重试'));},operation==='download'?30*60*1000:25000);callbacks.set(id,{resolve,reject,timer});try{native.releaseCatalog(id,operation,JSON.stringify(input));}catch(error){clearTimeout(timer);callbacks.delete(id);reject(error);}});
  }

  async function sendRequest({address,endpoint,token,method='GET',payload,binding}) {
    const url = address.replace(/\/$/, '') + '/api/' + endpoint;
    const fileCheck = endpoint === 'files' && method === 'POST' || /\/(finish|prefix)(\?|$)/.test(endpoint) || endpoint === 'file-mesh/relay' && ['begin','finish'].includes(payload?.op);
    const requestTimeout = endpoint.startsWith('info?challenge=') ? 2500 : fileCheck ? 300000 : endpoint === 'execute' ? 35000 : 20000;
    if (native) {
      return new Promise((resolve, reject) => {
        const id = String(++sequence);
        const timer = setTimeout(() => { callbacks.delete(id); reject(new Error('连接超时，请确认电脑控制端正在运行')); }, requestTimeout);
        callbacks.set(id, { resolve, reject, timer });
        try {
          const body = payload === undefined ? '' : JSON.stringify(payload);
          if (binding) native.secureRequest(id,method,url,token || '',body,JSON.stringify(binding.publicKey),binding.id);
          else native.request(id,method,url,token || '',body);
        } catch (error) { clearTimeout(timer); callbacks.delete(id); reject(error); }
      });
    }
    try {
      const response = await fetch(url, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(payload ? { 'Content-Type': 'application/json' } : {}) }, body: payload === undefined ? undefined : JSON.stringify(payload), signal: AbortSignal.timeout(requestTimeout) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error || '操作失败'); return data;
    } catch (error) { if (error.name === 'TypeError' || error.name === 'TimeoutError') throw new Error('无法连接电脑，请检查地址、网络和控制端'); throw error; }
  }
  const secureConnection = window.LaunchpadSecureConnection.create({
    send:sendRequest, deviceById:id=>state.devices.find(value=>value.id===id), devices:()=>state.devices,
    canPin:()=>!!native && typeof native.secureRequest==='function', isSuspended:()=>suspended||sleeping,
    async persist(target,address,binding) {
      if (!window.LaunchpadSecureConnection.sameIdentity(target,binding)) throw new Error('电脑身份已改变，安全连接未保存');
      const previous=target.address; target.httpsRequired=true; target.address=address;
      try { await saveTaskState(); }
      catch { target.address=previous; throw new Error('加密连接已验证，但本机配置未能确认保存；尚未发送授权令牌或操作，请检查存储后重试'); }
    }
  });
  const request = (address,endpoint,token,method='GET',payload,peer,trust) => secureConnection.request({address,endpoint,token,method,payload,peer,trust});
  const device = () => state.devices[state.selected];
  const current = () => transient.get(device()?.id) || { online: false, audio: { volume: 0, muted: false, available: false } };
  const rawApi = (endpoint, method, payload, d = device()) => { if (!d) return Promise.reject(new Error('请先配对电脑')); return request(d.address, endpoint, d.token, method, payload, d); };
  const proTransport = window.createLaunchpadProTransport?.({rawApi,licenseIdentity,isDemo:()=>demo,isSuspended:()=>suspended||sleeping,connectionFor:id=>state.devices.find(value=>value.id===id)});
  const api = (endpoint, method, payload, d = device()) => proTransport ? proTransport.request(endpoint,method,payload,d) : rawApi(endpoint,method,payload,d);
  function save() { if (demo) return; workspaceModel?.capture(); const data = JSON.stringify(state); if (native) native.saveState(data); else localStorage.setItem('launchpad-state', data); }
  async function saveTaskState() {
    if (demo) return;
    workspaceModel?.capture(); const data = JSON.stringify(state);
    if (!native) { localStorage.setItem('launchpad-state', data); return; }
    if (typeof native.saveStateConfirmed !== 'function') throw new Error('请更新平板端以支持可靠的任务提交');
    if (await native.saveStateConfirmed(data) !== true) throw new Error('本机任务记录未能保存，请检查存储后重试');
  }
  function icons() { window.lucide?.createIcons({ attrs: { width: 19, height: 19, 'stroke-width': 1.5 } }); }
  function icon(name) { const i = document.createElement('i'); i.dataset.lucide = name; i.setAttribute('aria-hidden', 'true'); return i; }
  function guardScrollClicks(rail) {
    let gesture = null;
    rail.addEventListener('pointerdown', event => {
      gesture = { pointer: event.pointerId, x: event.clientX, y: event.clientY, scroll: rail.scrollLeft, moved: false };
    }, { passive: true });
    rail.addEventListener('pointermove', event => {
      if (gesture?.pointer === event.pointerId && Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > 8) gesture.moved = true;
    }, { passive: true });
    rail.addEventListener('pointercancel', event => { if (gesture?.pointer === event.pointerId) gesture.moved = true; });
    rail.addEventListener('click', event => {
      if (event.detail !== 0 && gesture && (gesture.moved || Math.abs(rail.scrollLeft - gesture.scroll) > 4)) {
        event.preventDefault(); event.stopImmediatePropagation();
      }
    }, true);
  }
  guardScrollClicks($('.lp-devices'));
  window.addEventListener('launchpad-native-error', event => { if (typeof event.detail === 'string') toast(event.detail, 'error'); });
  function toast(text, kind = 'success') {
    const notice = $('.lp-toast'); notice.dataset.kind = kind;
    $('.lp-toast-message').textContent = text;
    $('.lp-toast-symbol').replaceChildren(icon(({success:'check',error:'circle-alert',warning:'info',loading:'loader-circle',info:'info'})[kind] || 'info'));
    icons(); notice.classList.add('shown'); clearTimeout(toastTimer);
    if (kind !== 'loading') toastTimer = setTimeout(() => notice.classList.remove('shown'), kind === 'error' ? 5200 : 2400);
  }
  function applyTheme() {
    const resolved = LaunchpadPrefs.resolveTheme(state.theme, media.matches, new Date(), state.lightStart, state.darkStart);
    if (sleeping) return; // Keep the entry theme until this screensaver session ends.
    root.dataset.theme = resolved; document.body.classList.toggle('light', resolved === 'light');
    document.querySelector('meta[name="theme-color"]').content = resolved === 'light' ? '#f5f6fa' : '#090a0d';
    $('.lp-theme').value = state.theme;
    $('.lp-appearance-theme').value = state.theme;
    $$('[data-theme-choice]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.themeChoice === state.theme)));
    $('.lp-schedule').hidden = state.theme !== 'auto';
    $('.lp-lightstart').value = state.lightStart; $('.lp-darkstart').value = state.darkStart;
    native?.setTheme(resolved); atmosphere?.invalidate();
  }
  function saverBrightness(value) {
    return Number.isFinite(Number(value)) ? Math.max(1, Math.min(100, Math.round(Number(value)))) : defaults.dim;
  }
  async function screenPolicy() {
    const dim = saverBrightness(state.dim);
    $('.lp-dim-value').textContent = dim + '%';
    if (native) native.screenPolicy(state.awake, state.direction, sleeping ? dim / 100 : -1);
    else {
      $('.lp-screenhint').textContent = '浏览器版按窗口宽度排版；常亮需要浏览器支持。四方向旋转请使用 Android 安装版。';
      if (state.awake && document.visibilityState === 'visible' && navigator.wakeLock && !wakeLock) { try { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => wakeLock = null); } catch {} }
      if (!state.awake && wakeLock) { await wakeLock.release(); wakeLock = null; }
    }
  }
  function appearance() {
    if (!bgNames[state.background]) state.background = defaults.background;
    root.dataset.background = state.background; root.style.setProperty('--lp-effect-opacity', state.intensity / 100);
    $('.lp-particles').style.display = state.particles ? 'block' : 'none';
    $('.lp-bgcurrentname').textContent = bgNames[state.background];
    $$('[data-background]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.background === state.background)));
    $('.lp-intensity').value = state.intensity; $('.lp-intensityvalue').textContent = state.intensity + '%'; $('.lp-material').value = state.surface; $('.lp-motion').checked = state.motion;
    root.dataset.motion = state.motion;
    root.dataset.surface = state.surface;
    root.dataset.imageMask = state.backgroundMask;
    $('.lp-background-mask').value = state.backgroundMask;
    $('.lp-background-shade').value = state.backgroundShade;
    root.style.setProperty('--lp-image-shade', state.backgroundShade / 100);
    $$('.lp-pad').forEach((b, i) => {
      b.dataset.surface = state.surface;
      if (!b.querySelector('.lp-tiletexture')) { const span = document.createElement('span'); span.className = 'lp-tiletexture'; span.setAttribute('aria-hidden', 'true'); b.prepend(span); }
    });
    updateRanges(); atmosphere?.invalidate();
  }
  function updateStatus() {
    const d = device(), status = current(), ready = !!d && (demo || status.online && status.desktopSession?.available !== false);
    const wakeState = wakeOnLan?.state(d?.id);
    $('.lp-statusline').textContent = demo ? '演示模式 · 不控制真实设备' : d ? (status.online ? (status.desktopSession?.available === false ? '已开机 · 等待 Windows 桌面就绪 · ' : '已连接 · ') + d.name : wakeState && ['sending','waiting','unconfirmed'].includes(wakeState.phase) ? wakeState.message + ' · ' + d.name : '离线 · ' + d.name) : '尚未配对电脑';
    $('.lp-output-name').textContent = d?.name || '当前电脑';
    $('.lp-target').textContent = d?.name || '';
    $$('.lp-device').forEach(b => { b.dataset.online = demo || !!transient.get(b.dataset.device)?.online; });
    $$('.lp-actions [data-action]').forEach(b => { b.disabled = !ready; b.setAttribute('aria-label', b.dataset.action); b.title = b.dataset.action; });
    const audio = status.audio || {}, level = Number(audio.volume) || 0;
    $('.lp-volume').disabled = !ready || !audio.available;
    if (!volumeDragging && !volumeSync?.activeFor(d?.id)) {
      $('.lp-volume').value = audio.muted ? 0 : level;
      $('.lp-volume').style.setProperty('--lp-level', (audio.muted ? 0 : level) + '%');
      $('.lp-value').textContent = !d || !audio.available ? '—' : (audio.muted ? 0 : level);
    }
    $('[data-action="静音"]').disabled = !ready || !audio.available;
    $('[data-action="静音"]').setAttribute('aria-pressed', String(!!audio.muted));
    $('.lp-mutename').textContent = audio.muted ? '取消静音' : '静音';
    $('[data-action="静音"]').setAttribute('aria-label', audio.muted ? '取消静音' : '静音');
    $('[data-action="静音"]').title = audio.muted ? '取消静音' : '静音';
    $('.lp-muteicon').replaceChildren(icon(audio.muted ? 'volume-x' : 'volume-2'));
    updateRanges();
    $$('[data-media-action]').forEach(button => button.disabled = !ready);
    $('.lp-trackname').textContent = '系统媒体控制'; $('.lp-artist').textContent = d ? d.name + ' · 播放 / 暂停' : '连接后可用';
    $$('.lp-apps .lp-pad').forEach(b => b.setAttribute('aria-disabled', String(!ready)));
    $('.lp-app-count').textContent = '快速访问 ' + (device()?.apps.length || 0);
    $('.lp-detail-launch').disabled = !ready;
    if (view === 'devices') renderDevices();
    if (!root.querySelector('.lp-pairbody').hidden) renderDiscovered();
    features?.update();
    systemSort?.update();
    mobileLayout?.update();
    licensing?.update();
    workspaces?.update();
    sceneJobs?.update();
    icons();
  }
  function render() {
    systemSort?.cancel();
    cancelAppDrag?.();
    cancelAnimationFrame(appScrollFrame);
    cancelAppDrag?.();
    const nav = $('.lp-devices'); nav.replaceChildren();
    state.devices.forEach((d, index) => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'lp-device'; b.dataset.device = d.id;
      b.setAttribute('aria-pressed', String(index === state.selected)); b.append(icon(d.os === 'mac' ? 'laptop' : 'monitor'));
      b.title = d.name;
      const text = document.createElement('span'); text.textContent = d.name; b.append(text, document.createElement('small'));
      b.addEventListener('click', () => { state.selected = index; if (view === 'detail') showView('home'); render(); save(); poll(true); if (view === 'history') loadHistory(); }); nav.append(b);
    });
    const add = document.createElement('button'); add.className = 'lp-iconbtn'; add.setAttribute('aria-label', '新增设备'); add.append(icon('plus')); add.addEventListener('click', () => openModal('device', add)); nav.append(add);
    root.classList.toggle('lp-nodevices', !device()); $('.lp-empty').hidden = !!device();
    const apps = $('.lp-apps');
    const appScroll = apps.dataset.deviceId === device()?.id ? apps.scrollLeft : 0;
    apps.dataset.deviceId = device()?.id || '';
    apps.replaceChildren();
    for (const app of device()?.apps || []) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'lp-pad' + (apps.children.length === 0 ? ' lp-lit' : '');
      const art = document.createElement('span'); art.className = 'lp-art'; art.append(icon(app.icon || 'app-window'));
      const name = document.createElement('span'); name.className = 'lp-padlabel'; name.textContent = app.name;
      const kind = document.createElement('span'); kind.className = 'lp-app-kind'; kind.textContent = appKind(app);
      b.append(art, name, kind);
      b.addEventListener('click', () => { if (demo || current().online) launch(app, b); });
      const shell = document.createElement('div'); shell.className = 'lp-app-shell';
      const toneIcon = app.kind === 'website' ? 'globe' : app.kind === 'folder' ? 'folder' : app.icon || guessIcon(app.name);
      shell.dataset.tone = ({globe: 'blue', 'code-xml': 'teal', terminal: 'amber', folder: 'violet', 'message-circle': 'teal', 'music-2': 'rose', video: 'rose', image: 'rose', 'gamepad-2': 'violet', 'notebook-pen': 'blue', palette: 'violet'})[toneIcon] || 'slate';
      const more = document.createElement('button'); more.className = 'lp-details-icon'; more.setAttribute('aria-label', app.name + ' 的详情'); more.append(icon('ellipsis')); more.addEventListener('click', () => openDetail(app));
      shell.dataset.appId=app.id;
      shell.append(b, more); apps.append(shell);
      attachSort(shell,app);
    }
    if (device()) {
      const addCard = document.createElement('button'); addCard.type = 'button'; addCard.className = 'lp-add-card'; addCard.dataset.open = 'app'; addCard.setAttribute('aria-label', '新增应用');
      const art = document.createElement('span'); art.className = 'lp-art'; art.append(icon('plus'));
      const name = document.createElement('strong'); name.textContent = '添加应用';
      const hint = document.createElement('small'); hint.textContent = '扫描或手动添加';
      addCard.append(art, name, hint); addCard.addEventListener('click', () => openModal('app', addCard)); apps.append(addCard);
    }
    apps.scrollLeft = appScroll;
    $('.lp-direction').value = state.direction; $('.lp-idle').value = String(state.idle); $('.lp-awake').checked = state.awake; $('.lp-particlecheck').checked = state.particles; $('.lp-dim').value = state.dim; $('.lp-dim-number').value = state.dim;
    // The native Activity performs physical rotation; layout follows its new viewport.
    root.classList.toggle('lp-portrait', !native && ['portrait', 'reversePortrait'].includes(state.direction));
    features?.render();
    runningApps?.update();
    applyTheme(); appearance(); renderPreferences(); updateStatus();
  }
  async function checkDevice(d) {
    const started = performance.now();
    const status = await api('status', 'GET', undefined, d);
    if (status.id !== d.id) throw new Error('电脑身份已变化，请重新配对');
    if (status.name) { if (d.computerName && d.computerName !== status.name && d.name === d.computerName) { d.name=status.name; save(); } d.computerName=status.name; }
    if (!d.publicKey && status.publicKey) { d.publicKey = status.publicKey; save(); }
    transient.set(d.id, { online: true, desktopSession: status.desktopSession, audio: status.audio, metrics: status.metrics, actions: status.actions || [], latency: Math.round(performance.now() - started), version: status.version });
    return status;
  }
  async function checkWakeDevice(target) {
    try { return await checkDevice(target); }
    catch (error) {
      if (state.autoDiscover && Date.now() - lastScan > 15000) {
        await scanComputers(false);
        if (!suspended && !document.hidden && state.devices.includes(target)) {
          // Explicit wake permits rediscovery even when normal auto-connect is off.
          await Promise.allSettled(discovered.filter(found => found.id === target.id).map(found => reconnectFound(found, true)));
          if (transient.get(target.id)?.online) return;
        }
      }
      throw error;
    }
  }
  async function poll(force = false) {
    if (polling || demo || suspended || document.hidden || !device() || (!force && (!state.autoConnect||device().autoReconnect===false&&!current().online))) return; polling = true;
    const d = device();
    try { await checkDevice(d); }
    catch (error) { transient.set(d.id, { online: false, audio: { available: false }, error: error.message }); if (state.autoDiscover && state.autoConnect && Date.now() - lastScan > 30000) scanComputers(false); }
    finally { polling = false; updateStatus(); if(current().online && current().desktopSession?.available !== false)void accountPane?.syncConnected(); }
  }
  async function launch(app, button) {
    if (demo) return toast('演示：打开 ' + app.name, 'info');
    if (current().desktopSession?.available === false) return toast('电脑已开机，请先登录 Windows 后使用桌面控制', 'info');
    if (!app || button.classList.contains('is-busy')) return;
    const d = device(); button.classList.add('is-busy'); button.disabled = true;
    const pendingNotice = setTimeout(() => toast('正在打开 ' + app.name, 'loading'), 350);
    try {
      const result = await api('launch', 'POST', { appId: app.id }, d);
      if (result.warningCode === 'window-pending' || (d.os === 'windows' && result.warning?.includes('�'))) result.warning = '已请求打开应用；若窗口未切换，请确认应用已完成启动';
      toast(result.recorded === false ? '应用已打开，但历史保存失败，请检查电脑磁盘' : result.warning || ((result.mode === 'activated' ? '已切换到 ' : '已打开 ') + app.name), result.recorded === false || result.warning ? 'warning' : 'success'); playFeedback();
    } catch (error) { toast(error.message, 'error'); }
    finally { clearTimeout(pendingNotice); button.classList.remove('is-busy'); button.disabled = false; if (device()?.id === d.id) { if (view === 'detail') loadDetail(); if (view === 'history') loadHistory(); } }
  }
  function closeModal() { $('.lp-overlay').hidden = true; $('.lp-appearance').hidden = true; document.documentElement.classList.remove('lp-main-modal'); $('.lp-inner').inert = sleeping; lastTouch = Date.now(); if (lastFocus?.isConnected) lastFocus.focus(); }
  function openModal(mode, trigger) {
    systemSort?.cancel();
    if (mode === 'settings') { showView('preferences'); return; }
    if (mode === 'app' && !device()) return openModal('device', trigger);
    if (mode === 'manage' && !device()) return toast('还没有配对的电脑', 'info');
    if (mode === 'app') appReturnToManage = $('.lp-dialog').dataset.panel === 'manage' && !$('.lp-overlay').hidden;
    lastFocus = trigger || document.activeElement;
    $('.lp-overlay').hidden = false;
    document.documentElement.classList.add('lp-main-modal');
    $('.lp-inner').inert = true;
    $('.lp-dialog').dataset.panel = mode; $('.lp-overlay').dataset.panel = mode;
    $('.lp-pairfooter').hidden = mode !== 'device';
    $('.lp-appearance').hidden = mode !== 'appearance';
    for (const key of ['pair', 'app', 'manage', 'connection']) $('.lp-' + key + 'body').hidden = key !== (mode === 'device' ? 'pair' : mode);
    $('#lp-dialogtitle').textContent = { appearance: '背景与外观', settings: '屏幕与显示', device: '配对电脑', app: '添加应用', manage: '管理设备与应用', connection:'电脑连接设置' }[mode];
    $('.lp-dialog-eyebrow').textContent = {appearance:'APPEARANCE', device:'PAIR COMPUTER', app:'ADD APPLICATION', manage:'MANAGE'}[mode] || '';
    $$('.lp-error').forEach(e => e.textContent = '');
    if (mode === 'device') { pairAutoIdentityAddress='';$('.lp-trustsection').hidden=true; $('.lp-trustinfo').value=''; $('.lp-trustconfirmed').checked=false; $('.lp-trustpin').textContent=''; $('.lp-trustdetails').open=false; selectedDiscoveryId = ''; $('.lp-code').value = ''; $('.lp-pairname').value = ''; $('.lp-address').value = location.protocol === 'http:' ? location.origin : ''; renderDiscovered(); if (state.autoDiscover) scanComputers(true); }
    if (mode === 'app') { $('.lp-apppath').placeholder = device()?.os === 'windows' ? 'C:\\Program Files\\App\\App.exe' : '/Applications/Safari.app'; selectedApp = null; selectedApps.clear(); $('.lp-appname').value = ''; $('.lp-apppath').value = ''; $('.lp-appsearch').value = ''; setAppMode('catalog'); loadCatalog(); }
    if (mode === 'manage') renderManage();
    (['device','app'].includes(mode) ? $('#lp-dialogtitle') : $('.lp-close')).focus({preventScroll:true});
  }
  function setAppMode(mode) { appMode = mode; $('.lp-appname').required=mode==='custom'; $('.lp-catalogview').hidden = mode !== 'catalog'; $('.lp-customview').hidden = mode !== 'custom'; $$('[data-appmode]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.appmode === mode))); selectionUI(); }
  async function loadCatalog() {
    $('.lp-catalogstatus').textContent = '正在读取电脑上的应用…'; catalog = []; renderCatalog();
    try { catalog = demo ? [{ id: 'demo-browser', name: 'Safari' }, { id: 'demo-code', name: 'Visual Studio Code' }, { id: 'demo-terminal', name: '终端' }] : (await api('apps')).apps; $('.lp-catalogstatus').textContent = catalog.length ? '找到 ' + catalog.length + ' 个应用' : '未找到应用，可手动填写路径'; renderCatalog(); }
    catch (error) { $('.lp-catalogstatus').textContent = error.message; }
  }
  function guessIcon(name) { if (/chrome|safari|edge|firefox|浏览/i.test(name)) return 'globe'; if (/code|studio|idea/i.test(name)) return 'code-xml'; if (/terminal|powershell|终端/i.test(name)) return 'terminal'; if (/music|音乐/i.test(name)) return 'music-2'; if (/chat|微信|qq/i.test(name)) return 'message-circle'; return 'app-window'; }
  function renderCatalog() {
    selectionUI();
    const container = $('.lp-appcatalog'); container.replaceChildren();
    const query = $('.lp-appsearch').value.toLocaleLowerCase();
    for (const app of catalog.filter(a => a.name.toLocaleLowerCase().includes(query)).slice(0, 150)) {
      const button = document.createElement('button'); button.type = 'button'; button.className = 'lp-appoption'; button.textContent = app.name; button.setAttribute('aria-pressed', String(selectedApps.has(app.id)));
      const exists=device()?.apps.some(a=>a.id===app.id); button.disabled=exists; if(exists)button.textContent+=' · 已添加';
      button.addEventListener('click', () => { if(selectedApps.has(app.id))selectedApps.delete(app.id);else selectedApps.set(app.id,app); selectedApp=selectedApps.size===1?[...selectedApps.values()][0]:null; $('.lp-appname').value=selectedApp?.name || ''; if(selectedApp)$('.lp-appicon').value=guessIcon(selectedApp.name); renderCatalog(); }); container.append(button);
    }
  }
  function selectionUI(){ const many=appMode==='catalog'&&selectedApps.size!==1; $('.lp-appname').closest('label').hidden=many; $('.lp-appicon').closest('label').hidden=many; $('.lp-appname').required=appMode==='custom'; $('.lp-appsubmit').textContent=appMode==='catalog'?'添加已选 '+selectedApps.size+' 个':'添加到启动台'; }
  function renderManage() {
    $('#lp-dialogtitle').textContent = '管理 · ' + device().name;
    $('.lp-device-address').textContent = demo ? '演示设备' : device().address;
    $('.lp-device-name').value = device().name;
    const list = $('.lp-managelist'); list.replaceChildren();
    if (!device().apps.length) { const empty = document.createElement('p'); empty.className = 'lp-manage-empty'; empty.textContent = '还没有应用，点击上方“新增应用”添加。'; list.append(empty); }
    for (const app of device().apps) {
      const row = document.createElement('div'); row.className = 'lp-managerow'; const name = document.createElement('span'); name.textContent = app.name;
      const rename = document.createElement('button'); rename.className = 'lp-textbutton'; rename.textContent = '改名'; rename.addEventListener('click', () => { const text = prompt('按钮名称', app.name); if (text?.trim()) { app.name = text.trim().slice(0, 80); save(); render(); renderManage(); } });
      const iconSelect = $('.lp-appicon').cloneNode(true); iconSelect.className = 'lp-manageicon'; iconSelect.setAttribute('aria-label', app.name + '图标'); iconSelect.value = app.icon || 'app-window'; iconSelect.addEventListener('change', () => { app.icon = iconSelect.value; save(); render(); });
      const remove = document.createElement('button'); remove.className = 'lp-textbutton'; remove.textContent = '移除'; remove.addEventListener('click', () => removeApp(app)); row.append(name, iconSelect, rename, remove); list.append(row);
    }
  }
  function removeApp(app) {
    const d = device(); if (!app || !d || !d.apps.some(a => a.id === app.id)) return;
    d.apps = d.apps.filter(a => a.id !== app.id); save(); render();
    if (!$('.lp-managebody').hidden) renderManage();
    if (view === 'detail' && detailApp?.id === app.id) { detailApp = null; showView('home'); }
    toast('已从启动台移除 ' + app.name + '，电脑应用保留');
  }
  function leaveDemoForPairing() {
    if (!demo) return;
    if (features?.busy || workspaces?.busy || sceneJobs?.busy || mediaBusy) throw new Error('请先停止正在执行的演示流程，等待操作结束后再连接真实电脑');
    const original=demoSnapshot || {...structuredClone(defaults),...JSON.parse(native ? native.loadState() : localStorage.getItem('launchpad-state') || '{}')};
    if (!Array.isArray(original.devices)) throw new Error('原本机配置无法读取，尚未开始真实配对');
    proTransport?.clear(); sceneJobs?.suspend();
    for (const key of Object.keys(state)) delete state[key];
    Object.assign(state,structuredClone(original)); demo=false; demoSnapshot=null; transient.clear(); demoMedia.clear();
    workspaceModel=null; workspaceModel=window.LaunchpadWorkspaceCore.createStore(state,{persist:save}); workspaces?.resetForDemo(workspaceModel);
    features?.restoreConfiguration(); void restoreMedia(); render();
  }
  function pairedForAddress(address, id) {
    const entries=demo&&demoSnapshot ? demoSnapshot.devices : state.devices;
    const found=discovered.find(value=>value.id===id&&value.address===address);
    if(found)return entries.find(value=>value.id===found.id);
    return entries.find(value=>{try{const a=new URL(value.address),b=new URL(address);return a.hostname===b.hostname&&(a.port||a.protocol)===(b.port||b.protocol);}catch{return false;}});
  }
  function renderPairIdentity(automatic=false) {
    let origin;try{origin=new URL($('.lp-address').value.trim()).origin;}catch{}
    $('.lp-trustsection').hidden=!origin?.startsWith('https://');
    try{
      const identity=window.LaunchpadSecureConnection.parseTrust($('.lp-trustinfo').value);
      const entries=demo&&demoSnapshot ? demoSnapshot.devices : state.devices;
      const known=entries.some(value=>window.LaunchpadSecureConnection.sameIdentity(value,identity));
      $('.lp-trustpin').textContent='电脑身份指纹：'+window.LaunchpadSecureConnection.identityPin(identity);
      $('.lp-trustconfirmation').hidden=known;
      $('.lp-truststatus').textContent=known?'已配对，连接时会自动验证并更新身份信息，无需再次输入。':automatic?'已从电脑自动读取，请核对电脑端与这里的完整身份指纹。':'请核对身份指纹，确认信息通过可信方式获取。';
    }catch{$('.lp-trustpin').textContent='';$('.lp-trustconfirmation').hidden=true;$('.lp-truststatus').textContent='选择附近电脑后自动读取身份；自动读取不可用时可展开手动输入。';}
  }
  function fillPairIdentity(computer) {
    const known=pairedForAddress(computer.address,computer.id),source=known?.publicKey?known:computer.unverifiedIdentity;
    $('.lp-trustinfo').value='';$('.lp-trustconfirmed').checked=false;pairAutoIdentityAddress='';
    if(computer.address.startsWith('https://')&&source){try{const identity=window.LaunchpadSecureConnection.identity(source);if(identity.id!==computer.id)throw new Error();$('.lp-trustinfo').value=JSON.stringify({type:'launchpad-computer-trust',schema:1,...identity});pairAutoIdentityAddress=computer.address;}catch{}}
    renderPairIdentity(true);
  }
  function openConnectionSettings(target) {
    openModal('connection');
    const body=$('.lp-connectionbody'); body.replaceChildren();
    const note=document.createElement('p'); note.className='lp-note';note.textContent=target.name+' · '+(demo?'演示设备':target.httpsRequired?'安全连接':'旧版连接');body.append(note);
    const address=document.createElement('label');address.className='lp-field';address.textContent='电脑地址';const input=document.createElement('input');input.readOnly=true;input.value=target.address||'';input.placeholder='连接后自动读取';address.append(input);body.append(address);
    const status=document.createElement('p');status.className='lp-note';status.textContent='已配对电脑连接后会自动读取信息。安全连接会核对保存的电脑身份，无需粘贴。电脑启动后，启动台会按自动发现与自动连接设置重连。';body.append(status);
    const pin=document.createElement('output');pin.className='lp-note lp-trustpin';try{pin.textContent='电脑身份指纹：'+window.LaunchpadSecureConnection.identityPin(target);}catch{pin.textContent='暂无身份信息，请先连接电脑。';}body.append(pin);
    const setting=document.createElement('label');setting.className='lp-connection-setting';const auto=document.createElement('input');auto.type='checkbox';auto.checked=target.autoReconnect!==false;setting.append(auto,document.createTextNode('电脑上线后自动重连'));body.append(setting);
    if(!state.autoDiscover||!state.autoConnect){const hint=document.createElement('p');hint.className='lp-note';hint.textContent='全局自动发现或自动连接已关闭，可在偏好设置中开启。';body.append(hint);}
    const error=document.createElement('p');error.className='lp-error';error.setAttribute('role','alert');body.append(error);
    auto.addEventListener('change',async()=>{const previous=target.autoReconnect;auto.disabled=true;error.textContent='';try{if(!state.devices.includes(target))throw new Error('这台电脑已移除或重新配对，请重新打开设置');target.autoReconnect=auto.checked;await saveTaskState();}catch(failure){if(previous===undefined)delete target.autoReconnect;else target.autoReconnect=previous;auto.checked=target.autoReconnect!==false;error.textContent=failure.message;}finally{auto.disabled=false;}});
    const refresh=document.createElement('button');refresh.disabled=demo;refresh.className='lp-localbutton';refresh.type='button';refresh.append(icon('refresh-cw'),document.createTextNode('更新连接信息'));refresh.addEventListener('click',async()=>{refresh.disabled=true;error.textContent='';try{if(!state.devices.includes(target))throw new Error('这台电脑已移除或重新配对');await checkDevice(target);updateStatus();status.textContent=target.httpsRequired?'已验证身份并更新连接信息。':'已更新旧版连接信息，建议升级到安全连接。';try{pin.textContent='电脑身份指纹：'+window.LaunchpadSecureConnection.identityPin(target);}catch{}}catch(failure){error.textContent=failure.message;}finally{refresh.disabled=false;}});
    const boot=document.createElement('button');boot.className='lp-localbutton';boot.type='button';boot.append(icon('ethernet-port'),document.createTextNode('开机设置'));boot.addEventListener('click',()=>{closeModal();features?.openWake(target);});
    const controls=document.createElement('div');controls.className='sf-row';controls.append(refresh,boot);body.append(controls);icons();
  }
  async function pair(event) {
    event.preventDefault(); if (pairingBusy) return;
    let address = $('.lp-address').value.trim();
    if (!/^https?:\/\//i.test(address)) address = 'http://' + address;
    let parsed;
    try { parsed = new URL(address); if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.pathname !== '/') throw new Error(); address = parsed.origin; }
    catch { $('.lp-pairerror').textContent = '请输入有效的电脑地址，例如 http://192.168.1.20:43120'; return; }
    const code = $('.lp-code').value.trim(); if (!/^\d{6}$/.test(code)) { $('.lp-pairerror').textContent = '请输入六位数字配对码'; return; }
    pairingBusy = true; $('.lp-pairsubmit').disabled = true; $('.lp-pairsubmit').setAttribute('aria-busy','true'); $('.lp-pairsubmit').textContent = '正在配对…'; $('.lp-pairerror').textContent = '';
    try {
      let trust;
      const trustText=$('.lp-trustinfo').value.trim();
      if (trustText) {
        trust=window.LaunchpadSecureConnection.parseTrust(trustText);
        const entries=demo&&demoSnapshot?demoSnapshot.devices:state.devices;
        if (!entries.some(value=>window.LaunchpadSecureConnection.sameIdentity(value,trust))&&!$('.lp-trustconfirmed').checked) throw new Error('请先核对两端身份指纹，或确认安全配对信息通过可信方式获取');
      }
      leaveDemoForPairing();
      const existing=pairedForAddress(address,selectedDiscoveryId);
      const result = await request(address, 'pair', '', 'POST', { code, name: native?.deviceName || (native ? 'Android 启动台' : '网页启动台') },existing || undefined,trust);
      const old = state.devices.find(d => d.id === result.id);
      const d = { computerName:result.name, publicKey: result.publicKey, id: result.id, name: $('.lp-pairname').value.trim() || result.name, os: result.os, address, token: result.token, deviceId: result.deviceId, wakeOnLan: old?.wakeOnLan, httpsRequired: address.startsWith('https://') || old?.httpsRequired === true, autoReconnect:old?.autoReconnect!==false, apps: old?.apps || workspaceModel?.appsForDevice(result.id) || [] };
      const previousDevices=state.devices, previousSelected=state.selected;
      state.devices = state.devices.filter(item => item.id !== d.id); state.devices.push(d); state.selected = state.devices.length - 1;
      try { if(d.httpsRequired) await saveTaskState(); else save(); }
      catch { state.devices=previousDevices; state.selected=previousSelected; throw new Error('安全配对已验证，但本机配置未能确认保存，请检查存储后重试；原配置保留'); }
      transient.set(d.id, { online: true, audio: { available: false } }); render(); closeModal(); $('.lp-code').value = ''; $('.lp-trustinfo').value=''; $('.lp-trustconfirmed').checked=false; $('.lp-trustpin').textContent=''; toast('已连接 ' + d.name); poll(true);
    } catch (error) { $('.lp-pairerror').textContent = error.message; }
    finally { pairingBusy = false; $('.lp-pairsubmit').disabled = false; $('.lp-pairsubmit').setAttribute('aria-busy','false'); $('.lp-pairsubmit').textContent = '连接并配对'; }
  }
  async function addApp(event) {
    event.preventDefault(); const name = $('.lp-appname').value.trim(), d=device(); if(!d)return;
    $('.lp-appsubmit').disabled = true; $('.lp-apperror').textContent = '';
    try {
      let chosen=[...selectedApps.values()];
      if(appMode==='custom'){if(!name)throw new Error('请输入按钮名称');chosen=[demo?{id:'demo-'+Date.now(),name}:await api('apps','POST',{name,path:$('.lp-apppath').value.trim()},d)];}
      if(!chosen.length)throw new Error('请先选择一个或多个应用');
      let added=0;for(const app of chosen){if(d.apps.some(a=>a.id===app.id))continue;d.apps.push({id:app.id,name:chosen.length===1?(name||app.name):app.name,icon:chosen.length===1?$('.lp-appicon').value:guessIcon(app.name),kind:app.kind});added++;}
      save(); render(); if (appReturnToManage) openModal('manage'); else closeModal(); toast('已添加 '+added+' 个应用');
    } catch (error) { $('.lp-apperror').textContent = error.message; }
    finally { $('.lp-appsubmit').disabled = false; }
  }
  async function action(name, value) {
    if (demo) { if (name === 'volume') current().audio.volume = value; if (name === 'mute') current().audio.muted = value; updateStatus(); return toast('演示：操作不会发送给电脑', 'info'); }
    try { await api('action', 'POST', { action: name, value }); if (name === 'mute') current().audio.muted = value; if (name === 'volume') current().audio.volume = value; updateStatus(); if (name !== 'volume') toast(name === 'screenshot' ? '已打开电脑系统截图工具' : '指令已执行'); }
    catch (error) { toast(error.message, 'error'); poll(); }
  }
  function renderSaver() {
    $('.lp-saver-style').value = state.saverStyle; $('.lp-saver-clock').checked = state.saverClock;
    $('.lp-saver-caption').value = state.saverCaption; $('.lp-saver-custom').hidden = false;
    $$('[data-saver-choice]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.saverChoice === state.saverStyle)));
    $('.lp-sleep').dataset.style = state.saverStyle; $('.lp-sleep').dataset.clock = String(state.saverClock);
    $('.lp-savertext').textContent = state.saverCaption; $('.lp-savertext').hidden = !state.saverCaption;
    $('.lp-saver-image').hidden = !(state.saverStyle === 'custom' && saverMedia && !saverMedia.blob.type.startsWith('video/'));
    $('.lp-saver-video').hidden = !(state.saverStyle === 'custom' && saverMedia?.blob.type.startsWith('video/'));
  }
  function sleep() {
    systemSort?.cancel();
    if (sleeping) return;
    if (state.saverStyle === 'custom' && !saverMedia) return toast('请先选择自定义屏保图片或视频', 'warning');
    closeModal(); applyTheme(); saverScroll = {x:window.scrollX,y:window.scrollY}; sleeping = true; wakeOnLan?.suspend(); proTransport?.clear();
    document.documentElement.classList.add('lp-screen-sleeping'); document.body.style.top = -saverScroll.y + 'px';
    renderSaver(); $('.lp-sleep').hidden = false; $('.lp-sleep').focus(); root.querySelector('.lp-inner').inert = true;
    power.setScreensaver(true); atmosphere?.invalidate();
    sceneJobs?.suspend();
    if (!$('.lp-saver-video').hidden) $('.lp-saver-video').play().catch(() => toast('视频无法播放，请换用 MP4 或图片', 'error'));
    screenPolicy();
  }
  function wake() {
    sleeping = false; applyTheme(); document.documentElement.classList.remove('lp-screen-sleeping'); document.body.style.top = '';
    window.scrollTo(saverScroll.x,saverScroll.y); $('.lp-saver-video').pause(); $('.lp-sleep').hidden = true;
    root.querySelector('.lp-inner').inert = false; lastTouch = Date.now(); $('.lp-sleepbutton').focus({preventScroll:true});
    power.setScreensaver(false); screenPolicy(); atmosphere?.invalidate();
    sceneJobs?.update();
  }
  function toggleAppearance() { openModal('appearance', document.activeElement); }
  const workspaceMedia = {
    async get(key) { return demo ? demoMedia.get(key) || null : LaunchpadMedia.get(key); },
    async put(key, blob, name) { if (demo) demoMedia.set(key, { blob, name }); else await LaunchpadMedia.put(key, blob, name); },
    async remove(key) { if (demo) demoMedia.delete(key); else await LaunchpadMedia.remove(key); },
  };
  function mediaKey(kind) { return workspaceModel?.mediaKeys()[kind] || kind; }
  async function restoreMedia() {
    $('.lp-enterdemo').disabled=true;
    const generation = ++mediaGeneration, workspaceId = workspaceModel?.activeId;
    mediaBusy = true; backgroundMedia = null; saverMedia = null; displayMedia();
    try {
      const assets = await Promise.all(['background', 'screensaver'].map(kind => state.workspaceMedia?.[kind] === false ? null : workspaceMedia.get(mediaKey(kind))));
      if (generation === mediaGeneration && workspaceId === workspaceModel?.activeId) { [backgroundMedia, saverMedia] = assets; displayMedia(); }
    } catch (error) { if (generation === mediaGeneration) toast(error.message, 'error'); }
    finally { if (generation === mediaGeneration) { mediaBusy = false;$('.lp-enterdemo').disabled=false; } }
  }
  function displayMedia() {
    if (backgroundURL) URL.revokeObjectURL(backgroundURL); if (saverURL) URL.revokeObjectURL(saverURL);
    backgroundURL = backgroundMedia ? URL.createObjectURL(backgroundMedia.blob) : '';
    saverURL = saverMedia ? URL.createObjectURL(saverMedia.blob) : '';
    $('.lp-user-background').hidden = !backgroundMedia;
    if (backgroundURL) $('.lp-user-bg-image').src = backgroundURL; else $('.lp-user-bg-image').removeAttribute('src');
    $('.lp-background-name').textContent = backgroundMedia?.name || '未选择图片';
    $('.lp-appearance').dataset.image = String(!!backgroundMedia);
    $('.lp-saver-name').textContent = saverMedia?.name || '未选择文件';
    $('.lp-clear-background').disabled = !backgroundMedia; $('.lp-clear-saver').disabled = !saverMedia;
    $('.lp-saver-video').pause(); $('.lp-saver-video').removeAttribute('src'); $('.lp-saver-image').removeAttribute('src');
    if (saverMedia) { if (saverMedia.blob.type.startsWith('video/')) { $('.lp-saver-video').src = saverURL; $('.lp-saver-video').muted = true; } else $('.lp-saver-image').src = saverURL; }
    renderSaver(); atmosphere?.invalidate();
  }
  async function importMedia(event, kind) {
    const file = event.target.files?.[0]; if (!file) return;
    if (mediaBusy || workspaces?.busy) { toast('请等待当前媒体或场景操作完成', 'warning'); event.target.value = ''; return; }
    const valid = kind === 'background' ? LaunchpadPrefs.validImage(file.type) : LaunchpadPrefs.validScreenMedia(file.type);
    if (!valid || file.size > (kind === 'background' ? 20 : 64) * 1024 * 1024) { toast('文件格式不支持或超过大小限制', 'warning'); event.target.value = ''; return; }
    try {
      mediaBusy = true;
      await workspaceMedia.put(mediaKey(kind), file, file.name);
      state.workspaceMedia = { ...state.workspaceMedia, [kind]: true };
      if (kind === 'background') backgroundMedia = { blob: file, name: file.name }; else { saverMedia = { blob: file, name: file.name }; state.saverStyle = 'custom'; }
      save(); lastTouch = Date.now(); displayMedia(); toast((demo ? '演示模式，暂存：' : '已保存在当前场景：') + file.name);
    } catch (error) { toast(error.message, 'error'); }
    finally { mediaBusy = false; }
    event.target.value = '';
  }
  function appKind(app) { if(app.kind==='website')return '网站';if(app.kind==='folder')return '文件夹';return ({ globe: '浏览器', 'code-xml': '开发工具', terminal: '命令行', folder: '文件管理', 'message-circle': '聊天', 'music-2': '音乐', video: '视频', image: '图像', 'gamepad-2': '游戏', 'notebook-pen': '笔记', palette: '设计' })[app.icon || guessIcon(app.name)] || '应用'; }
  function showView(next) {
    systemSort?.cancel();
    cancelAppDrag?.();
    runningApps?.hide();
    if(next==='scenes'){features?.openScenes();return;}
    features?.hidePage();
    if (!['home','devices','history','detail','preferences','running'].includes(next)) return;
    if (!$('.lp-overlay').hidden) closeModal();
    view = next; root.dataset.view = next;
    $('.lp-homeview').hidden = next !== 'home';
    for (const name of ['devices','history','detail','preferences','running']) { const page = $('.lp-' + name + 'view'); if (page) page.hidden = name !== next; }
    $('.lp-brandtitle').textContent = '启动台';
    $$('[data-view]').forEach(b => { if (b.dataset.view === next) b.setAttribute('aria-current','page'); else b.removeAttribute('aria-current'); });
    if (next === 'devices') refreshDevices();
    if (next === 'history') loadHistory();
    if (next === 'preferences') renderPreferences();
    if (next === 'running') runningApps?.show();
    mobileLayout?.update();
    lastTouch = Date.now(); window.scrollTo({ top: 0, behavior: 'instant' }); icons();
  }
  function renderPreferences() {
    root.dataset.accent = ['purple','blue','green','orange'].includes(state.accent) ? state.accent : 'purple'; root.dataset.compact = state.compact;
    for (const [selector,key] of [['.lp-autoconnect','autoConnect'],['.lp-autodiscover','autoDiscover'],['.lp-sound','sound'],['.lp-compact','compact']]) $(selector).checked = !!state[key];
    $$('[data-accent]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.accent === state.accent)));
  }
  function renderDevices() {
    const list = $('.lp-computer-grid'); list.replaceChildren();
    if (!state.devices.length) { const empty = document.createElement('p'); empty.className = 'lp-history-empty'; empty.textContent = '还没有配对电脑，添加同一网络中的 Mac 或 Windows 开始使用。'; list.append(empty); }
    state.devices.forEach((d,index) => {
      const status = transient.get(d.id) || {}, metrics = status.metrics || {};
      const card = document.createElement('article'); card.className = 'lp-computer-card'; card.setAttribute('aria-current',String(index === state.selected));
      const main = document.createElement('div'); main.className = 'lp-computer-main';
      const art = document.createElement('span'); art.className = 'lp-computer-art'; art.append(icon(d.os === 'mac' ? 'laptop' : 'monitor'));
      const copy = document.createElement('div'); copy.className = 'lp-computer-copy';
      const online = document.createElement('span'); online.className = status.online ? 'lp-online' : 'lp-offline'; online.textContent = demo ? '演示设备' : status.online ? status.desktopSession?.available === false ? '已开机 · 等待登录' : '在线' : '未连接';
      const name = document.createElement('h2'); name.textContent = d.name; const description = document.createElement('p'); description.textContent = demo ? '仅展示界面，不控制电脑' : (d.os === 'mac' ? 'macOS' : 'Windows') + ' · ' + d.address.replace(/^https?:\/\//,'');
      copy.append(online,name,description); main.append(art,copy);
      const data = document.createElement('div'); data.className = 'lp-computer-metrics';
      const memory = Number.isFinite(metrics.memoryUsed) ? (metrics.memoryUsed / 1073741824).toFixed(1) + ' GB' : '—';
      for (const [value,label] of [[Number.isFinite(metrics.cpu) ? metrics.cpu + '%' : '—','CPU'],[memory,'已用内存'],[Number.isFinite(status.latency) ? status.latency + ' ms' : '—','响应时间']]) {
        const metric = document.createElement('div'); const strong = document.createElement('strong'); strong.textContent = value; const small = document.createElement('small'); small.textContent = label; metric.append(strong,small); data.append(metric);
      }
      const actions = document.createElement('div'); actions.className = 'lp-computer-actions';
      const select = document.createElement('button'); select.className = 'lp-localbutton' + (index === state.selected ? ' primary' : ''); select.textContent = index === state.selected ? '当前' : '切换'; select.addEventListener('click', () => { state.selected = index; render(); save(); poll(true); showView('home'); });
      const manage = document.createElement('button'); manage.className = 'lp-localbutton'; manage.textContent = '应用'; manage.setAttribute('aria-label','管理 ' + d.name + ' 的应用'); manage.addEventListener('click', () => { state.selected = index; render(); save(); openModal('manage',manage); });
      const wol = document.createElement('button'); wol.className = 'lp-localbutton'; wol.textContent = '设置'; wol.setAttribute('aria-label', d.name + ' 的连接设置'); wol.addEventListener('click', () => openConnectionSettings(d));
      select.setAttribute('aria-label',index===state.selected?'当前电脑':'切换到 '+d.name);
      for(const [button,image] of [[select,index===state.selected?'check':'arrow-right-left'],[manage,'app-window'],[wol,'settings']]){const text=document.createElement('span');text.textContent=button.textContent;button.replaceChildren(icon(image),text);button.title=button.getAttribute('aria-label');}
      actions.append(select,manage,wol);
      if (d.wakeOnLan?.enabled && !status.online) { const boot = document.createElement('button'); boot.className = 'lp-localbutton'; boot.textContent = wakeOnLan?.busy(d.id) ? '等待上线…' : '开机'; boot.disabled = !!wakeOnLan?.busy(d.id); boot.setAttribute('aria-label', '开机 ' + d.name);const text=document.createElement('span');text.textContent=boot.textContent;boot.replaceChildren(icon('ethernet-port'),text);boot.title='开机 '+d.name; boot.addEventListener('click', () => features?.sendWake(d)); actions.append(boot); }
      card.append(main,data,actions); list.append(card);
    });
    icons();
  }
  async function refreshDevices() {
    renderDevices();
    if (!demo) await Promise.allSettled(state.devices.map(async d => { try { await checkDevice(d); } catch (error) { transient.set(d.id,{ online:false, audio:{available:false}, error:error.message }); } }));
    updateStatus();
  }
  function dateLabel(value) {
    const when = new Date(value); if (!Number.isFinite(when.getTime())) return '时间未知';
    const today = new Date().toDateString() === when.toDateString();
    return (today ? '今天 ' : new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric'}).format(when) + ' ') + new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(when);
  }
  function historyRow(entry) {
    const row = document.createElement('div'); row.className = 'lp-history-row';
    const art = document.createElement('span'); art.className = 'lp-history-art'; art.append(icon(entry.status === 'failure' ? 'circle-alert' : guessIcon(entry.name)));
    const copy = document.createElement('div'); copy.className = 'lp-history-copy';
    const name = document.createElement('strong'); name.textContent = entry.name;
    const metadata = document.createElement('p'); metadata.textContent = dateLabel(entry.at) + ' · ' + (entry.mode === 'activated' ? '切换到应用' : entry.status === 'failure' ? '启动失败' : '启动应用');
    copy.append(name,metadata);
    if (entry.message) { const message = document.createElement('p'); message.textContent = entry.message; copy.append(message); }
    const badge = document.createElement('span'); badge.className = 'lp-result ' + (entry.status === 'failure' ? 'failure' : ''); badge.textContent = entry.status === 'failure' ? '失败' : '成功';
    const retry = document.createElement('button'); retry.className = 'lp-textbutton'; retry.textContent = '再次打开'; retry.setAttribute('aria-label','再次打开 ' + entry.name); retry.disabled = !current().online || demo; retry.addEventListener('click', () => launch({id:entry.appId,name:entry.name},retry));
    row.append(art,copy,badge,retry); return row;
  }
  function emptyHistory(container, text) { const empty = document.createElement('div'); empty.className = 'lp-history-empty'; empty.textContent = text; container.replaceChildren(empty); }
  function renderHistory() {
    const list = $('.lp-history-list'); list.replaceChildren();
    const query = $('.lp-history-search').value.trim().toLocaleLowerCase(), filter = $('.lp-history-filter').value;
    const filtered = historyEntries.filter(e => (!query || e.name.toLocaleLowerCase().includes(query)) && (!filter || e.status === filter));
    if (!filtered.length) emptyHistory(list, query || filter ? '没有符合筛选条件的记录' : '还没有启动记录。通过启动台打开应用后，会在这里留下记录。');
    else filtered.forEach(entry => list.append(historyRow(entry)));
    icons();
  }
  async function loadHistory() {
    const id = ++historyRequest, d = device(); historyEntries = [];
    $('.lp-history-description').textContent = d ? d.name + ' · 启动、切换与失败记录' : '选择电脑后查看记录';
    $('.lp-history-clear').disabled = !d || demo;
    if (!d || demo) { emptyHistory($('.lp-history-list'),demo ? '演示模式不生成真实启动记录' : '请先配对一台电脑'); return; }
    emptyHistory($('.lp-history-list'),'正在读取电脑上的启动记录…');
    try { const data = await api('history?limit=200','GET',undefined,d); if (id !== historyRequest || d.id !== device()?.id) return; historyEntries = data.entries; renderHistory(); }
    catch (error) { if (id === historyRequest) emptyHistory($('.lp-history-list'), /接口不存在/.test(error.message) ? '请将电脑控制端升级到 0.3.0 后查看历史' : error.message); }
  }
  function openDetail(app) { detailApp = app; showView('detail'); loadDetail(); }
  async function loadDetail() {
    const d = device(), app = detailApp; if (!d || !app) return;
    $('.lp-detail-name').textContent = app.name; $('.lp-detail-device').textContent = appKind(app) + ' · ' + d.name;
    $('.lp-detail-art').replaceChildren(icon(app.icon || guessIcon(app.name))); $('.lp-detail-status').textContent = demo ? '演示应用' : '正在读取';
    $('.lp-detail-last').textContent = '暂无记录'; $('.lp-detail-count').textContent = '—'; $('.lp-detail-launch').disabled = !current().online || demo;
    emptyHistory($('.lp-detail-history'), demo ? '演示模式不生成真实记录' : '正在读取…'); icons();
    if (demo) return;
    const results = await Promise.allSettled([api('app-state?appId=' + encodeURIComponent(app.id),'GET',undefined,d),api('history?appId=' + encodeURIComponent(app.id) + '&limit=1000','GET',undefined,d)]);
    if (detailApp?.id !== app.id || device()?.id !== d.id) return;
    const running = results[0].status === 'fulfilled' ? results[0].value.running : null;
    $('.lp-detail-status').textContent = running === true ? '正在运行' : running === false ? '尚未运行' : '暂无法读取'; $('.lp-detail-launch').textContent = running ? '切换到应用' : '启动应用';
    if (results[1].status === 'fulfilled') {
      const data = results[1].value; const lastSuccess = data.entries.find(e => e.status === 'success'); $('.lp-detail-count').textContent = String(data.total); $('.lp-detail-last').textContent = lastSuccess ? dateLabel(lastSuccess.at) : '暂无成功记录';
      const container = $('.lp-detail-history'); container.replaceChildren(); if (!data.entries.length) emptyHistory(container,'还没有该应用的启动记录'); else data.entries.slice(0,8).forEach(e => container.append(historyRow(e)));
    } else emptyHistory($('.lp-detail-history'),results[1].reason.message);
    icons();
  }
  function nativeDiscovery() {
    return new Promise((resolve,reject) => {
      const id = 'discovery-' + (++sequence), timer = setTimeout(() => { callbacks.delete(id); reject(new Error('搜索超时，请确认 Wi-Fi 连接后重试')); },10000);
      callbacks.set(id,{resolve,reject,timer}); native.discover(id);
    });
  }
  function renderDiscoveryStatus() {
    const searching = discoveryPhase === 'searching';
    const selected = discovered.find(c => c.id === selectedDiscoveryId && c.address === $('.lp-address').value);
    $('.lp-discovery-panel').dataset.state = discoveryPhase;
    $('.lp-discovery-panel').setAttribute('aria-busy',String(searching));
    $('.lp-discover-refresh').disabled = searching;
    $('.lp-discover-refresh').setAttribute('aria-busy',String(searching));
    $('.lp-discover-label').textContent = searching ? '搜索中' : discoveryPhase === 'idle' ? '搜索电脑' : '重新搜索';
    $('.lp-discovery-loading').hidden = !searching;
    $('.lp-discovery-empty').hidden = discoveryPhase !== 'done' || discovered.length > 0;
    $('.lp-found-list').hidden = searching || !discovered.length;
    $('.lp-discovery-status').textContent = searching ? '正在搜索同一网络的电脑…' : discoveryPhase === 'error' ? discoveryError : selected ? '已选择电脑，地址已填入，请输入配对码' : discoveryPhase === 'done' ? (discovered.length ? '找到 ' + discovered.length + ' 台电脑，点击选择' : '搜索完成，暂未发现电脑') : '自动发现同一局域网的控制端';
  }
  function discoveredState(computer) {
    const paired = !demo && state.devices.find(d => d.id === computer.id);
    return paired ? (transient.get(paired.id)?.online ? '已连接' : '已配对 · 未连接') : '未配对';
  }
  async function useDiscovered(computer, button) {
    const paired = !demo && state.devices.find(d => d.id === computer.id);
    if (paired) {
      button.disabled = true;
      try {
        if (paired.address !== computer.address) await reconnectFound(computer, true);
        else await checkDevice(paired);
        if (paired.address !== computer.address) throw new Error('电脑身份验证失败，请重新配对');
        state.selected = state.devices.indexOf(paired); save(); render(); closeModal(); showView('home'); toast('已连接 ' + paired.name); return;
      } catch (error) { toast('原配对连接失败，请输入配对码重新连接', 'warning'); }
      finally { button.disabled = false; }
    }
    selectedDiscoveryId = computer.id; $('.lp-address').value = computer.address; $('.lp-trustdetails').open=false; fillPairIdentity(computer); $('.lp-pairname').value = computer.name; renderDiscovered(); $('.lp-code').focus({preventScroll:true});
  }
  function renderDiscovered() {
    const list = $('.lp-found-list'); list.replaceChildren();
    for (const computer of discovered) {
      const selected = computer.id === selectedDiscoveryId && $('.lp-address').value === computer.address;
      const connection = discoveredState(computer);
      const button = document.createElement('button'); button.type = 'button'; button.className = 'lp-found-computer'; button.setAttribute('aria-label',(selected ? '已选择 ' : '选择 ') + computer.name); button.setAttribute('aria-pressed',String(selected));
      const deviceIcon = document.createElement('span'); deviceIcon.className = 'lp-found-icon'; deviceIcon.append(icon(computer.os === 'mac' ? 'laptop':'monitor'));
      const copy = document.createElement('span'); copy.className = 'lp-found-copy'; const name = document.createElement('strong'); name.textContent = computer.name; const badge = document.createElement('span'); badge.className = 'lp-found-badge'; badge.dataset.connected = String(connection === '已连接'); badge.textContent = connection; const address = document.createElement('small'); address.textContent = computer.address; copy.append(name,badge,address);
      const choice = document.createElement('span'); choice.className = 'lp-found-choice'; choice.append(icon(connection === '已连接' ? 'check' : selected ? 'circle-check' : 'circle'));
      button.append(deviceIcon,copy,choice);
      button.setAttribute('aria-label', computer.name + '，' + connection + (connection === '未配对' ? '，选择并配对' : '，点击连接'));
      button.addEventListener('click', () => useDiscovered(computer,button)); list.append(button);
    }
    renderDiscoveryStatus(); icons();
  }
  async function reconnectFound(computer, manual = false) {
    const d = state.devices.find(item => item.id === computer.id);
    if (!d || demo || (!manual && (!state.autoConnect||d.autoReconnect===false)) || !d.publicKey || d.address === computer.address || !LaunchpadConnection.privateAddress(computer.address)) return;
    const nonce = [...crypto.getRandomValues(new Uint8Array(32))].map(v => v.toString(16).padStart(2,'0')).join('');
    const response = await request(computer.address,'info?challenge=' + nonce,undefined,'GET',undefined,d);
    if (!await LaunchpadConnection.verifyIdentity(d.publicKey,d.id,nonce,response)) return;
    const candidate = {...d,address:computer.address};
    await checkDevice(candidate); d.address = computer.address; save(); updateStatus();
    if (!manual && device()?.id === d.id) toast('已重新找到 ' + d.name + '，连接地址已更新');
  }
  async function scanComputers(visible = false) {
    if (discoveryPromise) { renderDiscoveryStatus(); return discoveryPromise; }
    lastScan = Date.now(); discoveryPhase = 'searching'; discoveryError = ''; discovered = []; renderDiscovered();
    discoveryPromise = (async () => {
      try {
        let data;
        if (native?.discover) data = await nativeDiscovery();
        else {
          if (device() && !demo && current().online) data = await api('discover');
          else if (location.protocol === 'http:') { const own = await request(location.origin,'info'); data = {computers:[{...own,address:location.origin}]}; }
          else data = {computers:[]};
        }
        discovered = [...new Map((data.computers || []).filter(c => typeof c.id === 'string' && typeof c.name === 'string' && LaunchpadConnection.privateAddress(c.address)).map(c => [c.id,c])).values()];
        discoveryPhase = 'done'; renderDiscovered();
        if (state.autoConnect) void Promise.allSettled(discovered.map(reconnectFound));
      } catch (error) { discoveryPhase = 'error'; discoveryError = /JSON|Unexpected|json\b/i.test(error.message) ? '搜索信息暂时无法读取，请重试或手动填写地址' : error.message; renderDiscovered(); }
      finally { discoveryPromise = null; renderDiscoveryStatus(); }
    })();
    return discoveryPromise;
  }
  function playFeedback() {
    if (!state.sound || !audioContext || audioContext.state !== 'running') return;
    const tone = audioContext.createOscillator(), gain = audioContext.createGain(); tone.frequency.value = 620; gain.gain.setValueAtTime(.03,audioContext.currentTime); gain.gain.exponentialRampToValueAtTime(.001,audioContext.currentTime+.09); tone.connect(gain).connect(audioContext.destination); tone.start(); tone.stop(audioContext.currentTime+.1);
  }
  function updateRanges() {
    $$('input[type="range"]').forEach(input => {
      const min = Number(input.min) || 0, max = Number(input.max) || 100;
      input.style.setProperty('--range-fill', Math.max(0, Math.min(100, (Number(input.value) - min) / (max - min) * 100)) + '%');
    });
  }
  function initializeFigmaControls() {
    const make = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; };
    const row = (title, description, control) => {
      const r = make('div', 'lp-display-row'), copy = make('div', 'lp-display-copy');
      if (control.matches('input, select, button')) control.setAttribute('aria-label', title);
      copy.append(make('strong', '', title), make('small', '', description)); r.append(copy, control); return r;
    };
    const general = $('[data-pref-pane="general"]');
    const appearanceButton = general.querySelector('[data-open="appearance"]');
    appearanceButton.closest('.lp-setting-row').remove();
    appearanceButton.classList.add('lp-appearance-trigger'); appearanceButton.removeAttribute('data-open');
    appearanceButton.textContent = '打开背景与外观设置 →';
    const generalFooter = make('div', 'lp-preferences-footer');
    const history = make('button', 'lp-localbutton', '查看启动历史 →'); history.dataset.view = 'history';
    const manage = $('.lp-settingsbody > .lp-managebutton');
    manage.className = 'lp-localbutton';
    generalFooter.append(history, manage); general.append(generalFooter);
    const display = $('[data-pref-pane="display"] .lp-settingsbody');
    const theme = $('.lp-theme'), schedule = $('.lp-schedule'), direction = $('.lp-direction'), idle = $('.lp-idle'), awake = $('.lp-awake'), particles = $('.lp-particlecheck');
    const saver = $('.lp-saver-style'), custom = $('.lp-saver-custom'), caption = $('.lp-saver-caption').closest('label'), clock = $('.lp-saver-clock');
    const brightness = $('.lp-brightness-controls'), screenHint = $('.lp-screenhint'), preview = $('.lp-preview-sleep');
    const dimValue = $('.lp-dim-value'); dimValue.classList.add('lp-sr-only'); brightness.append(dimValue);
    const themes = make('div', 'lp-theme-choices');
    theme.setAttribute('aria-label', '界面主题'); saver.setAttribute('aria-label', '屏保样式');
    themes.setAttribute('role', 'group'); themes.setAttribute('aria-label', '界面主题');
    theme.hidden = true; themes.append(theme);
    for (const [value,label] of [['dark','深色'],['light','浅色'],['system','跟随系统'],['auto','按时间']]) {
      const b = make('button', 'lp-choice', label); b.type = 'button'; b.dataset.themeChoice = value;
      b.addEventListener('click', () => { theme.value = value; theme.dispatchEvent(new Event('change')); }); themes.append(b);
    }
    const saverControls = make('div', 'lp-saver-controls'), saverChoices = make('div', 'lp-saver-choices');
    saver.hidden = true; saverChoices.append(saver);
    saverChoices.setAttribute('role', 'group'); saverChoices.setAttribute('aria-label', '屏保方案');
    for (const [value,label] of [['breath','呼吸时钟'],['clock','极简时钟'],['black','纯黑屏'],['custom','自定义']]) {
      const b = make('button', 'lp-saver-choice'); b.type = 'button'; b.dataset.saverChoice = value;
      b.append(make('span', 'lp-saver-preview', value === 'clock' ? '20:30' : ''), make('span', '', label));
      b.addEventListener('click', () => { saver.value = value; saver.dispatchEvent(new Event('change')); }); saverChoices.append(b);
    }
    saverControls.append(saverChoices, preview);
    const assets = make('div', 'lp-saver-assets'); assets.append(custom, caption);
    for (const [value,label] of [[180,'3 分钟'],[600,'10 分钟'],[900,'15 分钟'],[1800,'30 分钟']]) {
      const option = make('option', '', label); option.value = value; idle.append(option);
    }
    const switchSettings = make('div', 'lp-switch-settings');
    display.replaceChildren(
      row('界面主题', '选择启动台的显示方式', themes), schedule,
      row('屏幕方向', '控制启动台界面的显示方向', direction),
      row('保持屏幕常亮', '使用启动台时阻止设备自动锁屏', awake),
      row('屏保方案', '选择闲置时使用的屏保', saverControls), assets,
      row('显示时钟', '在屏保中显示当前时间', clock),
      row('屏保亮度', '调整屏保显示亮度', brightness),
      row('自动启动屏保', '设备无操作后进入当前选中的屏保', idle),
      row('背景微粒', '显示当前选择的背景动效', particles), switchSettings,
      row('背景与外观', '选择动效、图片和卡片材质', appearanceButton), screenHint
    );
    root.addEventListener('input', e => { if (e.target.matches('input[type="range"]')) updateRanges(); });
  }
  initializeFigmaControls();
  $$('[data-view]').forEach(b => b.addEventListener('click',() => showView(b.dataset.view)));
  $$('[data-pref]').forEach(b => b.addEventListener('click',() => { $$('[data-pref]').forEach(t => t.setAttribute('aria-pressed',String(t === b))); $$('[data-pref-pane]').forEach(p => p.hidden = p.dataset.prefPane !== b.dataset.pref); }));
  for (const [selector,key] of [['.lp-autoconnect','autoConnect'],['.lp-autodiscover','autoDiscover'],['.lp-sound','sound'],['.lp-compact','compact']]) $(selector).addEventListener('change',e => { state[key] = e.target.checked; renderPreferences(); save(); if (key === 'autoConnect' && state.autoConnect) poll(true); });
  $$('[data-accent]').forEach(b => b.addEventListener('click',() => { state.accent = b.dataset.accent; renderPreferences(); save(); }));
  $('.lp-discover-refresh').addEventListener('click',() => scanComputers(true));
  $('.lp-trustinfo').addEventListener('input',()=>{$('.lp-trustconfirmed').checked=false;pairAutoIdentityAddress='';renderPairIdentity();});
  $('.lp-address').addEventListener('input',() => { let address;try{address=new URL($('.lp-address').value.trim()).origin;}catch{}if(pairAutoIdentityAddress&&pairAutoIdentityAddress!==address){$('.lp-trustinfo').value='';$('.lp-trustconfirmed').checked=false;pairAutoIdentityAddress='';}const known=address&&pairedForAddress(address);if(known?.publicKey&&!$('.lp-trustinfo').value.trim())fillPairIdentity({...known,address});else renderPairIdentity(); if (!discovered.some(c => c.id === selectedDiscoveryId && c.address === $('.lp-address').value)) selectedDiscoveryId = ''; renderDiscovered(); });
  $('.lp-refresh-devices').addEventListener('click',refreshDevices);
  $('.lp-history-refresh').addEventListener('click',loadHistory);
  $('.lp-history-search').addEventListener('input',renderHistory); $('.lp-history-filter').addEventListener('change',renderHistory);
  $('.lp-rename-device').addEventListener('click', async () => {
    const d=device(), name=$('.lp-device-name').value.trim(); if (!d) return;
    if (!name || name.length > 80) { $('.lp-manageerror').textContent='请填写 1–80 字的主机显示名称'; return; }
    $('.lp-rename-device').disabled=true;
    try {
      if (!demo) await api('name','POST',{name},d);
      d.name=name; d.computerName=name; save(); render(); renderManage(); toast('已更改主机显示名称');
    } catch(error) { $('.lp-manageerror').textContent=/接口不存在/.test(error.message)?'请先将电脑控制端升级到 0.3.2 后更改名称':error.message; }
    finally { $('.lp-rename-device').disabled=false; }
  });
  $('.lp-manage-add').addEventListener('click', e => openModal('app', e.currentTarget));
  $('.lp-detail-remove').addEventListener('click', () => removeApp(detailApp));
  $('.lp-detail-launch').addEventListener('click',() => launch(detailApp,$('.lp-detail-launch')));
  $('.lp-history-clear').addEventListener('click',async () => { if (!device() || demo || !confirm('清空 ' + device().name + ' 的所有启动记录？此操作无法撤销。')) return; try { await api('history','DELETE'); toast('已清空此电脑的启动历史'); loadHistory(); } catch (error) { toast(error.message, 'error'); } });
  root.addEventListener('pointerdown',() => { if (state.sound) { try { audioContext ||= new (window.AudioContext || window.webkitAudioContext)(); audioContext.resume(); } catch {} } });

  $$('[data-open]').forEach(b => b.addEventListener('click', () => openModal(b.dataset.open, b)));
  $('.lp-close').addEventListener('click', closeModal); $('.lp-overlay').addEventListener('click', e => { if (e.target === $('.lp-overlay')) closeModal(); });
  $('.lp-pairbody').addEventListener('submit', pair); $('.lp-appbody').addEventListener('submit', addApp);
  $$('[data-appmode]').forEach(b => b.addEventListener('click', () => setAppMode(b.dataset.appmode))); $('.lp-appsearch').addEventListener('input', renderCatalog);
  $('.lp-remove-device').addEventListener('click', async () => {
    const d = device(); if (!d) return;
    let offline = false;
    if (!demo) { try { await api('devices/' + d.deviceId, 'DELETE'); } catch (error) { offline = true; } }
    state.devices = state.devices.filter(item => item.id !== d.id); state.selected = 0; if (demo && !state.devices.length) demo = false; save(); render(); closeModal();
    if (offline) toast('已从本机移除。电脑离线，原授权可在电脑控制端撤销。');
  });
  $('.lp-theme').addEventListener('change', e => { state.theme = e.target.value; applyTheme(); save(); }); media.addEventListener('change', () => { if (state.theme === 'system') applyTheme(); });
  $('.lp-appearance-theme').addEventListener('change', e => { state.theme = e.target.value; applyTheme(); save(); });
  $('.lp-background-mask').addEventListener('change', e => { state.backgroundMask = e.target.value; appearance(); save(); });
  for (const [selector,key] of [['.lp-lightstart','lightStart'],['.lp-darkstart','darkStart']]) $(selector).addEventListener('change', e => { if (LaunchpadPrefs.minutes(e.target.value) === null) return; state[key] = e.target.value; applyTheme(); save(); });
  $('.lp-background-file').addEventListener('change', e => importMedia(e, 'background'));
  $('.lp-saver-file').addEventListener('change', e => importMedia(e, 'screensaver'));
  $('.lp-background-shade').addEventListener('input', e => { state.backgroundShade = Number(e.target.value); appearance(); }); $('.lp-background-shade').addEventListener('change', save);
  for (const [selector,key] of [['.lp-clear-background','background'],['.lp-clear-saver','screensaver']]) $(selector).addEventListener('click', async () => {
    if (mediaBusy || workspaces?.busy) return toast('请等待当前媒体或场景操作完成', 'warning');
    try { mediaBusy = true; await workspaceMedia.remove(mediaKey(key)); state.workspaceMedia = { ...state.workspaceMedia, [key]: false }; if (key === 'background') backgroundMedia = null; else { saverMedia = null; state.saverStyle = 'breath'; } save(); displayMedia(); }
    catch (error) { toast(error.message, 'error'); } finally { mediaBusy = false; }
  });
  $('.lp-saver-style').addEventListener('change', e => { state.saverStyle = e.target.value; renderSaver(); save(); });
  $('.lp-saver-clock').addEventListener('change', e => { state.saverClock = e.target.checked; renderSaver(); save(); });
  $('.lp-saver-caption').addEventListener('input', e => { state.saverCaption = e.target.value; save(); });
  for (const [selector, key, convert] of [['.lp-direction', 'direction', v => v], ['.lp-idle', 'idle', Number]]) $(selector).addEventListener('change', e => { state[key] = convert(e.target.value); save(); render(); screenPolicy(); });
  $('.lp-dim').addEventListener('input', e => { state.dim = saverBrightness(e.target.value); $('.lp-dim-number').value = state.dim; screenPolicy(); });
  $('.lp-dim').addEventListener('change', save);
  $('.lp-dim-number').addEventListener('input', e => {
    if (!e.target.value || !e.target.validity.valid) return;
    state.dim = saverBrightness(e.target.value); $('.lp-dim').value = state.dim; screenPolicy();
  });
  $('.lp-dim-number').addEventListener('change', e => {
    if (e.target.value) state.dim = saverBrightness(e.target.value);
    e.target.value = state.dim; $('.lp-dim').value = state.dim; screenPolicy(); save();
  });
  $('.lp-awake').addEventListener('change', e => { state.awake = e.target.checked; save(); screenPolicy(); });
  $('.lp-particlecheck').addEventListener('change', e => { state.particles = e.target.checked; appearance(); save(); });
  $('.lp-appearance-trigger').addEventListener('click', toggleAppearance); $('.lp-bgcurrent').addEventListener('click', toggleAppearance);
  $$('[data-background]').forEach(b => b.addEventListener('click', () => { state.background = b.dataset.background; state.particles = true; $('.lp-particlecheck').checked = true; appearance(); save(); }));
  $('.lp-intensity').addEventListener('input', e => { state.intensity = Number(e.target.value); appearance(); }); $('.lp-intensity').addEventListener('change', save);
  $('.lp-material').addEventListener('change', e => { state.surface = e.target.value; appearance(); save(); }); $('.lp-motion').addEventListener('change', e => { state.motion = e.target.checked; appearance(); save(); });
  $('.lp-sleepbutton').addEventListener('click', sleep); $('.lp-preview-sleep').addEventListener('click', sleep); $('.lp-sleep').addEventListener('click', wake);
  for (const event of ['wheel','touchmove']) document.addEventListener(event, e => {
    if (sleeping || root.dataset.sorting === 'true') e.preventDefault();
  }, {passive:false, capture:true});
  document.addEventListener('keydown', e => { if (sleeping && ['ArrowDown','ArrowUp','PageDown','PageUp','Home','End',' '].includes(e.key)) e.preventDefault(); }, true);
  const actionIds = { 锁屏: 'lock', 截图: 'screenshot', 显示桌面: 'desktop', 静音: 'mute' };
  $$('[data-action]').forEach(b => b.addEventListener('click', () => action(actionIds[b.dataset.action], b.dataset.action === '静音' ? !current().audio.muted : undefined)));
  $$('[data-media-action]').forEach(button => button.addEventListener('click', () => action(button.dataset.mediaAction)));
  volumeSync = new VolumeSync({
    send: async (target, value) => { if (demo) return; if (transient.get(target.id)?.audio?.muted) await api('action', 'POST', { action: 'mute', value: false }, target); await api('action', 'POST', { action: 'volume', value }, target); },
    confirm: (target, value) => { const status = transient.get(target.id); if (status?.audio) { status.audio.volume = value; status.audio.muted = false; } },
    error: (target, error) => { toast(error.message, 'error'); poll(); }, changed: updateStatus
  });
  $('.lp-volume').addEventListener('input', e => { if (!volumeDragging) volumeTarget = device(); volumeDragging = true; lastTouch = Date.now(); $('.lp-value').textContent = e.target.value; e.target.style.setProperty('--lp-level', e.target.value + '%'); volumeSync.push(Number(e.target.value), volumeTarget); });
  $('.lp-volume').addEventListener('change', e => { volumeDragging = false; volumeSync.push(Number(e.target.value), volumeTarget || device(), true); volumeTarget = null; });
  $('.lp-volume').addEventListener('pointercancel', e => { volumeDragging = false; volumeSync.push(Number(e.target.value), volumeTarget || device(), true); volumeTarget = null; });
  $('.lp-enterdemo').addEventListener('click', () => {
    if (!demo) {
      if (features?.busy || workspaces?.busy || sceneJobs?.busy || templates?.busy || mediaBusy) return toast('请等待当前操作结束后再进入演示', 'warning');
      workspaceModel?.capture(); demoSnapshot=structuredClone(state);
    }
    proTransport?.clear();
    releasePane?.suspend();
    demo = true; state.devices = [{ id: 'demo-mac', name: 'Mac mini · 示例', os: 'mac', apps: [{ id: 'a', name: 'Safari', icon: 'globe' }, { id: 'b', name: 'Visual Studio Code', icon: 'code-xml' }, { id: 'c', name: '终端', icon: 'terminal' }, { id: 'd', name: '访达', icon: 'folder' }] }, { id: 'demo-win', name: 'Windows · 示例', os: 'windows', apps: [{ id: 'e', name: 'Edge', icon: 'globe' }] }]; state.selected = 0;
    if (backgroundMedia) demoMedia.set('background', backgroundMedia); if (saverMedia) demoMedia.set('screensaver', saverMedia);
    state.workspaceState = undefined; state.workspaceMedia = { background: true, screensaver: true }; delete state.workspaceRecovery; delete state.workspaceMediaCleanup;
    workspaceModel = window.LaunchpadWorkspaceCore?.createStore(state, { persist: save }); workspaces?.resetForDemo(workspaceModel);
    state.devices.forEach(d => transient.set(d.id, { online: true, audio: { volume: 64, muted: false, available: true } })); render();
  });
  root.addEventListener('pointerdown', () => lastTouch = Date.now());
  root.addEventListener('keydown', e => {
    lastTouch = Date.now();
    if (e.key === 'Escape') { if (cancelAppDrag) { cancelAppDrag(); return; } if(features?.back())return; if (sleeping) wake(); else if (!$('.lp-overlay').hidden) closeModal(); }
    if (e.key === 'Tab' && !$('.lp-overlay').hidden) { const nodes = [...$('.lp-dialog').querySelectorAll('button,input,textarea,select,summary')].filter(n => !n.disabled && !n.closest('[hidden]') && (!n.closest('details:not([open])') || n.tagName==='SUMMARY')); const first = nodes[0], last = nodes[nodes.length - 1]; if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); } }
  });
  window.launchpadResume = () => { suspended = false; releasePane?.resume(); statusTask?.resume(); fileHub?.resume(); sceneJobs?.update(); atmosphere?.resume?.(); };
  window.launchpadSuspend = () => { wakeOnLan?.suspend(); suspended = true; accountClient?.suspend(); releasePane?.suspend(); mobileLayout?.close(); proTransport?.clear(); statusTask?.pause(); cancelAppDrag?.(); systemSort?.cancel(); features?.suspend(); fileHub?.suspend(); sceneJobs?.suspend(); atmosphere?.suspend?.(); };
  window.launchpadBack = () => { if(systemSort?.busy){systemSort.cancel();return;} if(mobileLayout?.back())return; if(features?.back())return; if (sleeping) wake(); else if (!$('.lp-overlay').hidden) closeModal(); else if (view !== 'home') showView('home'); else native?.backgroundApp(); };
  document.addEventListener('visibilitychange', () => {
    suspended = document.hidden;
    if (suspended) { wakeOnLan?.suspend(); accountClient?.suspend(); releasePane?.suspend(); mobileLayout?.close(); proTransport?.clear(); statusTask?.pause(); atmosphere?.suspend?.(); }
    else { releasePane?.resume(); statusTask?.resume(); atmosphere?.resume?.(); screenPolicy(); }
  });
  function tick() {
    const now = new Date(); const time = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }).format(now);
    if (state.theme === 'auto' && LaunchpadPrefs.resolveTheme('auto', media.matches, now, state.lightStart, state.darkStart) !== root.dataset.theme) applyTheme();
    $('.lp-time').textContent = time; $('.lp-sleepclock').textContent = time;
    $('.lp-sleepdate').textContent = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' }).format(now);
    if (!features?.screensaverBlocked && state.idle > 0 && Date.now() - lastTouch > state.idle * 1000 && !sleeping && $('.lp-overlay').hidden && $('.lp-appearance').hidden) sleep();
  }
  function attachSort(shell, app) {
    const d = device(), pad = shell.querySelector('.lp-pad'), rail = shell.parentElement;
    let drag = null;
    pad.setAttribute('aria-description', '点击启动；左右滑动浏览；长按后拖拽排序，拖到边缘继续滚动；Alt 加方向键调整位置');
    pad.setAttribute('aria-keyshortcuts', 'Alt+ArrowLeft Alt+ArrowRight Alt+ArrowUp Alt+ArrowDown');
    const focusApp = () => {
      const button = root.querySelector('[data-app-id="' + CSS.escape(app.id) + '"] .lp-pad');
      button?.focus({preventScroll: true});
      button?.scrollIntoView?.({block: 'nearest', inline: 'nearest'});
    };
    pad.addEventListener('keydown', e => {
      const delta = ['ArrowLeft','ArrowUp'].includes(e.key) ? -1 : ['ArrowRight','ArrowDown'].includes(e.key) ? 1 : 0;
      if (!e.altKey || !delta) return;
      e.preventDefault();
      const from = d.apps.findIndex(a => a.id === app.id), to = from + delta;
      if (to < 0 || to >= d.apps.length) return;
      d.apps.splice(to, 0, d.apps.splice(from, 1)[0]); save(); render(); focusApp();
    });
    const clearTarget = () => $$('.lp-drop-target').forEach(n => n.classList.remove('lp-drop-target'));
    function finish(commit = false) {
      if (!drag) return;
      const previous = drag;
      drag = null; cancelAppDrag = null;
      clearTimeout(previous.timer);
      cancelAnimationFrame(previous.frame);
      previous.layer?.remove();
      shell.classList.remove('lp-dragging');
      root.dataset.sorting = 'false'; clearTarget();
      if (pad.hasPointerCapture?.(previous.pointer)) pad.releasePointerCapture(previous.pointer);
      if (previous.active || previous.moved || !commit) appClickBlockedUntil = Date.now() + 500;
      if (commit && previous.pan === 'x' && previous.touch && performance.now() - previous.lastTime < 80) {
        let velocity = Math.max(-2, Math.min(2, previous.velocity || 0)), last = performance.now();
        const glide = now => {
          const elapsed = Math.min(32, now - last), before = rail.scrollLeft;
          last = now; rail.scrollLeft += velocity * elapsed; velocity *= Math.pow(.92, elapsed / 16);
          if (Math.abs(velocity) > .03 && rail.scrollLeft !== before && rail.isConnected)
            appScrollFrame = requestAnimationFrame(glide);
        };
        appScrollFrame = requestAnimationFrame(glide);
      }
      if (!commit || !previous.active || !previous.target || device()?.id !== d.id) return;
      const from = d.apps.findIndex(a => a.id === app.id), to = d.apps.findIndex(a => a.id === previous.target);
      if (from < 0 || to < 0 || from === to) return;
      d.apps.splice(to, 0, d.apps.splice(from, 1)[0]); save(); render(); focusApp();
    }
    function activate() {
      if (!drag || !shell.isConnected || device()?.id !== d.id) return finish();
      if (drag.moved) return;
      drag.active = true;
      document.getSelection()?.removeAllRanges();
      lastTouch = Date.now();
      shell.classList.add('lp-dragging'); root.dataset.sorting = 'true';
      pad.setPointerCapture?.(drag.pointer);
      const rect = shell.getBoundingClientRect();
      drag.layer = document.createElement('div');
      drag.layer.className = 'lp-apps lp-app-drag-layer';
      drag.layer.setAttribute('aria-hidden', 'true'); drag.layer.inert = true;
      drag.preview = shell.cloneNode(true);
      drag.preview.classList.remove('lp-dragging');
      drag.preview.removeAttribute('data-app-id');
      drag.preview.style.cssText = `left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px;`;
      drag.layer.append(drag.preview); root.append(drag.layer);
      drag.frame = requestAnimationFrame(autoScroll);
    }
    function updateTarget() {
      const g = drag, rect = rail.getBoundingClientRect();
      const x = rect.width > 0 ? Math.max(rect.left + 1, Math.min(rect.right - 1, g.clientX)) : g.clientX;
      const underPointer = document.elementsFromPoint ? document.elementsFromPoint(x, g.clientY) : [document.elementFromPoint(x, g.clientY)];
      if (underPointer.some(node => node?.closest('.lp-app-shell') === shell)) {
        clearTarget(); g.target = null; return;
      }
      let hit = underPointer.map(n => n?.closest('.lp-app-shell')).find(n => n && n !== shell && n.parentElement === rail);
      if (!hit && underPointer.some(n => n?.closest('.lp-add-card')?.parentElement === rail))
        hit = [...rail.querySelectorAll('.lp-app-shell')].filter(n => n !== shell).at(-1);
      if (!hit && rect.width > 0 && g.clientY >= rect.top && g.clientY <= rect.bottom) {
        hit = [...rail.querySelectorAll('.lp-app-shell')].filter(n => n !== shell)
          .map(node => ({node, rect: node.getBoundingClientRect()}))
          .filter(item => item.rect.right > rect.left && item.rect.left < rect.right)
          .sort((a, b) => Math.abs((a.rect.left + a.rect.right) / 2 - x) - Math.abs((b.rect.left + b.rect.right) / 2 - x))[0]?.node;
      }
      clearTarget();
      g.target = hit?.dataset.appId || null;
      if (hit) hit.classList.add('lp-drop-target');
    }
    function autoScroll(time) {
      const g = drag;
      if (!g?.active) return;
      const rect = rail.getBoundingClientRect(), edge = Math.min(48, rect.width / 4);
      const elapsed = Math.min(32, g.frameTime ? time - g.frameTime : 16);
      g.frameTime = time;
      if (g.moved && edge > 0 && g.clientY >= rect.top - 32 && g.clientY <= rect.bottom + 32) {
        const speed = g.clientX < rect.left + edge ? -Math.min(1, (rect.left + edge - g.clientX) / edge)
          : g.clientX > rect.right - edge ? Math.min(1, (g.clientX - rect.right + edge) / edge) : 0;
        const before = rail.scrollLeft;
        rail.scrollLeft += speed * elapsed * .8;
        if (before !== rail.scrollLeft) { lastTouch = Date.now(); updateTarget(); }
      }
      g.frame = requestAnimationFrame(autoScroll);
    }
    shell.addEventListener('pointerdown', e => {
      if (e.button !== 0 || e.isPrimary === false || e.target.closest('.lp-pad') !== pad) return;
      cancelAppDrag?.(); systemSort?.cancel(); appClickBlockedUntil = 0;
      cancelAnimationFrame(appScrollFrame);
      lastTouch = Date.now();
      drag = { x: e.clientX, y: e.clientY, clientX: e.clientX, clientY: e.clientY, scroll: rail.scrollLeft, pageScroll: window.scrollY, lastTime: performance.now(), velocity: 0, pan: null, pointer: e.pointerId, touch: e.pointerType !== 'mouse', active: false, moved: false, target: null };
      cancelAppDrag = () => finish();
      drag.timer = setTimeout(activate, 450);
      pad.setPointerCapture?.(drag.pointer);
    });
    shell.addEventListener('pointermove', e => {
      if (!drag || drag.pointer !== e.pointerId) return;
      const distance = Math.hypot(e.clientX - drag.x, e.clientY - drag.y);
      const now = performance.now(), elapsed = Math.max(1, now - drag.lastTime);
      drag.velocity = (drag.clientX - e.clientX) / elapsed;
      drag.lastTime = now;
      drag.clientX = e.clientX; drag.clientY = e.clientY;
      if (distance > 8) drag.moved = true;
      if (!drag.active) {
        if (drag.moved) {
          clearTimeout(drag.timer);
          drag.pan ||= drag.touch && Math.abs(e.clientY - drag.y) > Math.abs(e.clientX - drag.x) ? 'y' : 'x';
          e.preventDefault(); lastTouch = Date.now();
          if (drag.pan === 'x') rail.scrollLeft = drag.scroll - (e.clientX - drag.x);
          else window.scrollTo({top: drag.pageScroll - (e.clientY - drag.y), behavior: 'instant'});
        }
        return;
      }
      if (!drag?.active) return;
      e.preventDefault(); lastTouch = Date.now();
      drag.preview.style.transform = `translate(${e.clientX - drag.x}px, ${e.clientY - drag.y}px)`;
      updateTarget();
    });
    // Card panning is handled above, so a long hold cannot later become a native pan.
    shell.addEventListener('touchmove', e => { if (drag?.active) e.preventDefault(); }, {passive: false});
    shell.addEventListener('pointerup', e => { if (drag?.pointer === e.pointerId) finish(true); });
    shell.addEventListener('pointercancel', e => { if (drag?.pointer === e.pointerId) finish(); });
    shell.addEventListener('lostpointercapture', e => { if (drag?.pointer === e.pointerId) finish(); });
    shell.addEventListener('pointerleave', () => { if (drag && !drag.active && !pad.hasPointerCapture?.(drag.pointer)) finish(); });
    shell.addEventListener('dragstart', e => e.preventDefault());
    pad.addEventListener('contextmenu', e => {
      e.preventDefault();
      if (drag?.touch || drag?.active || Date.now() < appClickBlockedUntil) return;
      finish(); openDetail(app);
    });
  }
  $('.lp-apps').addEventListener('click', e => {
    if (e.detail !== 0 && Date.now() < appClickBlockedUntil) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
  $('.lp-apps').addEventListener('selectstart', e => e.preventDefault());
  $('.lp-apps').addEventListener('contextmenu', e => e.preventDefault());
  guardScrollClicks($('.lp-apps'));
  document.addEventListener('visibilitychange', () => { if (document.hidden) cancelAppDrag?.(); });
  window.addEventListener('blur', () => cancelAppDrag?.());
  window.addEventListener('pagehide', () => cancelAppDrag?.());
  fileHub=window.createLaunchpadFileHub?.({api,state,save,power,devices:()=>state.devices,native,callbacks,nextId:()=>String(++sequence),isDemo:()=>demo});
  wakeOnLan=window.LaunchpadWake?.createController({devices:()=>state.devices,statusFor:id=>transient.get(id),native,api,callbacks,nextId:()=>String(++sequence),checkDevice:checkWakeDevice,changed:updateStatus,notify:toast,isDemo:()=>demo,active:()=>!suspended&&!sleeping&&!document.hidden});
  features=window.createLaunchpadFeatures({root,api,fileHub,wakeOnLan,persistWake:saveTaskState,device,devices:()=>state.devices,statusFor:id=>transient.get(id),current,save,render,toast,icons,icon,guardScrollClicks,native,callbacks,nextId:()=>String(++sequence),state,showView,isDemo:()=>demo,touch:()=>lastTouch=Date.now(),openTemplates:()=>templates?.open(),openJobs:()=>sceneJobs?.open(),sceneNavigation:()=>workspaces?.sceneNavigation(),sceneConfiguration:()=>workspaces?.configurationPanel(),onPageChanged:()=>{systemSort?.cancel();mobileLayout?.update();}});
  runningApps=window.createLaunchpadRunningApps?.({root,api,device,power,isSleeping:()=>sleeping||suspended,devices:()=>state.devices,isDemo:()=>demo,state,save,icon,icons,toast,showView,touch:()=>lastTouch=Date.now(),selectDevice:id=>{const index=state.devices.findIndex(d=>d.id===id);if(index<0)return;state.selected=index;save();render();poll(true);}});
  licensing=window.createLaunchpadLicensing?.({root,api,device,state,save,licenseIdentity,isDemo:()=>demo,toast,onChanged:()=>void workspaces?.refresh()});
  accountClient=window.createLaunchpadAccountClient?.({bridge:licenseAccount,identity:licenseIdentity,isDemo:()=>demo,isSuspended:()=>suspended,deviceName:native?.deviceName||'我的平板',ensureConnected:async()=>{
    const target=device();if(!target?.publicKey)throw new Error('请先连接并配对电脑，再开始试用');
    const nonce=[...crypto.getRandomValues(new Uint8Array(32))].map(value=>value.toString(16).padStart(2,'0')).join('');
    const info=await api('info?challenge='+nonce,'GET',undefined,target);
    if(!await window.LaunchpadConnection.verifyIdentity(target.publicKey,target.id,nonce,info)||!/^\d+\.\d+\.\d+$/.test(info.version)||!info.capabilities?.includes('licensing'))throw new Error('请连接支持 Pro 的正式版电脑控制端；当前尚未开始试用');
  }});
  accountPane=window.createLaunchpadAccountPane?.({root,client:accountClient,supported:!!native?.licenseAccount,isDemo:()=>demo,toast,
    ...(typeof native?.saveFile==='function' ? {exportFile:exportJSONFile} : {}),
    synchronize:async(bundle,target)=>licensing.synchronize(bundle??await accountClient.run('bundle'),target),
    connectedTarget:()=>!suspended&&!sleeping&&!document.hidden&&current().online?device():null,
    changed:()=>{void workspaces?.refresh();},
    copy:async text=>{if(!native)return navigator.clipboard.writeText(text);return new Promise((resolve,reject)=>{const id='account-copy-'+(++sequence),timer=setTimeout(()=>{callbacks.delete(id);reject(new Error('复制未确认，请手动保存'));},10000);callbacks.set(id,{resolve,reject,timer});try{native.writeLocalClipboard(id,text);}catch(error){clearTimeout(timer);callbacks.delete(id);reject(error);}});}});
  releaseClient=window.createLaunchpadReleaseClient?.({bridge:releaseCatalog,localLicense,isDemo:()=>demo,isSuspended:()=>suspended});
  releasePane=window.createLaunchpadReleasePane?.({root,client:releaseClient,supported:!!native?.releaseCatalog,isDemo:()=>demo});
  try { workspaceModel=window.LaunchpadWorkspaceCore?.createStore(state, { persist: save }); }
  catch(error) { toast(error.message, 'error'); }
  workspaces=window.createLaunchpadWorkspaces?.({root,state,model:workspaceModel,api,device,localLicense,isDemo:()=>demo,toast,showPreferences:()=>showView('preferences'),media:workspaceMedia,
    openScenes:()=>showView('scenes'),
    ...(native && typeof native.shelf === 'function' ? { exportConfiguration:(name,value)=>fileHub.exportText(name,value) } : {}),
    isBusy:()=>sleeping||!!features?.busy||mediaBusy||!!templates?.busy||!!sceneJobs?.busy||!!systemSort?.busy||!!cancelAppDrag||!$('.lp-overlay').hidden,
    changed:async()=>{render();applyTheme();appearance();renderPreferences();renderSaver();await restoreMedia();save();poll(true);features?.refreshScenes();}});
  templates=window.createLaunchpadTemplates?.({root,state,devices:()=>state.devices,device,api,localLicense,isDemo:()=>demo,toast,showPreferences:()=>showView('preferences'),openScenes:()=>showView('scenes'),
    workspaceModel:()=>workspaceModel,isSuspended:()=>suspended||sleeping,isBusy:()=>sleeping||mediaBusy||!!features?.busy||!!workspaces?.busy||!!sceneJobs?.busy||!!systemSort?.busy||!!cancelAppDrag||!$('.lp-overlay').hidden,onDeployed:()=>{features?.render();icons();}});
  sceneJobs=window.createLaunchpadSceneJobs?.({root,state,api,localLicense,devices:()=>state.devices,device,isDemo:()=>demo,showPreferences:()=>showView('preferences'),toast,power,
    isNative:!!native,...(typeof native?.saveFile === 'function' ? { exportArchive:exportJSONFile } : {}),
    workspaceId:()=>workspaceModel?.activeId,persistConfirmed:saveTaskState,isSuspended:()=>sleeping||suspended,
    isBusy:()=>mediaBusy||!!features?.busy||!!workspaces?.busy||!!templates?.busy||!!systemSort?.busy||!!cancelAppDrag||!$('.lp-overlay').hidden});
  systemSort=window.createLaunchpadSystemSort?.({root,state,save,scope:()=>String(workspaceModel?.activeId)+':'+String(device()?.id),touch:()=>lastTouch=Date.now(),toast,cancelOther:()=>cancelAppDrag?.()});
  mobileLayout=window.createLaunchpadMobileLayout?.({root,device,current,showView,features,icon,icons,manageApps:()=>openModal('manage')});
  render(); renderSaver(); restoreMedia(); atmosphere = window.createAtmosphere(root, () => state); screenPolicy(); tick(); poll(); setInterval(tick, 1000);
  statusTask = power.schedule(12000, () => poll());
  if (suspended) { statusTask.pause(); fileHub?.suspend(); atmosphere?.suspend?.(); }
  if (state.autoDiscover && state.autoConnect && native) setTimeout(() => scanComputers(false), 1200);
})();
