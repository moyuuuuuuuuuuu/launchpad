window.createLaunchpadAccountClient = function (context) {
  'use strict';
  const Core = window.LaunchpadLicenseCore, now = context.now || Date.now, copy = value => JSON.parse(JSON.stringify(value));
  let settings, record, etag, loaded = false, epoch = 0, queue = Promise.resolve(), identity;
  const observedRevisions = new Map();
  const maxBackupChars = 192 * 1024;
  const decode = value => {
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('授权编码无效');
    const text = atob(value.replace(/-/g,'+').replace(/_/g,'/') + '='.repeat((4-value.length%4)%4));
    if (btoa(text).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'') !== value) throw new Error('授权编码无效');
    return Uint8Array.from(text,c=>c.charCodeAt(0));
  };
  const verifier = Core.createVerifier({decode,verifySignature:async credential=>(await context.bridge('verify',{credential}))?.valid === true});
  const empty = issuer => ({schema:1,issuer,session:null,account:null,pendingRecoveryKey:null,license:null,clockFloor:null});
  const fail = (message,status) => { throw Object.assign(new Error(message),{status}); };
  function guard(ticket) { if (ticket !== epoch || context.isDemo() || context.isSuspended()) fail('应用状态已改变，请返回启动台后重新操作账户'); }
  function time() { return new Date(Math.max(now(),record?.clockFloor ? Core.time(record.clockFloor,'clockFloor') : 0)).toISOString(); }
  async function load() {
    if (loaded) return;
    if (typeof context.bridge !== 'function') fail('请更新原生平板端以使用账户与试用');
    settings = await context.bridge('config',{});
    if (settings?.schema !== 1 || typeof settings.version !== 'string' || !settings.publicKeys || typeof settings.publicKeys !== 'object' || Array.isArray(settings.publicKeys)) fail('官方授权配置无效');
    settings.accountConfigured ??= settings.configured;
    if (typeof settings.accountConfigured!=='boolean'||typeof settings.configured!=='boolean'||settings.configured&&!settings.accountConfigured) fail('官方账户配置无效');
    if (!settings.accountConfigured) { record=empty(settings.serviceOrigin);etag='empty';loaded=true;return; }
    const origin = new URL(settings.serviceOrigin);
    if (origin.origin !== settings.serviceOrigin || origin.protocol !== 'https:' || origin.username || origin.password || settings.configured && Object.keys(settings.publicKeys).length === 0) fail('官方授权服务需要固定 HTTPS 配置');
    const saved = await context.bridge('read',{});
    if (typeof saved?.etag !== 'string') fail('原生安全存储版本不兼容，请更新客户端');
    const value = saved.record ?? empty(settings.serviceOrigin), fields=['schema','issuer','session','account','pendingRecoveryKey','license','clockFloor'];
    if (!value || value.schema !== 1 || Object.keys(value).some(key=>!fields.includes(key)) || fields.some(key=>!Object.hasOwn(value,key)) || typeof value.issuer !== 'string') fail('安全授权记录格式无效，原记录已保留');
    if (value.clockFloor !== null) Core.time(value.clockFloor,'clockFloor');
    if (value.session !== null && (!/^[A-Za-z0-9_-]{43}$/.test(value.session.token || '') || !/^acct_[a-f0-9]{32}$/.test(value.session.accountId || '') || !Number.isFinite(Date.parse(value.session.expiresAt)))) fail('登录记录无效，原记录已保留');
    if (value.pendingRecoveryKey !== null && (!/^[A-Za-z0-9_-]{43}$/.test(value.pendingRecoveryKey.key || '') || !/^acct_[a-f0-9]{32}$/.test(value.pendingRecoveryKey.accountId || ''))) fail('恢复密钥记录无效，原记录已保留');
    if (value.license !== null && (typeof value.license.credential !== 'string' || value.license.credential.length>16384 || !Array.isArray(value.license.revocations) || value.license.revocations.length>32 || value.license.revocations.some(token=>typeof token!=='string'||token.length>16384))) fail('本机授权记录无效，原记录已保留');
    record=copy(value);etag=saved.etag;loaded=true;
  }
  async function commit(next,ticket) {
    guard(ticket);
    let saved;try{saved=await context.bridge('write',{record:next,expectedTag:etag});}catch(error){loaded=false;throw error;}
    if (saved?.ok !== true || typeof saved.etag !== 'string') {loaded=false;fail('原生端未确认安全保存，请重新读取后恢复授权');}
    if (ticket !== epoch) {loaded=false;fail('保存结果需重新读取，请返回启动台后刷新');}
    record=next;etag=saved.etag;
  }
  async function nativeIdentity(ticket) {
    if (!identity) identity=await context.identity('public',{});
    guard(ticket);
    if (!/^d_[a-f0-9]{64}$/.test(identity?.deviceId || '') || identity.publicKey?.d !== undefined) fail('本机安全设备身份无效');
    return identity;
  }
  function sessionToken() {
    if (record.issuer !== settings.serviceOrigin || !record.session || Date.parse(record.session.expiresAt)<=Date.parse(time())) fail('请登录官方授权账户',401);
    return record.session.token;
  }
  async function remote(route,method,input,ticket,authenticated=false) {
    guard(ticket);if(!settings.accountConfigured)fail('官方账户服务尚未配置，暂不能注册或登录',503);
    const token=authenticated?sessionToken():'';
    const response=await context.bridge('request',{route,method,token,body:input===undefined?'':JSON.stringify(input)});guard(ticket);
    if (!Number.isInteger(response?.status) || !response.body || typeof response.body!=='object' || Array.isArray(response.body)) fail('授权服务响应无效');
    if(response.status<200||response.status>=300) {
      // A rejected device proof or full seat quota is not an expired login.
      if(authenticated&&(response.status===401||response.status===403&&route==='/v1/account')) await commit({...copy(record),session:null},ticket);
      fail(response.body.error || '授权服务未确认此操作',response.status);
    }
    return response.body;
  }
  function account(value) {
    if(!value || !/^acct_[a-f0-9]{32}$/.test(value.id||'') || typeof value.email!=='string' || value.email.length>254 || value.seatLimit!==3 || !Number.isInteger(value.seatsUsed) || value.seatsUsed<0 || value.seatsUsed>3 || !Array.isArray(value.devices)) fail('账户响应无效');
    const devices=value.devices.map(row=>{
      if(!/^d_[a-f0-9]{64}$/.test(row?.id||'') || typeof row.name!=='string' || row.name.length>60 || !['active','released'].includes(row.state))fail('设备席位响应无效');
      return {id:row.id,name:row.name,state:row.state,createdAt:row.createdAt,lastSeenAt:row.lastSeenAt};
    });
    return {id:value.id,email:value.email,seatLimit:3,seatsUsed:value.seatsUsed,entitlement:copy(value.entitlement),devices:[...devices.filter(row=>row.state==='active'),...devices.filter(row=>row.state==='released').slice(0,20)]};
  }
  async function status(ticket) {
    let local={canUsePro:false,access:'free',error:''}, deviceId=null;
    if(settings.accountConfigured) {
      const device=await nativeIdentity(ticket);deviceId=device.deviceId;
      if(settings.configured && record.license) try {
        const at=time(),checked=await verifier.verify(record.license.credential,device.deviceId,at);guard(ticket);
        if(checked.claims.schema===2 && checked.claims.revision<(observedRevisions.get(device.deviceId)||0))fail('本机已收到更新授权但尚未安全保存，请联网恢复');
        const canUsePro=/^\d+\.\d+\.\d+(?:-beta\.\d+)?$/.test(settings.version)&&verifier.allows(checked,settings.version);
        local={canUsePro,access:checked.access,...checked.claims,error:''};
        if(Date.parse(at)-Date.parse(record.clockFloor||'1970-01-01T00:00:00.000Z')>=60000)await commit({...copy(record),clockFloor:at},ticket);
      } catch(error) {guard(ticket);local={canUsePro:false,access:'free',error:'本机凭据或安全存储无法验证，请检查设备身份、系统时间与存储后恢复授权；原记录已保留'};}
    }
    let authenticated=false;try{sessionToken();authenticated=true;}catch{}
    return {configured:settings.accountConfigured===true,licenseConfigured:settings.configured===true,version:settings.version,serviceOrigin:settings.serviceOrigin,deviceId,authenticated,
      account:record.account?copy(record.account):null,recoveryKey:record.pendingRecoveryKey?.key||null,localLicense:local,hasCredential:!!record.license,
      refreshAfter:record.license?.refreshAfter||null};
  }
  async function saveLicense(value,ticket) {
    const device=await nativeIdentity(ticket),at=time(),next=await verifier.verify(value.credential,device.deviceId,at);guard(ticket);
    if(next.claims.schema!==2 || value.deviceId!==device.deviceId || value.revision!==next.claims.revision)fail('授权服务返回的设备或修订不匹配');
    if(next.claims.revision<(observedRevisions.get(device.deviceId)||0))fail('此响应早于本机已观察到的授权修订，请刷新授权');
    observedRevisions.set(device.deviceId,next.claims.revision);
    let previous;try{if(record.license)previous=await verifier.verify(record.license.credential,device.deviceId,at);}catch{}
    const supplied=value.priorAccountRevocations??[];
    if(!Array.isArray(supplied)||supplied.length>32)fail('账户迁移记录响应无效');
    const revocationMap=new Map();
    for(const token of [...(record.license?.revocations||[]),...supplied,...(value.priorAccountRevocation?[value.priorAccountRevocation]:[])]) {
      const revoked=await verifier.verify(token,device.deviceId,at);guard(ticket);
      if(!revoked.revoked)fail('账户迁移缺少有效签名撤销');
      observedRevisions.set(device.deviceId,Math.max(observedRevisions.get(device.deviceId)||0,revoked.claims.revision));
      if(revoked.claims.revision>=next.claims.revision)fail('许可早于或冲突于已验证的账户撤销记录，请恢复最新完整许可');
      const old=revocationMap.get(revoked.claims.subjectId);
      if(!old||revoked.claims.revision>old.checked.claims.revision||revoked.claims.revision===old.checked.claims.revision&&revoked.claims.issuedAt>old.checked.claims.issuedAt)revocationMap.set(revoked.claims.subjectId,{token,checked:revoked});
    }
    if(previous&&previous.claims.subjectId!==next.claims.subjectId&&!previous.revoked) {
      const revoked=revocationMap.get(previous.claims.subjectId);
      if(revoked){Core.assertReplacement(previous,revoked.checked);previous=revoked.checked;}
    }
    const revocations=[...revocationMap.values()].map(value=>value.token);
    if(revocations.length>32)fail('账户迁移记录已达安全存储上限，请联系支持；原记录未删除');
    if(previous)Core.assertReplacement(previous,next);
    observedRevisions.set(device.deviceId,next.claims.revision);
    const advisory=Date.parse(value.refreshAfter),day=Date.parse(at)+86400000;
    const license={credential:value.credential,revocations,refreshAfter:new Date(Number.isFinite(advisory)?Math.min(advisory,day):day).toISOString()};
    await commit({...copy(record),license,clockFloor:at},ticket);
    return status(ticket);
  }
  async function deviceOperation(action,input,ticket) {
    if(!settings.configured)fail('Pro 授权尚未开放，账户注册登录可正常使用',503);
    if(action==='trial') {if(!/^\d+\.\d+\.\d+$/.test(settings.version))fail('请更新到正式版后再开始试用，当前尚未消耗试用');if(typeof context.ensureConnected!=='function')fail('请先连接电脑，再主动开始试用');await context.ensureConnected();guard(ticket);}
    const device=await nativeIdentity(ticket),authenticated=action!=='refresh';
    const challenge=await remote('/v1/devices/challenge','POST',{publicKey:device.publicKey,action},ticket,authenticated);
    if(challenge.schema!==1 || challenge.purpose!=='launchpad-license-device' || challenge.issuer!==settings.serviceOrigin || challenge.action!==action || challenge.deviceId!==device.deviceId || challenge.accountId!==(authenticated?record.session.accountId:null))fail('官方设备挑战与当前账户不匹配');
    const proof=await context.identity('sign',challenge);guard(ticket);
    const value=await remote(action==='trial'?'/v1/trial/start':action==='activate'?'/v1/devices/activate':'/v1/devices/refresh','POST',
      {challengeId:challenge.id,signature:proof.signature,...(action==='refresh'?{}:{name:input.name||context.deviceName||'我的平板'})},ticket,authenticated);
    return saveLicense(value,ticket);
  }
  async function operate(operation,input,ticket) {
    await load();guard(ticket);
    if(operation==='status')return status(ticket);
    if(operation==='export') {
      const value=await remote('/v1/account/export','GET',undefined,ticket,true);
      if(value.type!=='launchpad-account-export'||value.schema!==1||value.issuer!==settings.serviceOrigin||value.account?.id!==record.session.accountId||typeof value.account.email!=='string'||!Number.isFinite(Date.parse(value.exportedAt)))fail('账户导出响应身份或格式无效');
      for(const key of ['devices','paidPeriods','manualSubscriptions','orders','refunds','activity','sessions'])if(!Array.isArray(value[key])||value[key].length>2000)fail('账户导出记录格式无效');
      const text=JSON.stringify(value,null,2);
      if(text.length>2*1024*1024)fail('账户导出文件超过 2 MB，原记录未改动');
      return {name:'launchpad-account-'+new Date(value.exportedAt).toISOString().replace(/[-:]|\.\d{3}/g,'')+'.json',text};
    }
    if(operation==='import') {
      if(!settings.configured)fail('官方授权配置尚未就绪，无法验证离线许可');
      if(typeof input.text!=='string'||!input.text.trim()||input.text.length>maxBackupChars)fail('请粘贴不超过 192 KB 的本机离线许可或许可备份');
      const text=input.text.trim();let incoming;
      if(text.startsWith('lp2.'))incoming={credential:text,revocations:[]};
      else {
        try{incoming=JSON.parse(text);}catch{fail('离线许可备份不是有效 JSON；也可直接粘贴 lp2 签名许可');}
        const fields=['type','schema','deviceId','credential','revocations'];
        if(!incoming||typeof incoming!=='object'||Array.isArray(incoming)||incoming.type!=='launchpad-license-backup'||incoming.schema!==1||Object.keys(incoming).some(key=>!fields.includes(key))||fields.some(key=>!Object.hasOwn(incoming,key)))fail('离线许可备份格式无效，不是场景备份或账户恢复密钥');
      }
      const device=await nativeIdentity(ticket);
      if(incoming.deviceId!==undefined&&incoming.deviceId!==device.deviceId)fail('此许可备份属于其他控制设备；换机需要重新激活，不会改动原许可');
      const checked=await verifier.verify(incoming.credential,device.deviceId,time());guard(ticket);
      if(checked.claims.schema!==2)fail('本机离线恢复需要绑定此设备的 lp2 许可');
      return saveLicense({credential:incoming.credential,deviceId:device.deviceId,revision:checked.claims.revision,priorAccountRevocations:incoming.revocations},ticket);
    }
    if(operation==='backup') {
      const checked=await status(ticket);
      if(!settings.configured||!record.license)fail('本机尚无可备份的签名许可');
      if(checked.localLicense.error)fail(checked.localLicense.error);
      for(const token of record.license.revocations){const revoked=await verifier.verify(token,checked.deviceId,time());guard(ticket);if(!revoked.revoked||revoked.claims.revision>=checked.localLicense.revision)fail('本机账户迁移记录无法验证，原记录已保留');}
      const text=JSON.stringify({type:'launchpad-license-backup',schema:1,deviceId:checked.deviceId,credential:record.license.credential,revocations:[...record.license.revocations]},null,2);
      if(text.length>maxBackupChars)fail('许可备份超过 192 KB，请联系支持；原记录未删除');
      return {text,deviceId:checked.deviceId};
    }
    if(operation==='bundle') {if(!record.license)return null;const checked=await status(ticket);if(checked.localLicense.error)fail(checked.localLicense.error);return {credential:record.license.credential,revocations:[...record.license.revocations],deviceId:checked.deviceId};}
    if(operation==='metadata') {
      if(!settings.accountConfigured)return {configured:false,paymentsEnabled:false,emailConfigured:false};
      const value=await remote('/v1/metadata','GET',undefined,ticket);
      if(value.issuer!==settings.serviceOrigin || settings.configured && !Object.hasOwn(settings.publicKeys,value.keyId) || value.seatLimit!==3 || value.trialDays!==7)fail('官方授权服务身份或产品规则不匹配');
      return {configured:true,paymentsEnabled:false,emailConfigured:value.emailConfigured===true,accountExportSupported:value.accountExportSupported===true,trialDays:7,seatLimit:3};
    }
    if(operation==='code')return remote('/v1/auth/code','POST',{email:input.email,purpose:input.purpose},ticket);
    if(['login','register','recover'].includes(operation)) {
      if(record.pendingRecoveryKey)fail('请先保存并确认恢复密钥，再操作登录或找回');
      const value=await remote('/v1/auth/'+operation,'POST',input,ticket),view=account(value.account);
      if(!/^[A-Za-z0-9_-]{43}$/.test(value.session?.token||'') || !(Date.parse(value.session.expiresAt)>Date.parse(time())))fail('官方登录会话无效');
      if(operation!=='login'&&!/^[A-Za-z0-9_-]{43}$/.test(value.recoveryKey||''))fail('官方恢复密钥响应无效');
      await commit({...copy(record),issuer:settings.serviceOrigin,account:view,session:{token:value.session.token,expiresAt:value.session.expiresAt,accountId:view.id},
        pendingRecoveryKey:value.recoveryKey?{accountId:view.id,key:value.recoveryKey}:null},ticket);
      return status(ticket);
    }
    if(operation==='ackRecovery') {await commit({...copy(record),pendingRecoveryKey:null},ticket);return status(ticket);}
    if(operation==='logout') {
      if(record.pendingRecoveryKey)fail('请先保存并确认恢复密钥，再退出账户');
      let remoteConfirmed=false;try{await remote('/v1/auth/logout','POST',{},ticket,true);remoteConfirmed=true;}catch{}
      guard(ticket);await commit({...copy(record),session:null,account:null},ticket);return {...await status(ticket),remoteConfirmed};
    }
    if(operation==='account') {const view=account(await remote('/v1/account','GET',undefined,ticket,true));if(view.id!==record.session.accountId)fail('账户身份响应不匹配');await commit({...copy(record),account:view},ticket);return status(ticket);}
    if(['trial','activate','refresh'].includes(operation))return deviceOperation(operation,input,ticket);
    if(operation==='release') {
      if(!settings.configured)fail('Pro 设备管理尚未开放',503);
      if(!/^d_[a-f0-9]{64}$/.test(input.deviceId||''))fail('设备席位标识无效');
      const value=await remote('/v1/devices/'+input.deviceId,'DELETE',undefined,ticket,true),device=await nativeIdentity(ticket);
      if(device.deviceId===input.deviceId)await saveLicense(value,ticket);
      return {released:true,deviceId:input.deviceId};
    }
    fail('账户操作无效');
  }
  return {
    run(operation,input={}) {
      const ticket=epoch,operationInput=copy(input);
      const task=queue.catch(()=>{}).then(async()=>{guard(ticket);try{return await operate(operation,operationInput,ticket);}catch(error){loaded=false;throw error;}});
      queue=task;return task;
    },
    suspend() {epoch++;loaded=false;identity=null;record=null;},
  };
};
