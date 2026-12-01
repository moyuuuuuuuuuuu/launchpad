(() => {
  'use strict';

  window.createLaunchpadAVSharing = ({ root, state, device, devices, online, save, icon, icons, openGeneral, touch, api, isDemo = () => false }) => {
    const stored = state.avSharing || {};
    const prefs = state.avSharing = {
      microphoneEnabled: stored.transportVersion === 1 && stored.microphoneEnabled === true,
      speakerEnabled: stored.transportVersion === 1 && stored.speakerEnabled === true,
      cameraEnabled: stored.transportVersion === 1 && stored.cameraEnabled === true,
      transportVersion: 1,
      autoFollow: stored.autoFollow !== false,
      microphoneHostId: typeof stored.microphoneHostId === 'string' ? stored.microphoneHostId : '',
      speakerHostId: typeof stored.speakerHostId === 'string' ? stored.speakerHostId : '',
      cameraHostId: typeof stored.cameraHostId === 'string' ? stored.cameraHostId : '',
    };
    const channels = [
      { key: 'microphone', name: '麦克风', icon: 'mic' },
      { key: 'speaker', name: '扬声器', icon: 'volume-2' },
      { key: 'camera', name: '相机', icon: 'video' },
    ];
    let anchor = null, menuHostId = '', popupSignature = '';
    let transport;
    const runtime = {};
    const note = '扬声器共享电脑当前播放的声音，本地也可能继续播放；麦克风和相机需对应组件。';
    const make = (tag, cls, text) => {
      const node = document.createElement(tag);
      if (cls) node.className = cls;
      if (text) node.textContent = text;
      return node;
    };
    const popup = make('section', 'lp-av-popover');
    popup.id = 'lp-av-popover'; popup.hidden = true;
    popup.setAttribute('role', 'dialog'); popup.setAttribute('aria-label', '平板音视频');
    root.append(popup);
    let installQueue = Promise.resolve();
    function confirmInstallation({ channel, host, signal }) {
      const ask = () => new Promise(resolve => {
        if (signal.aborted) { resolve(false); return; }
        const dialog = make('dialog', 'lp-av-install');
        const title = make('h2', '', '安装音视频组件');
        title.id = 'lp-av-install-title'; dialog.setAttribute('aria-labelledby', title.id);
        const name = channel === 'camera' ? '相机' : '音频';
        const copy = make('p', '', '首次使用需要在“' + host.name + '”安装启动台虚拟' + name + '组件。继续后，请到这台电脑确认系统安装提示。安装完成后再开始连接。');
        const actions = make('div', 'lp-av-install-actions');
        const cancel = make('button', '', '暂不开启'), install = make('button', '', '在电脑上安装');
        cancel.type = install.type = 'button'; actions.append(cancel, install); dialog.append(title, copy, actions); root.append(dialog);
        let settled = false;
        const finish = value => { if (settled) return; settled = true; signal.removeEventListener('abort', abort); dialog.close(); dialog.remove(); resolve(value); };
        const abort = () => finish(false);
        cancel.addEventListener('click', () => finish(false)); install.addEventListener('click', () => finish(true));
        dialog.addEventListener('cancel', event => { event.preventDefault(); finish(false); });
        signal.addEventListener('abort', abort, { once: true });
        dialog.showModal(); cancel.focus();
      });
      const pending = installQueue.catch(() => {}).then(ask); installQueue = pending; return pending;
    }

    function normalizeTargets() {
      const list = devices(), selected = device()?.id || list[0]?.id || '';
      let changed = false;
      for (const { key } of channels) {
        const field = key + 'HostId';
        const target = prefs.autoFollow || !list.some(d => d.id === prefs[field]) ? selected : prefs[field];
        if (prefs[field] !== target) { prefs[field] = target; changed = true; }
      }
      return changed;
    }
    normalizeTargets();

    const preferences = make('section', 'lp-av-preferences');
    preferences.setAttribute('aria-label', '音视频共享');
    const heading = make('h2', 'lp-av-settings-title', '音视频共享');
    preferences.append(heading);
    function setting(field, title, description) {
      const row = make('label', 'lp-setting-row');
      const copy = make('span'); copy.append(make('strong', '', title), make('small', '', description));
      const input = make('input'); input.type = 'checkbox'; input.dataset.avField = field;
      input.setAttribute('aria-label', title); row.append(copy, input); preferences.append(row);
    }
    setting('microphoneEnabled', '启用平板麦克风', '默认关闭，由你手动开启。');
    setting('speakerEnabled', '启用平板扬声器', '默认关闭，将电脑当前播放的声音传到平板，无需安装声卡驱动。');
    setting('cameraEnabled', '启用平板相机', '默认关闭，可与麦克风单独开启。');
    setting('autoFollow', '音视频自动跟随设备切换', '默认开启；关闭后保持原目标，需手动切换。');
    preferences.append(make('p', 'lp-av-note', note));
    const general = root.querySelector('[data-pref-pane="general"]');
    general.insertBefore(preferences, general.querySelector('.lp-preferences-footer'));

    function status(host, key) {
      if (!prefs[key + 'Enabled']) return '未开启';
      if (prefs[key + 'HostId'] !== host.id) return '未选择此电脑';
      if (isDemo()) return '演示中，不传输音视频';
      if (!online(host.id)) return '电脑离线';
      const report = runtime[key];
      if (report?.state === 'setup') return '等待确认安装';
      if (report?.state === 'installing') return '请在电脑上完成安装';
      return report?.state === 'connected' ? '已连接' : report?.state === 'error' ? report.error : '等待音视频连接';
    }
    function close(restoreFocus = false) {
      const previous = anchor;
      popup.hidden = true;
      if (anchor) anchor.setAttribute('aria-expanded', 'false');
      anchor = null; menuHostId = ''; popupSignature = '';
      if (restoreFocus && previous?.isConnected) previous.focus();
    }
    function position() {
      if (!anchor?.isConnected || popup.hidden) return;
      const bounds = anchor.getBoundingClientRect();
      const width = document.documentElement.clientWidth || window.innerWidth;
      const height = window.innerHeight;
      popup.style.maxHeight = Math.max(120, height - 24) + 'px';
      popup.style.left = Math.max(12, Math.min(bounds.left, width - popup.offsetWidth - 12)) + 'px';
      const below = bounds.bottom + 8;
      popup.style.top = Math.max(12, below + popup.offsetHeight <= height - 12 ? below : bounds.top - popup.offsetHeight - 8) + 'px';
    }
    function renderPopup() {
      const focusedField = popup.contains(document.activeElement) ? document.activeElement.dataset.avField : '';
      popup.replaceChildren();
      const head = make('div', 'lp-av-popup-head');
      const title = make('h2', '', '平板音视频');
      const dismiss = make('button', 'lp-iconbtn'); dismiss.type = 'button';
      dismiss.setAttribute('aria-label', '关闭音视频菜单'); dismiss.append(icon('x'));
      dismiss.addEventListener('click', () => close(true)); head.append(title, dismiss);
      const mode = make('p', 'lp-av-mode', prefs.autoFollow ? '自动跟随当前电脑' : '手动选择连接目标');
      popup.append(head, mode);
      for (const channel of channels) {
        const row = make('div', 'lp-av-channel');
        const label = make('label', 'lp-setting-row');
        const target = devices().find(d => d.id === prefs[channel.key + 'HostId']);
        const copy = make('span'); copy.append(make('strong', '', channel.name), make('small', '', prefs[channel.key + 'Enabled'] && target ? status(target, channel.key) : channel.key === 'speaker' ? '已关闭 · 不播放' : '已关闭 · 不采集'));
        const input = make('input'); input.type = 'checkbox'; input.checked = prefs[channel.key + 'Enabled'];
        input.dataset.avField = channel.key + 'Enabled'; input.setAttribute('aria-label', '启用' + channel.name + '共享');
        label.append(copy, input); row.append(label);
        if (prefs[channel.key + 'Enabled']) {
          const route = make('div', 'lp-av-route');
          const routeLabel = make('span', '', channel.key === 'speaker' ? '声音来源' : '连接目标'); route.append(routeLabel);
          if (prefs.autoFollow) {
            const target = devices().find(d => d.id === prefs[channel.key + 'HostId']);
            route.append(make('span', 'lp-av-target', target ? target.name + (online(target.id) ? '' : '（离线）') : '尚未配对电脑'));
          } else {
            const select = make('select'); select.dataset.avField = channel.key + 'HostId';
            select.setAttribute('aria-label', channel.name + '连接目标');
            for (const host of devices()) {
              const option = make('option', '', host.name + (online(host.id) ? '' : '（离线）'));
              option.value = host.id; select.append(option);
            }
            select.value = prefs[channel.key + 'HostId']; route.append(select);
          }
          row.append(route);
        }
        popup.append(row);
      }
      popup.append(make('p', 'lp-av-note', note));
      const settings = make('button', 'lp-av-settings-link', '共享设置'); settings.type = 'button';
      settings.append(icon('chevron-right'));
      settings.addEventListener('click', () => { close(); openGeneral(); }); popup.append(settings);
      icons(); position();
      if (focusedField) popup.querySelector('[data-av-field="' + focusedField + '"]')?.focus();
    }
    function update() {
      if (normalizeTargets()) save();
      for (const host of devices()) {
        const group = [...root.querySelectorAll('.lp-device-with-av')].find(n => n.dataset.avHost === host.id);
        if (!group) continue;
        group.dataset.selected = String(device()?.id === host.id);
        const badges = group.querySelector('.lp-av-badges');
        badges.setAttribute('aria-label', host.name + '，' + channels.map(c => c.name + status(host, c.key)).join('，') + '，打开音视频菜单');
        for (const channel of channels) {
          const enabled = prefs[channel.key + 'Enabled'] && prefs[channel.key + 'HostId'] === host.id;
          const mark = badges.querySelector('[data-av-channel="' + channel.key + '"]');
          mark.dataset.requested = String(enabled);
          mark.dataset.enabled = String(enabled && (isDemo() || runtime[channel.key]?.state === 'connected'));
          mark.title = channel.name + '：' + status(host, channel.key);
        }
      }
      for (const input of preferences.querySelectorAll('[data-av-field]')) input.checked = prefs[input.dataset.avField];
      transport?.reconcile(isDemo() ? {} : prefs);
      if (popup.hidden) return;
      if (!anchor?.isConnected || root.dataset.view !== 'home' || !devices().some(d => d.id === menuHostId)) { close(); return; }
      const signature = JSON.stringify([prefs, runtime, devices().map(d => [d.id, d.name, online(d.id)])]);
      if (signature !== popupSignature) { popupSignature = signature; renderPopup(); }
    }
    function attachDevice(host, button) {
      const group = make('div', 'lp-device-with-av'); group.dataset.avHost = host.id;
      button.replaceWith(group); group.append(button);
      const badges = make('button', 'lp-av-badges'); badges.type = 'button';
      badges.setAttribute('aria-expanded', 'false'); badges.setAttribute('aria-controls', popup.id);
      for (const channel of channels) {
        const mark = make('span', 'lp-av-badge-icon'); mark.dataset.avChannel = channel.key;
        mark.append(icon(channel.icon)); badges.append(mark);
      }
      badges.addEventListener('click', () => {
        touch();
        if (anchor === badges && !popup.hidden) { close(true); return; }
        close(); anchor = badges; menuHostId = host.id;
        popup.hidden = false; badges.setAttribute('aria-expanded', 'true'); update();
        popup.querySelector('input')?.focus();
      });
      group.append(badges);
    }
    function change(event) {
      const field = event.target.dataset.avField;
      if (!field) return;
      if (['microphoneEnabled', 'speakerEnabled', 'cameraEnabled', 'autoFollow'].includes(field)) {
        prefs[field] = event.target.checked;
        if (field !== 'autoFollow' && prefs[field] && !prefs.autoFollow && menuHostId) {
          prefs[field.replace('Enabled', 'HostId')] = menuHostId;
        }
      } else if (!prefs.autoFollow && ['microphoneHostId', 'speakerHostId', 'cameraHostId'].includes(field) && devices().some(d => d.id === event.target.value)) {
        prefs[field] = event.target.value;
      } else return;
      normalizeTargets(); save(); touch(); update();
    }
    preferences.addEventListener('change', change); popup.addEventListener('change', change);
    document.addEventListener('pointerdown', event => {
      if (!popup.hidden && !popup.contains(event.target) && !anchor?.contains(event.target)) close();
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !popup.hidden) { event.preventDefault(); close(true); }
    });
    window.addEventListener('resize', position);
    document.addEventListener('scroll', event => { if (!popup.contains(event.target)) close(); }, true);
    if (api && window.createLaunchpadAVTransport) transport = window.createLaunchpadAVTransport({ request:api, hosts:devices, onNeedsInstall:confirmInstallation, onState:(channel, report)=>{
      runtime[channel]=report;
      if (report.state === 'cancelled') { prefs[channel + 'Enabled'] = false; save(); }
      update();
    } });
    const suspend = () => { for (const channel of channels) prefs[channel.key + 'Enabled'] = false; save(); close(); update(); };
    const previousSuspend = window.launchpadSuspend;
    window.launchpadSuspend = () => { suspend(); previousSuspend?.(); };
    window.addEventListener('pagehide', suspend);
    document.addEventListener('visibilitychange', () => { if (document.hidden) suspend(); });
    return { attachDevice, update, close, preferences };
  };
})();
