(function (target) {
  'use strict';
  function identity(value) {
    const key = value?.publicKey;
    if (!/^[a-f0-9]{24}$/.test(value?.id || '') || key?.kty !== 'EC' || key.crv !== 'P-256' || Object.hasOwn(key,'d')) throw new Error('电脑身份信息无效');
    for (const field of ['x','y']) {
      const text = key[field];
      if (typeof text !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(text)) throw new Error('电脑身份公钥无效');
      const bytes = atob(text.replace(/-/g,'+').replace(/_/g,'/')+'=');
      if (bytes.length !== 32 || btoa(bytes).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'') !== text) throw new Error('电脑身份公钥编码无效');
    }
    return {id:value.id,publicKey:{kty:'EC',crv:'P-256',x:key.x,y:key.y}};
  }
  const sameIdentity = (a,b) => {
    try { return JSON.stringify(identity(a)) === JSON.stringify(identity(b)); } catch { return false; }
  };
  function parseTrust(text) {
    if (typeof text !== 'string' || text.length > 8192) throw new Error('安全配对信息过大或无效');
    let value; try { value = JSON.parse(text); } catch { throw new Error('请粘贴电脑控制端复制的完整安全配对信息'); }
    if (value?.type !== 'launchpad-computer-trust' || value.schema !== 1 || Object.keys(value).sort().join(',') !== 'id,publicKey,schema,type') throw new Error('安全配对信息格式不受支持');
    return identity(value);
  }
  function identityPin(value) {
    const key=identity(value).publicKey, Hash=target.LaunchpadTransferCore?.Hash || (typeof require==='function' ? require('./transfer-core.js').Hash : null);
    if (!Hash) throw new Error('电脑身份校验模块尚未就绪');
    // DER SubjectPublicKeyInfo: id-ecPublicKey, prime256v1, uncompressed EC point.
    const prefix='3059301306072a8648ce3d020106082a8648ce3d03010703420004';
    const bytes=Uint8Array.from([...prefix.match(/../g).map(x=>parseInt(x,16)),...Array.from(atob(key.x.replace(/-/g,'+').replace(/_/g,'/')+'=')+atob(key.y.replace(/-/g,'+').replace(/_/g,'/')+'='),ch=>ch.charCodeAt(0))]);
    const hex=new Hash().update(bytes).digest();
    return 'sha256/'+btoa(String.fromCharCode(...hex.match(/../g).map(x=>parseInt(x,16))));
  }
  const stamp = peer => JSON.stringify([peer?.id,peer?.token,peer?.deviceId,peer?.publicKey]);
  const encrypted = address => { try { return new URL(address).protocol === 'https:'; } catch { return false; } };
  const sameEndpoint = (a,b) => { try { const x=new URL(a),y=new URL(b);return x.hostname===y.hostname && (x.port || (x.protocol==='https:'?'443':'80'))===(y.port || (y.protocol==='https:'?'443':'80')); } catch { return false; } };
  function create(context) {
    const pending = new Map(), strict = new Set(), unconfirmed = new Set();
    const current = id => context.deviceById(id);
    function required(peer) { const saved = current(peer?.id); return !!peer && (strict.has(peer.id) || peer.httpsRequired === true || encrypted(peer.address) || saved?.httpsRequired === true || encrypted(saved?.address)); }
    function guard(peer, expected) {
      const saved = current(peer.id);
      if (!saved || stamp(saved) !== expected || context.isSuspended?.()) throw new Error('设备状态或电脑配对已改变，安全请求尚未提交');
      return saved;
    }
    async function prepare(peer, address) {
      const saved=current(peer.id), expected=stamp(peer), binding=identity(peer);
      if (!saved || !sameIdentity(saved,binding)) throw new Error('电脑身份已改变，请核对控制端后重新配对');
      guard(peer,expected);
      if (saved.httpsRequired === true && saved.address === address && !unconfirmed.has(peer.id)) return binding;
      const existing=pending.get(peer.id);
      if (existing) { if (existing.address !== address || existing.expected !== expected) throw new Error('正在验证这台电脑的其他连接，请稍后重试'); return existing.promise; }
      const operation={address,expected};
      operation.promise=(async()=>{
        const info=await context.send({address,endpoint:'info',method:'GET',token:'',binding});
        guard(peer,expected);
        if (info?.id !== binding.id || info.publicKey && !sameIdentity(info,binding)) throw new Error('加密连接返回的电脑身份不匹配');
        strict.add(peer.id); unconfirmed.add(peer.id);
        await context.persist(guard(peer,expected),address,binding);
        guard(peer,expected); unconfirmed.delete(peer.id);
        return binding;
      })();
      pending.set(peer.id,operation);
      try { return await operation.promise; } finally { if (pending.get(peer.id)===operation) pending.delete(peer.id); }
    }
    return {
      required,
      async request(input) {
        const {address,endpoint}=input, method=input.method || 'GET', token=input.token || '';
        const payload=input.payload === undefined ? undefined : JSON.parse(JSON.stringify(input.payload));
        let peer=input.peer, binding;
        const known=(context.devices?.() || []).find(value=>sameEndpoint(value.address,address));
        if (!encrypted(address)) {
          if (input.trust || peer && (required(peer) || pending.has(peer.id)) || known && (required(known) || pending.has(known.id))) throw new Error('这台电脑要求加密连接，不能使用 HTTP；请使用控制端的 HTTPS 地址');
        } else {
          if (!context.canPin?.()) throw new Error('请使用支持安全连接的 Android / iOS 安装版；此入口不会通过网页发送配对码或令牌');
          if (input.trust) {
            if (endpoint !== 'pair' || method !== 'POST' || token) throw new Error('安全配对信息只能用于首次配对');
            binding=identity(input.trust); peer=current(binding.id);
            if (peer && !sameIdentity(peer,binding)) throw new Error('已配对电脑的身份不匹配，原配对保留');
          } else {
            peer=peer || known;
            if (!peer) throw new Error('首次安全连接请从电脑控制端复制安全配对信息，并确认来源');
            binding=identity(peer);
          }
          if (peer) { const expected=stamp(peer); binding=await prepare(peer,address); guard(peer,expected); }
          if (context.isSuspended?.()) throw new Error('启动台已暂停，安全请求尚未提交');
        }
        const result=await context.send({address,endpoint,method,token,payload,binding});
        if (endpoint === 'pair') {
          if (binding && !sameIdentity(result,binding)) throw new Error('配对返回的电脑身份不匹配，原配置保留');
          const old=current(result?.id);
          if (!binding && old && required(old)) throw new Error('原电脑已要求加密连接，拒绝替换为 HTTP 配对');
        }
        return result;
      }
    };
  }
  target.LaunchpadSecureConnection={identity,sameIdentity,parseTrust,identityPin,create};
  if (typeof module !== 'undefined') module.exports=target.LaunchpadSecureConnection;
})(typeof window==='undefined'?globalThis:window);
