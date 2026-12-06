'use strict';
window.createLaunchpadMobileLayout = function ({ root, device, current, showView, features, icon, icons, manageApps }) {
  const $ = selector => root.querySelector(selector);
  const button = (label, action, image) => {
    const element = document.createElement('button'); element.type = 'button'; element.className = 'lp-localbutton';
    if (image) element.append(icon(image));
    const text = document.createElement('span'); text.textContent = label; element.append(text);
    element.setAttribute('aria-label',label); element.title=label;
    element.addEventListener('click', action); return element;
  };
  root.dataset.mobileLayout = 'true';
  const selected = button('配对电脑', () => showView('devices'), 'monitor'); selected.classList.add('lp-mobile-device');
  const deviceName = selected.lastChild, deviceStatus = document.createElement('small'), deviceCopy = document.createElement('span');
  deviceCopy.className = 'lp-mobile-device-copy'; deviceCopy.append(deviceName, deviceStatus); selected.append(deviceCopy);
  const menu = document.createElement('dialog'); menu.className = 'lp-dialog lp-mobile-more-dialog';
  menu.setAttribute('aria-labelledby', 'lp-mobile-more-title');
  function close() { if (menu.open) menu.close(); }
  function fillMenu(title, items) {
    menu.replaceChildren();
    const heading = document.createElement('h2'); heading.id = 'lp-mobile-more-title'; heading.textContent = title; menu.append(heading);
    for (const [label, action] of items) menu.append(button(label, () => { close(); action(); }));
    menu.append(button('关闭', close));
  }
  function showMenu() {
    fillMenu('更多操作', [
      ['管理应用', manageApps], ['运行中应用', () => showView('running')],
      ['开机', () => features.wakeCurrent()],
      ...[['文字剪贴板', '.sf-tools [aria-label="文字剪贴板"]'], ['麦克风静音', '.sf-tools .sf-mic-button'],
        ['唤醒屏幕', '.sf-tools [aria-label="唤醒屏幕"]'], ['关机', '.sf-tools [aria-label="关机"]'],
        ['网站 / 文件夹', '.sf-shortcut-entry'], ['进入屏保', '.lp-sleepbutton'],
        ['偏好设置与 Pro', '.lp-tools [data-open="settings"]']].map(([label, selector]) => [label, () => $(selector)?.click()]),
      ['启动记录', () => showView('history')],
    ]); menu.showModal();
  }
  const more = button('更多', showMenu, 'ellipsis'); more.classList.add('lp-mobile-more');
  $('.lp-top').append(selected, more); root.append(menu);
  const appManagement = button('管理应用', manageApps, 'sliders-horizontal'); appManagement.classList.add('lp-mobile-app-manage');
  $('.lp-app-sectiontitle').append(appManagement);
  const navigation = document.createElement('nav'); navigation.className = 'lp-mobile-nav'; navigation.setAttribute('aria-label', '主要导航');
  for (const [label, action, image] of [
    ['控制', () => showView('home'), 'sliders-horizontal'],
    ['场景', () => showView('scenes'), 'layers'],
    ['文件', () => device() ? features.openTool('files') : showView('devices'), 'files'],
  ]) navigation.append(button(label, () => { close(); action(); }, image));
  root.append(navigation);
  // Narrow layouts use the same controls; no theme, pairing or configuration changes.
  const narrow = window.matchMedia('(max-width:650px)');
  narrow.addEventListener?.('change', close);
  function update() {
    const target = device(), online = current()?.online;
    const label = target ? target.name : '配对电脑';
    if (deviceName.textContent !== label) deviceName.textContent = label;
    deviceStatus.textContent = !target ? '未连接电脑' : online ? '在线' : '未连接';
    selected.setAttribute('aria-label', target ? `当前电脑：${label}，${online ? '在线' : '未连接'}，选择或管理电脑` : '配对电脑');
    selected.title=selected.getAttribute('aria-label');
    selected.dataset.online = String(!!online);
    const view = root.dataset.view;
    const active = features.toolMode === 'files' ? 2 : view === 'home' ? 0 : view === 'scenes' ? 1 : -1;
    [...navigation.children].forEach((entry, index) => entry.setAttribute('aria-current', index === active ? 'page' : 'false'));
  }
  icons(); update();
  return { update, close, back() { if (!menu.open) return false; close(); return true; } };
};
