window.createLaunchpadWakeUI = function (context) {
  'use strict';
  const { modal, closeDialog, el, button, field, input, select, devices, device, native, api, toast, render, wake, isDemo, persistWake } = context;
  let opening = 0;
  async function send(target) {
    try { await wake.send(target); } catch (error) { toast(error.message, 'error'); }
  }
  function open(target = device()) {
    if (!target) return toast('请先配对电脑，再设置网络唤醒', 'info');
    const body = modal('开机设置 · ' + target.name, 'wake-on-lan');
    const generation = ++opening;
    let saved = false;
    const active = () => generation === opening && body.isConnected && !saved && devices().includes(target);
    const settings = target.wakeOnLan || {}, direct = typeof native?.wakeOnLan === 'function';
    body.append(el('p', 'lp-note', '电脑须接网线并保留电源，在 BIOS 和网卡设置中启用网络唤醒。不同电脑对睡眠、休眠和关机唤醒的支持不同。'));
    const enabled = input('', 'checkbox'); enabled.checked = settings.enabled === true;
    const mac = input(settings.mac || ''); mac.placeholder = '00:11:22:33:44:55'; mac.maxLength = 32; mac.autocomplete = 'off'; mac.spellcheck = false;
    const broadcast = input(settings.broadcast === 'auto' ? '' : settings.broadcast || ''); broadcast.placeholder = '留空自动选择发送设备的广播子网'; broadcast.maxLength = 15; broadcast.inputMode = 'decimal';
    const port = select([['9', 'UDP 9（默认）'], ['7', 'UDP 7']], String(settings.port || 9));
    const entries = [['local', direct ? '本机直接发送' : '本机直接发送（当前客户端不支持）'], ...devices().filter(d => d.id !== target.id).map(d => [d.id, d.name + ' · 代发'])];
    const via = select(entries, settings.via || (direct ? 'local' : entries[1]?.[0] || 'local'));
    via.options[0].disabled = !direct;
    if (settings.via && !entries.some(([id]) => id === settings.via)) { const option = el('option', '', '原代发电脑已移除，请重新选择'); option.value = settings.via; via.append(option); via.value = settings.via; }
    for (const [label, control, name] of [['启用网络唤醒', enabled, 'enabled'], ['有线网卡 MAC 地址', mac, 'mac'], ['发送方式', via, 'via'], ['广播地址（可选）', broadcast, 'broadcast'], ['唤醒端口', port, 'port']]) {
      control.setAttribute('aria-label', label); control.dataset.wol = name; const row = field(label, control); if (name === 'enabled') row.classList.add('lp-wol-enable'); body.append(row);
    }
    const detected = el('div', 'lp-wol-interfaces');
    let edits = 0;
    for (const control of [mac, broadcast]) control.addEventListener('input', () => edits++);
    const read = button('重新读取网卡', async () => {
      const before = { mac: mac.value, broadcast: broadcast.value, edits };
      read.disabled = true; detected.replaceChildren(el('p', 'lp-note', '正在读取网卡…'));
      try {
        if (isDemo()) throw new Error('演示模式不读取真实网卡');
        const result = await api('wake-on-lan/interfaces', 'GET', undefined, target);
        if (!active()) return;
        detected.replaceChildren();
        const entries = Array.isArray(result.interfaces) ? result.interfaces.slice(0, 32) : [];
        const unique = list => list.filter((entry, i) => list.findIndex(other => other.mac === entry.mac) === i);
        const wired = unique(entries.filter(entry => entry.type === 'ethernet'));
        const untouched = before.edits === edits && before.mac === mac.value && before.broadcast === broadcast.value;
        const fill = entry => { edits++; mac.value = entry.mac; broadcast.value = entry.broadcast; };
        if (wired.length === 1 && untouched) {
          fill(wired[0]);
          detected.append(el('p', 'lp-note', '已自动填入唯一有线网卡：' + wired[0].name + ' · ' + wired[0].address + '。保存配置后生效。'));
          return;
        }
        const choices = wired.length ? wired : unique(entries.filter(entry => !entry.type || entry.type === 'unknown'));
        detected.append(el('p', 'lp-note', wired.length > 1 ? '检测到多张有线网卡，请选择用于开机的网卡。'
          : wired.length === 1 ? '已保留你正在填写的内容，也可选择下方有线网卡。'
          : choices.length ? '无法确认网卡类型，请选择有线物理网卡，或更新电脑控制端后重试。'
          : '未找到可用的有线 IPv4 网卡，请检查网线，或手动填写。'));
        for (const entry of choices) {
          const candidate = button(entry.name + ' · ' + entry.address + ' · ' + entry.mac, () => {
            fill(entry);
            detected.replaceChildren(el('p', 'lp-note', '已填入所选网卡，请确认它是接网线的网卡并保存。'));
          });
          candidate.classList.add('lp-wol-interface'); detected.append(candidate);
        }
      } catch (error) { if (active()) detected.replaceChildren(el('p', 'lp-note', '读取失败：' + error.message + '。已保留填写内容，可先让电脑上线并更新控制端，或手动填写。')); }
      finally { read.disabled = false; }
    });
    body.append(read, detected, el('p', 'lp-note', '读取到网卡不代表硬件支持唤醒；请选择有线物理网卡，避免 VPN 或虚拟网卡。代发电脑必须在目标电脑所在局域网并保持运行。'));
    if (!direct) body.append(el('p', 'lp-note', '当前客户端需选择另一台已配对电脑代发。目标电脑离线后，仍能向在线的代发电脑发送请求。'));
    const error = el('p', 'lp-error'); error.setAttribute('role', 'alert');
    const result = wake.state(target.id); if (result) body.append(el('p', 'lp-note', result.message));
    const actions = el('div', 'sf-row');
    const save = button('保存配置', async () => {
      save.disabled = true; error.textContent = '';
      const before = target.wakeOnLan;
      try {
        if (!devices().includes(target)) throw new Error('这台电脑已移除或重新配对，请重新打开设置');
        let config;
        if (!enabled.checked) config = { ...(before || {}), enabled: false };
        else {
          config = window.LaunchpadWake.normalize({ enabled: true, mac: mac.value, broadcast: broadcast.value.trim() || 'auto', port: port.value, via: via.value });
          if (config.via === 'local' && !direct) throw new Error('请选择另一台已配对电脑代发');
          if (config.via !== 'local' && !devices().some(d => d.id === config.via && d.id !== target.id)) throw new Error('请选择有效的代发电脑');
        }
        target.wakeOnLan = config;
        try { await persistWake(); } catch (failure) { if (before === undefined) delete target.wakeOnLan; else target.wakeOnLan = before; throw failure; }
        saved = true; render(); closeDialog(); toast(isDemo() ? '演示配置已暂存，不会发送唤醒包' : '已保存「' + target.name + '」的开机配置');
      } catch (failure) { error.textContent = failure.message; }
      finally { save.disabled = false; }
    }, 'lp-localbutton primary');
    const test = button('发送唤醒请求', () => void send(target)); test.disabled = !settings.enabled || wake.busy(target.id);
    actions.append(save, test); body.append(error, actions, el('p', 'lp-note', '发送使用已保存的配置。请求发出后，启动台等待控制端上线；未上线不等于电脑未开机。不会自动重发，也不会强制关机。'));
    context.icons();
    if (!isDemo()) read.click();
  }
  return { open, send };
};
