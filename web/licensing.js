window.createLaunchpadLicensing = function (context) {
  'use strict';
  const { root, api, device, state, save, isDemo, toast } = context;
  const node = (tag, className, text) => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const tab = node('button', '', 'Pro 与授权');
  tab.type = 'button'; tab.dataset.pref = 'license'; tab.setAttribute('aria-pressed', 'false');
  root.querySelector('[data-pref="about"]').before(tab);
  const pane = node('div', 'lp-license-pane'); pane.dataset.prefPane = 'license'; pane.hidden = true;
  root.querySelector('[data-pref-pane="about"]').before(pane);
  const heading = node('h2', '', 'Pro 与授权');
  const description = node('p', 'lp-note', '日常控制长期免费。场景管理免费。Pro 提供模板部署和电脑后台执行快捷流程。');
  const card = node('section', 'lp-license-card'); card.setAttribute('aria-label', '当前电脑授权');
  const title = node('h3', '', '免费版');
  const message = node('p', 'lp-note'); message.setAttribute('role', 'status'); message.setAttribute('aria-live', 'polite');
  const details = node('dl', 'lp-license-details');
  const refresh = node('button', 'lp-localbutton', '读取当前电脑授权'); refresh.type = 'button';
  card.append(node('p','lp-note','当前电脑保存的授权；本机许可保存在上方账户区，可另行同步到电脑。'),title, message, details, refresh);
  const rules = node('section', 'lp-license-card'); rules.setAttribute('aria-label', '订阅与永久回退规则');
  rules.append(node('h3', '', '月付或年付，按需选择'), node('p', 'lp-note', '年付 ¥69，正式付费发布起 30 天内首年 ¥49。月付也将开放，价格在购买前公布。'));
  const list = node('ul', 'lp-license-rules');
  for (const text of ['订阅有效期间可使用最新正式版 Pro。', '年付立即获得起始版本的永久回退许可。',
    '月付连续付费覆盖满 12 个月后取得永久回退许可，继续订阅可推进回退版本。',
    '订阅中断不收回已经取得的永久回退许可。', '每份个人授权最多激活 3 台控制设备，所连接的个人电脑不另收费。']) list.append(node('li', '', text));
  rules.append(list);
  const form = node('form', 'lp-license-card'); form.hidden = true;
  const label = node('label', 'lp-field', '手工恢复到当前电脑');
  const credential = node('textarea', 'lp-license-credential'); credential.rows = 4; credential.maxLength = 16384;
  credential.autocomplete = 'off'; credential.spellcheck = false; credential.required = true;
  credential.setAttribute('aria-label', '离线授权凭据'); credential.placeholder = '粘贴从官方授权服务取得的凭据'; label.append(credential);
  const identity = node('p', 'lp-note lp-license-controller-id');
  const activate = node('button', 'lp-localbutton', '验证并恢复到当前电脑'); activate.type = 'submit';
  const error = node('p', 'lp-error'); error.setAttribute('role', 'alert');
  form.append(label, identity, node('p', 'lp-note', '本表将许可恢复到当前电脑。要保存在这台手机或平板，请使用上方“离线许可恢复”。恢复不会购买或扣款。'), activate, error);
  pane.append(heading, description, card, rules, form);
  let result = null, generation = 0, busy = false, targetId = '', lastLoaded = 0;
  const devicePattern = /^d_[a-f0-9]{64}$/;
  const canonical = value => value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}' : JSON.stringify(value);
  const hash = value => new window.LaunchpadTransferCore.Hash().update(new TextEncoder().encode(value)).digest();
  async function nativeIdentity() {
    if (!context.licenseIdentity) throw new Error('请更新原生平板端以验证安全设备身份');
    const identity = await context.licenseIdentity('public');
    const key = identity?.publicKey;
    if (!devicePattern.test(identity?.deviceId || '') || key?.kty !== 'EC' || key.crv !== 'P-256' || key.d !== undefined || !/^[A-Za-z0-9_-]{43}$/.test(key.x) || !/^[A-Za-z0-9_-]{43}$/.test(key.y) || identity.deviceId !== 'd_' + hash(canonical({ crv: 'P-256', kty: 'EC', x: key.x, y: key.y }))) throw new Error('本机设备身份校验失败，请更新原生平板端');
    return identity;
  }
  async function restoreV2(target, value, requestId, priorAccountRevocation, capabilities = result) {
    if (!capabilities?.deviceProofSupported) throw new Error('请更新电脑控制端以支持安全设备授权');
    const connection = JSON.stringify([target.id, target.address, target.token, target.deviceId]);
    const guard = () => { if (isDemo() || requestId !== generation || device()?.id !== target.id || JSON.stringify([target.id, target.address, target.token, target.deviceId]) !== connection) throw new Error('当前电脑或连接已改变，请重新恢复授权'); };
    const identity = await nativeIdentity(); guard();
    const bundle = { credential: value, priorAccountRevocation: priorAccountRevocation ?? null };
    const challenge = await api('license/challenge', 'POST', { publicKey: identity.publicKey, credential: value, ...(priorAccountRevocation ? { priorAccountRevocation } : {}) }, target); guard();
    if (challenge.schema !== 1 || challenge.purpose !== 'launchpad-license-activation' || challenge.action !== 'restore' || challenge.deviceId !== identity.deviceId || challenge.issuer !== target.id || challenge.pairingId !== target.deviceId || challenge.credentialHash !== hash(canonical(bundle))) throw new Error('电脑返回的授权挑战不匹配，尚未恢复授权');
    const proof = await context.licenseIdentity('sign', challenge); guard();
    if (!/^[A-Za-z0-9_-]{86}$/.test(proof?.signature || '')) throw new Error('本机设备签名无效');
    const data = await api('license', 'POST', { controllerId: identity.deviceId, credential: value, challengeId: challenge.id, signature: proof.signature, ...(priorAccountRevocation ? { priorAccountRevocation } : {}) }, target);
    if (requestId === generation && device()?.id === target.id) { state.licensingControllerId = identity.deviceId; save(); }
    return data;
  }
  function controllerId(boundId) {
    if (!/^(?:[a-f0-9]{32}|d_[a-f0-9]{64})$/.test(state.licensingControllerId || '')) {
      state.licensingControllerId = /^(?:[a-f0-9]{32}|d_[a-f0-9]{64})$/.test(boundId || '') ? boundId :
        [...crypto.getRandomValues(new Uint8Array(16))].map(value => value.toString(16).padStart(2, '0')).join('');
      save();
    }
    return state.licensingControllerId;
  }
  function render(data) {
    result = data; details.replaceChildren(); form.hidden = !data?.configured;
    const add = (label, value) => { details.append(node('dt', '', label), node('dd', '', value)); };
    const formatDate = value => value ? new Date(value).toLocaleString('zh-CN') : '—';
    if (!data?.configured) {
      title.textContent = '免费版';
      message.textContent = 'Pro 尚未开放购买，当前日常控制功能可继续免费使用。';
      return;
    }
    const id = controllerId(data.controllerId);
    identity.textContent = '本机控制设备标识：' + id;
    if (data.controllerId && data.controllerId !== id && !(devicePattern.test(id) && !devicePattern.test(data.controllerId) && data.deviceProofSupported)) {
      form.hidden = true;
      title.textContent = '需要恢复本机身份';
      message.textContent = '此电脑的配对绑定了不同设备标识，请重新配对后恢复授权。';
      return;
    }
    if (data.access === 'revoked' || data.deviceStatus === 'revoked') {
      title.textContent = '此设备授权已撤销';
      message.textContent = data.error || '此设备已解绑或账户已停用。请通过官方授权服务处理后恢复最新授权，配置和免费功能可继续使用。';
      add('设备授权', '已撤销，不能在此设备使用 Pro 或永久回退许可');
      return;
    }
    title.textContent = data.canUsePro ? ({ subscription: 'Pro 订阅有效', trial: 'Pro 试用中', fallback: 'Pro 永久回退许可' }[data.access] || '免费版') : '免费版';
    const leaseExpired = data.leaseUntil && Date.parse(data.leaseUntil) <= Date.now() && data.access !== 'subscription' && data.access !== 'trial';
    message.textContent = data.error || (data.canUsePro ? '当前版本的 Pro 功能可用。' :
      leaseExpired ? '本次离线验证已过期，请联网恢复最新授权；已有永久回退许可仍按版本范围有效，免费功能可继续使用。' :
      data.fallbackFeatureVersion ? '订阅已到期或当前版本不在许可范围内，可继续使用免费功能，或恢复匹配的回退版本。' : '尚无此设备的有效 Pro 授权，可恢复已购买的离线凭据。');
    add('订阅有效至', data.subscriptionUntil ? formatDate(data.subscriptionUntil) : '尚未取得');
    if (data.leaseUntil) add('本次离线验证有效至', formatDate(data.leaseUntil));
    add('永久回退许可', data.fallbackFeatureVersion ? `Pro ${data.fallbackFeatureVersion}（含修复补丁及更早版本）` : '尚未取得');
    if (data.trialUntil) add('试用截止', formatDate(data.trialUntil));
  }
  async function load() {
    const requestId = ++generation, target = device(); targetId = target?.id || ''; lastLoaded = Date.now();
    details.replaceChildren(); error.textContent = ''; form.hidden = true; result = null;
    refresh.disabled = false; refresh.setAttribute('aria-busy', 'false');
    if (isDemo()) { title.textContent = '演示模式'; message.textContent = '这里只展示订阅规则，不读取、签发或激活真实授权。'; return; }
    if (!target) { title.textContent = '免费版'; message.textContent = '配对电脑后，可以查看或恢复授权。现有免费功能不受影响。'; return; }
    refresh.disabled = true; refresh.setAttribute('aria-busy', 'true');
    message.textContent = '正在读取授权…';
    try {
      const data = await api('license', 'GET', undefined, target);
      if (requestId === generation && !isDemo() && device()?.id === target.id && data?.configured && data.deviceProofSupported && context.licenseIdentity && window.LaunchpadNative?.licenseIdentity) {
        const identity = await nativeIdentity();
        if (requestId === generation && !isDemo() && device()?.id === target.id && state.licensingControllerId !== identity.deviceId) { state.licensingControllerId = identity.deviceId; save(); }
      }
      if (requestId === generation && device()?.id === target.id) render(data);
    } catch (failure) {
      if (requestId === generation && device()?.id === target.id) {
        title.textContent = '暂时无法读取授权';
        message.textContent = /接口不存在/.test(failure.message) ? '电脑端尚不支持授权管理，请更新控制端后重试。现有免费功能可继续使用。' :
          /安全身份|设备会话|设备请求|原生平板端/.test(failure.message) ? failure.message + '。免费控制和配置仍可使用。' : '请确认电脑在线后重试。读取失败不会删除配置或已有授权。';
      }
    } finally {
      if (requestId === generation) { refresh.disabled = false; refresh.setAttribute('aria-busy', 'false'); }
    }
  }
  tab.addEventListener('click', () => {
    for (const button of root.querySelectorAll('[data-pref]')) button.setAttribute('aria-pressed', String(button === tab));
    for (const panel of root.querySelectorAll('[data-pref-pane]')) panel.hidden = panel !== pane;
    void load();
  });
  refresh.addEventListener('click', () => void load());
  form.addEventListener('submit', async event => {
    event.preventDefault(); if (busy || !result?.configured || isDemo()) return;
    const target = device(); if (!target) return;
    const requestId = ++generation; busy = true; activate.disabled = true; error.textContent = '';
    try {
      const value = credential.value.trim();
      const data = value.startsWith('lp2.') ? await restoreV2(target, value, requestId) : await api('license', 'POST', { controllerId: controllerId(result.controllerId), credential: value }, target);
      if (requestId === generation && device()?.id === target.id) {
        credential.value = ''; render(data); toast('授权已验证并保存在电脑', 'success');
        context.onChanged?.();
      }
    } catch (failure) {
      if (requestId === generation && device()?.id === target.id) error.textContent = /尚未开放|此配对|恢复完整授权|早于|账户迁移|请更新|设备身份|设备签名|挑战|已改变/.test(failure.message) ? failure.message : '授权恢复失败，请检查凭据、设备标识和系统时间后重试。';
    } finally { busy = false; activate.disabled = false; }
  });
  return {
    refresh: load,
    async synchronize(bundle, target = device()) {
      if (!target) throw new Error('本机授权已保存，连接电脑后可同步');
      if (isDemo() || busy || !bundle?.credential?.startsWith('lp2.')) throw new Error('当前不能同步真实授权');
      const ticket = ++generation; busy = true;
      try {
        const current = await api('license','GET',undefined,target);
        const claims = token => JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(atob(token.split('.')[2].replace(/-/g,'+').replace(/_/g,'/')),char=>char.charCodeAt(0))));
        const incoming = claims(bundle.credential);
        const previous = current.deviceStatus !== 'revoked' && current.subjectId && current.subjectId !== incoming.subjectId ? (bundle.revocations||[]).find(token=>claims(token).subjectId===current.subjectId) : undefined;
        const data = await restoreV2(target,bundle.credential,ticket,previous,current);
        if(ticket===generation && device()?.id===target.id)render(data);
        return data;
      } finally {busy=false;}
    },
    update() {
      if (!pane.hidden && !root.querySelector('.lp-preferencesview').hidden && !busy &&
          ((device()?.id || '') !== targetId || Date.now() - lastLoaded > 60000)) void load();
    },
    status: () => result,
  };
};
