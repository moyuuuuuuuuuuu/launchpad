window.createLaunchpadProTransport = function (context) {
  'use strict';
  const { rawApi, licenseIdentity, isDemo, isSuspended } = context, now = context.now || Date.now;
  const sessions = new Map(); let epoch = 0;
  const canonical = value => value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}' : JSON.stringify(value);
  const hash = text => new window.LaunchpadTransferCore.Hash().update(new TextEncoder().encode(text)).digest();
  const stamp = target => JSON.stringify([target.id, target.address, target.token, target.deviceId, target.publicKey]);
  const random = () => { const bytes = crypto.getRandomValues(new Uint8Array(32)); return btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,''); };
  const isPro = (endpoint, method, input) => method === 'GET' && endpoint === 'license' || method === 'POST' &&
    (['scene-jobs','scene-grants'].includes(endpoint) || /^scene-jobs\/[a-f0-9]{32}$/.test(endpoint) && ['resume','retry','skip'].includes(input?.action));
  function guard(target, expected, ticket) {
    const current = context.connectionFor?.(target.id);
    if (ticket !== epoch || isDemo() || isSuspended() || stamp(target) !== expected || context.connectionFor && (!current || stamp(current) !== expected)) throw new Error('设备状态或电脑连接已改变，Pro 操作尚未提交');
  }
  function clear() { epoch++; sessions.clear(); }
  async function connect(target, information, ticket) {
    const connection = stamp(target), existing = sessions.get(connection);
    guard(target, connection, ticket);
    if (existing?.pending) return existing.pending;
    if (existing?.value && existing.value.localExpiry - now() > 20000 && existing.value.requests < 500 && existing.controllerId === information.controllerId) return existing.value;
    const record = { controllerId: information.controllerId };
    const pending = (async () => {
      if (typeof licenseIdentity !== 'function') throw new Error('请更新原生平板端以验证 Pro 设备会话');
      const identity = await licenseIdentity('public'); guard(target, connection, ticket);
      const key = identity?.publicKey;
      if (!/^d_[a-f0-9]{64}$/.test(identity?.deviceId || '') || key?.kty !== 'EC' || key.crv !== 'P-256' || key.d !== undefined ||
        !/^[A-Za-z0-9_-]{43}$/.test(key.x) || !/^[A-Za-z0-9_-]{43}$/.test(key.y) || identity.deviceId !== 'd_' + hash(canonical({ crv:'P-256',kty:'EC',x:key.x,y:key.y })) || identity.deviceId !== information.controllerId) throw new Error('此配对的 Pro 授权与本机安全身份不匹配，请恢复授权');
      const challenge = await rawApi('license/session/challenge','POST',{ publicKey:key },target); guard(target,connection,ticket);
      if (challenge?.schema !== 1 || challenge.purpose !== 'launchpad-license-session' || challenge.action !== 'connect' || challenge.deviceId !== identity.deviceId || challenge.issuer !== target.id || challenge.pairingId !== target.deviceId) throw new Error('电脑设备会话挑战不匹配');
      const signature = (await licenseIdentity('sign',challenge))?.signature; guard(target,connection,ticket);
      const response = await rawApi('license/session','POST',{ challengeId:challenge.id,signature },target); guard(target,connection,ticket);
      const serverTime = Date.parse(response?.serverTime), end = Date.parse(response?.expiresAt);
      if (!/^session_[a-f0-9]{32}$/.test(response?.sessionId || '') || response.issuer !== target.id || response.pairingId !== target.deviceId || response.deviceId !== identity.deviceId ||
        !Number.isFinite(serverTime) || !(end > serverTime && end - serverTime <= 900000)) throw new Error('电脑设备会话返回无效');
      const value = { ...response, offset:serverTime-now(), localExpiry:now()+end-serverTime, requests:0 };
      record.value = value; return value;
    })();
    record.pending = pending;
    if (!sessions.has(connection) && sessions.size >= 64) sessions.delete(sessions.keys().next().value);
    sessions.set(connection,record);
    try { return await pending; }
    catch (error) { if (sessions.get(connection) === record) sessions.delete(connection); throw error; }
    finally { if (sessions.get(connection) === record) delete record.pending; }
  }
  async function signed(target, endpoint, method, input, information, ticket, retryRead = true) {
    const connection = stamp(target), session = await connect(target,information,ticket); guard(target,connection,ticket);
    const text = input === undefined ? '' : JSON.stringify(input), route = '/api/' + endpoint;
    const payload = { schema:1,purpose:'launchpad-license-request',issuer:target.id,sessionId:session.sessionId,deviceId:session.deviceId,pairingId:target.deviceId,
      method,route,bodyHash:hash(text),nonce:random(),expiresAt:new Date(Math.min(Date.parse(session.expiresAt),now()+session.offset+60000)).toISOString() };
    const signature = (await licenseIdentity('sign',payload))?.signature; guard(target,connection,ticket); session.requests++;
    if (!/^[A-Za-z0-9_-]{86}$/.test(signature || '')) throw new Error('Pro 请求设备签名无效');
    const response = await rawApi('license/pro-request','POST',{ request:{ method,route,body:text },proof:{ payload,signature } },target);
    if (response?.ok !== true) {
      if (response?.code === 'PRO_SESSION_REQUIRED') {
        if (sessions.get(connection)?.value === session) sessions.delete(connection);
        // Only a read may repeat. A forged/lost response must never cause a second mutation.
        if (method === 'GET' && retryRead) { guard(target,connection,ticket); return signed(target,endpoint,method,input,information,ticket,false); }
      }
      throw new Error(response?.error || 'Pro 设备请求未确认，请查询结果后重试');
    }
    if (method === 'GET') guard(target,connection,ticket);
    return response.value;
  }
  return {
    clear,
    async request(endpoint, method = 'GET', input, target) {
      if (isDemo() && (isPro(endpoint,method,input) || endpoint.startsWith('license') && method === 'POST')) throw new Error('演示模式不会提交真实 Pro 请求');
      if (endpoint === 'license' && method === 'POST') { clear(); return rawApi(endpoint,method,input,target); }
      if (!isPro(endpoint,method,input)) return rawApi(endpoint,method,input,target);
      if (!target) return rawApi(endpoint,method,input,target);
      const connection = stamp(target), ticket = epoch, snapshot = input === undefined ? undefined : JSON.parse(JSON.stringify(input));
      const information = await rawApi('license','GET',undefined,target);
      if (!information?.deviceSessionRequired || information.deviceStatus === 'revoked' || !information.configured || information.error) return endpoint === 'license' ? information : rawApi(endpoint,method,input,target);
      guard(target,connection,ticket);
      if (!information.sessionProofSupported) throw new Error('请更新电脑控制端以验证 Pro 设备会话');
      return signed(target,endpoint,method,snapshot,information,ticket);
    },
  };
};
