import {readFile, writeFile, rename} from 'node:fs/promises';
import {randomBytes, createPublicKey, sign, verify} from 'node:crypto';
import path from 'node:path';
import {privateIPv4} from './discovery.mjs';

export function meshAddress(value) {
  try { const u=new URL(value); return ['http:','https:'].includes(u.protocol) && privateIPv4(u.hostname) && !u.username && !u.password && u.pathname==='/' && !u.search && !u.hash; } catch {return false;}
}
const keyId=key=>JSON.stringify([key.kty,key.crv,key.x,key.y]);
const fail=message=>{throw new Error(message);};
const id=()=>randomBytes(12).toString('hex');
const terminal=new Set(['done','cancelled']);
export async function createFileMesh({dataDir, config, saveConfig, info, transfers, discover=()=>[], fetcher=fetch,now=Date.now,peerTransport}) {
  config.filePeers ||= [];
  const disk=path.join(dataDir,'file-jobs.json');
  let jobs=[];
  try {jobs=JSON.parse(await readFile(disk,'utf8'));} catch(e) {if(e.code!=='ENOENT')throw e;}
  for(const job of jobs) if(!terminal.has(job.state)) {job.state=job.targetKind==='tablet'?'waiting-device':'waiting-relay';job.error='服务已重启，可重试直传或等待平板中转';}
  let saving=Promise.resolve(), registering=Promise.resolve(), receiving=Promise.resolve(), active=false, closed=false;
  const seen=new Map(), connections=new Map(), controllers=new Map(), activeTasks=new Map();
  let checking,dispatching=Promise.resolve(),pumping;
  const ONLINE_TTL=10000;
  const addressFor=peer=>{const address=discover().find(d=>d.id===peer.id)?.address||peer.address;return peerTransport?peerTransport.resolve(peer,address):address;};
  const peerFetch=(peer,address,init)=>peerTransport?peerTransport.request(peer,address,init,{legacyFetch:fetcher}):fetcher(address,init);
  function presence(owner,input={}) {
    if(!config.devices.some(d=>d.id===owner))fail('平板授权已失效');
    if(!Array.isArray(input.onlinePeers)||input.onlinePeers.length>32)fail('在线设备列表无效');
    const allowed=new Set(peers().filter(p=>p.owners.includes(owner)).map(p=>p.id));
    controllers.set(owner,{at:now(),peerAt:now(),onlinePeers:new Map(input.onlinePeers.filter(id=>allowed.has(id)).map(id=>[id,now()]))});
    return {ok:true};
  }
  function touch(owner) {if(config.devices.some(d=>d.id===owner)){const old=controllers.get(owner);controllers.set(owner,{at:now(),peerAt:old?.peerAt||0,onlinePeers:old?.onlinePeers||new Map()});}}
  function availability(targetId,kind) {
    if(kind==='computer'&&peerTransport){const peer=peers().find(p=>p.id===targetId);if(peer){try{addressFor(peer);}catch{return {online:false,connection:'offline',lastSeen:null};}}}

    if(kind==='tablet'){const heartbeat=controllers.get(targetId);return {online:!!heartbeat&&now()-heartbeat.at<ONLINE_TTL,connection:'tablet',lastSeen:heartbeat?.at||null};}
    const direct=connections.get(targetId),reachable=direct?.online&&now()-direct.at<ONLINE_TTL;
    const relay=peers().find(p=>p.id===targetId)?.owners.some(owner=>{const heartbeat=controllers.get(owner);return config.devices.some(d=>d.id===owner)&&heartbeat&&now()-(heartbeat.onlinePeers.get(targetId)||0)<ONLINE_TTL;});
    return {online:!!(reachable||relay),connection:reachable?'direct':relay?'relay':direct?'offline':'checking',lastSeen:direct?.lastSeen||null};
  }
  async function probe(peer) {
    try {
      const address=addressFor(peer);
      if(!meshAddress(address))throw new Error('电脑地址无效');
      const challenge=randomBytes(32).toString('hex');
      const response=await peerFetch(peer,address+'/api/info?challenge='+challenge,{redirect:'error',signal:AbortSignal.timeout(1500)});
      if(!response.ok)throw new Error('电脑无法连接');
      const data=await response.json();
      const verified=data.id===peer.id && data.capabilities?.includes('fileMesh') && typeof data.proof==='string' && verify('sha256',Buffer.from('launchpad:'+peer.id+':'+challenge),{key:createPublicKey({key:peer.publicKey,format:'jwk'}),dsaEncoding:'ieee-p1363'},Buffer.from(data.proof,'base64'));
      if(!verified)throw new Error('电脑身份不一致或需要升级');
      connections.set(peer.id,{online:true,at:now(),lastSeen:now()});
    }catch{connections.set(peer.id,{online:false,at:now(),lastSeen:connections.get(peer.id)?.lastSeen||null});}
  }
  async function refreshTargets(force=false) {
    if(checking)return checking;
    const pending=peers().filter(p=>force||!connections.has(p.id)||now()-connections.get(p.id).at>=4000);
    checking=Promise.all(pending.map(probe)).then(()=>targets()).finally(()=>{checking=null;});
    return checking;
  }
  async function requireOnline(ids) {
    await refreshTargets(true);
    const current=targets(),missing=ids.map(id=>current.find(t=>t.id===id)).filter(t=>!t?.online);
    if(missing.length)fail((missing.map(t=>t?.name||'目标设备').join('、'))+' 已离线，无法发送文件；请开机并连接启动台后重试');
    return current;
  }
  const save=()=>{if(closed)return saving.catch(()=>{});const snapshot=JSON.stringify(jobs); saving=saving.catch(()=>{}).then(async()=>{await writeFile(disk+'.tmp',snapshot,{mode:0o600});await rename(disk+'.tmp',disk);});return saving;};
  const peers=()=>config.filePeers.filter(p=>p.owners.some(owner=>config.devices.some(d=>d.id===owner)));
  function targets() {
    return [...peers().map(p=>({id:p.id,name:p.name,kind:'computer',...availability(p.id,'computer'),address:(()=>{try{return addressFor(p);}catch{return p.address;}})()})),...config.devices.map(d=>({id:d.id,name:d.name,kind:'tablet',...availability(d.id,'tablet')}))];
  }
  const visible=(job,owner)=>!owner || job.targetKind==='tablet'&&job.targetId===owner || peers().some(p=>p.id===job.targetId&&p.owners.includes(owner));
  function list(owner) {for(const j of jobs)if(!terminal.has(j.state)&&Date.now()-Date.parse(j.at)>86400000){j.state='failed';j.error='发送副本已过期，请重新选择文件';}for(const j of jobs)if(j.state==='relaying'&&Date.now()-(j.relayAt||0)>60000){j.state='waiting-relay';delete j.relayOwner;}return jobs.filter(j=>visible(j,owner)).slice(-200).reverse().map(j=>({...j}));}
  function register(owner, entries) {
    const action=registering.catch(()=>{}).then(async()=>{
      if(!Array.isArray(entries)||entries.length>32)fail('最多登记 32 台电脑');
      const validated=entries.filter(p=>p.id!==config.id).map(p=>{
        if(!/^[a-f0-9]{24}$/.test(p.id)||!meshAddress(p.address)||typeof p.name!=='string'||p.name.length>80)fail('电脑信息无效');
        try {if(p.publicKey.kty!=='EC'||p.publicKey.crv!=='P-256'||p.publicKey.d)throw 0;createPublicKey({key:p.publicKey,format:'jwk'});}catch{fail('电脑身份无效');}
        const old=config.filePeers.find(x=>x.id===p.id);
        if(old&&keyId(old.publicKey)!==keyId(p.publicKey))fail('电脑身份发生变化，请先移除旧设备');
        if(p.httpsRequired!==undefined&&typeof p.httpsRequired!=='boolean')fail('电脑连接要求无效');
        const httpsRequired=p.httpsRequired===true||old?.httpsRequired===true||p.address.startsWith('https://')||old?.address?.startsWith('https://');
        const address=peerTransport?peerTransport.resolve({...p,address:old?.address||p.address,httpsRequired},p.address):p.address;
        return {id:p.id,name:p.name,address,publicKey:p.publicKey,...(httpsRequired?{httpsRequired:true}:{})};
      });
      const next=config.filePeers.map(p=>({...p,owners:p.owners.filter(x=>x!==owner)}));
      for(const p of validated) {const old=next.find(x=>x.id===p.id);if(old){Object.assign(old,p);old.owners.push(owner);}else next.push({...p,owners:[owner]});}
      config.filePeers=next.filter(p=>p.owners.length);await saveConfig();return {targets:targets()};
    });registering=action;return action;
  }
  const signature=value=>sign('sha256',Buffer.from(JSON.stringify(value)),config.identityKey).toString('base64');
  const verifyWith=(key,value,proof)=>{try{return typeof proof==='string'&&verify('sha256',Buffer.from(JSON.stringify(value)),createPublicKey({key,format:'jwk'}),Buffer.from(proof,'base64'));}catch{return false;}};
  async function remote(peer,op,input,signal) {
    const address=addressFor(peer);
    if(!meshAddress(address))fail('目标电脑地址无效');
    const message={from:config.id,to:peer.id,nonce:id(),at:Date.now(),op,input};
    const response=await peerFetch(peer,address+'/api/file-peer',{method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},body:JSON.stringify({...message,signature:signature(message)}),signal:signal?AbortSignal.any([signal,AbortSignal.timeout(['begin','finish'].includes(op)?300000:15000)]):AbortSignal.timeout(['begin','finish'].includes(op)?300000:15000)});
    if(!response.ok){const data=await response.json().catch(()=>({}));throw Object.assign(new Error(data.error||'目标电脑拒绝接收文件'),{remoteFailure:true});}
    const envelope=await response.json(), {signature:proof,...signed}=envelope;
    if(signed.request!==message.nonce||signed.from!==peer.id||!verifyWith(peer.publicKey,signed,proof))throw Object.assign(new Error('目标电脑身份校验失败'),{remoteFailure:true});
    return signed.result;
  }
  async function receive(from,op,input) {
    if(op==='begin') {
      if(!/^[a-f0-9]{24}$/.test(input.taskId)||!input.file||!/^[a-f0-9]{64}$/.test(input.file.sha256))fail('文件任务无效');
      // Serialize begin so concurrent retries share one upload/receipt.
      const next=receiving.catch(()=>{}).then(()=>transfers.begin('peer:'+from,{...input.file,deliveryId:input.taskId}));receiving=next;return next;
    }
    if(op==='chunk')return transfers.chunk('peer:'+from,input.id,input);
    if(op==='finish')return transfers.finish('peer:'+from,input.id,input);
    if(op==='cancel')return transfers.remove('peer:'+from,input.id);
    fail('不支持的文件操作');
  }
  async function handle(envelope) {
    const {signature:proof,...message}=envelope;
    const peer=peers().find(p=>p.id===message.from);
    if(!peer||message.to!==config.id||!Number.isSafeInteger(message.at)||Math.abs(Date.now()-message.at)>60000||!/^[a-f0-9]{24}$/.test(message.nonce)||!verifyWith(peer.publicKey,message,proof))fail('未授权的电脑或签名已失效');
    for(const [nonce,at] of seen)if(Date.now()-at>120000)seen.delete(nonce);
    const replayKey=message.from+':'+message.nonce;
    if(seen.has(replayKey)||seen.size>65536)fail('重复的文件请求，请重试');
    seen.set(replayKey,Date.now());
    const result=await receive(peer.id,message.op,message.input);
    const response={from:config.id,request:message.nonce,result};return {...response,signature:signature(response)};
  }
  async function relay(owner,input) {
    const peer=peers().find(p=>p.id===input.from&&p.owners.includes(owner));
    if(!peer)fail('请先通过此平板绑定源电脑和目标电脑');
    return receive(peer.id,input.op,input.input);
  }
  function receiptMatches(receipt,file) {return receipt&&receipt.size===file.size&&receipt.sha256===file.sha256&&/^[a-f0-9]{24}$/.test(receipt.id);}
  async function run(job) {
    const controller=new AbortController();activeTasks.set(job.id,controller);
    const ensure=()=>{
      if(closed||controller.signal.aborted||job.state==='cancelled')throw new Error('传输已取消或服务已停止');
      if(!peers().some(p=>p.id===job.targetId)){job.state='failed';throw new Error('目标电脑已解除文件传输绑定');}
    };
    let peer;
    try {
      await transfers.outgoing(job.file.id);ensure();
      peer=peers().find(p=>p.id===job.targetId);
      await refreshTargets(true);ensure();
      const target=targets().find(t=>t.id===job.targetId);
      if(!target?.online){job.state='offline';job.error='目标设备已离线，等待重新上线';return;}
      if(target.connection==='relay'){job.state='waiting-relay';job.error='目标在线，等待平板逐片中转';return;}
      job.state='sending';job.route='direct';job.error='';await save();ensure();
      const call=(op,input)=>remote(peer,op,input,controller.signal);
      let up=await call('begin',{taskId:job.id,file:job.file});ensure();
      if(up.done){if(!receiptMatches(up.done,job.file))throw new Error('接收端回执与文件不一致');}
      else {
        if(!/^[a-f0-9]{24}$/.test(up.id)||!Number.isSafeInteger(up.offset)||up.offset<0||up.offset>job.file.size)throw new Error('目标返回的进度无效');
        if(up.offset&&await transfers.prefix(job.file.id,up.offset)!==up.prefixSha256){ensure();await call('cancel',{id:up.id});up=await call('begin',{taskId:job.id,file:job.file});ensure();}
        let offset=up.offset;job.offset=offset;
        while(offset<job.file.size){
          ensure();const chunk=await transfers.download(job.file.id,offset);ensure();
          if(chunk.offset<=offset)throw new Error('源文件分片不完整');
          const result=await call('chunk',{id:up.id,offset,data:chunk.data});ensure();
          if(result.offset!==chunk.offset)throw new Error('目标返回的进度无效');offset=result.offset;job.offset=offset;
        }
        ensure();job.state='finishing';await save();ensure();
        const receipt=await call('finish',{id:up.id,sha256:job.file.sha256});ensure();
        if(!receiptMatches(receipt,job.file))throw new Error('接收端回执与文件不一致');
      }
      job.state='done';job.offset=job.file.size;job.error='';
    } catch(error) {
      if(job.state!=='cancelled'&&!closed){
        if(job.state==='failed'||!peer||error.remoteFailure||/回执|进度无效|源文件分片/.test(error.message)){job.state='failed';job.error=error.message;}
        else {connections.set(peer.id,{online:false,at:now(),lastSeen:connections.get(peer.id)?.lastSeen||null});job.state=availability(peer.id,'computer').online?'waiting-relay':'offline';job.error=job.state==='offline'?'连接已中断，等待目标设备重新上线':'直传未完成：'+error.message;}
      }
    } finally {activeTasks.delete(job.id);await save();}
  }
  async function runPump() {
    if(active||closed)return;active=true;
    try{while(!closed){const batch=jobs.filter(j=>j.state==='queued').slice(0,3);if(!batch.length)break;await Promise.all(batch.map(async job=>{try{await run(job);}catch(e){job.state='failed';job.error=e.message;await save();}}));}}finally{active=false;}
  }
  function pump() {
    if(active||closed)return pumping||Promise.resolve();
    const task=runPump();pumping=task;
    return task.finally(()=>{if(pumping===task)pumping=undefined;});
  }
  async function sendBatch(fileIds,targetIds,owner,requestId) {
    if(!Array.isArray(fileIds)||!fileIds.length||fileIds.length>10||!Array.isArray(targetIds)||!targetIds.length||targetIds.length>32)fail('请选择 1–10 个文件和 1–32 个目标');
    if(requestId!==undefined&&!/^[a-f0-9]{24}$/.test(requestId))fail('发送请求编号无效');
    const fingerprint=JSON.stringify([[...new Set(fileIds)].sort(),[...new Set(targetIds)].sort()]);
    const previous=requestId&&jobs.filter(j=>j.requestId===requestId&&j.requestOwner===(owner||'desktop'));
    if(previous?.length){if(previous[0].requestFingerprint!==fingerprint)fail('发送请求内容已改变');return {jobs:previous.map(j=>({...j})),rejectedTargets:previous[0].requestRejected||[],duplicate:true};}
    let selected=[...new Set(targetIds)].map(target=>targets().find(t=>t.id===target)||fail('目标设备未绑定'));
    if(owner&&selected.some(t=>t.kind==='tablet'?t.id!==owner:!peers().some(p=>p.id===t.id&&p.owners.includes(owner))))fail('目标设备不属于此平板');
    await refreshTargets(true);const current=targets();
    const rejectedTargets=selected.filter(t=>!current.find(c=>c.id===t.id)?.online).map(t=>({id:t.id,name:t.name,reason:'设备已离线，未发送'}));
    selected=selected.filter(t=>current.find(c=>c.id===t.id)?.online);
    if(!selected.length)fail(rejectedTargets.map(t=>t.name).join('、')+' 已离线，无法发送文件；请开机后重试');
    const files=[];for(const fileId of new Set(fileIds))files.push(await transfers.outgoing(fileId));
    if(jobs.filter(j=>!terminal.has(j.state)).length+files.length*selected.length>256)fail('待处理传输过多，请先取消旧任务');
    const created=[];
    for(const file of files)for(const target of selected){const job={id:id(),requestId,requestOwner:owner||'desktop',requestFingerprint:fingerprint,requestRejected:rejectedTargets,file,targetId:target.id,targetName:target.name,targetKind:target.kind,state:target.kind==='computer'?'queued':'waiting-device',offset:0,route:target.kind==='computer'?'direct':'tablet',at:new Date().toISOString(),error:''};jobs.push(job);created.push(job);}
    jobs=jobs.filter(j=>!terminal.has(j.state)||Date.now()-Date.parse(j.at)<86400000).slice(-1024);await save();void pump();return {jobs:created.map(j=>({...j})),rejectedTargets};
  }
  function send(...args){const operation=dispatching.catch(()=>{}).then(()=>sendBatch(...args));dispatching=operation;return operation;}
  async function update(jobId,action,owner,offset,receipt,errorText) {
    const job=jobs.find(j=>j.id===jobId&&visible(j,owner));if(!job)fail('找不到传输任务');
    if(action==='cancel'){if(job.state==='done')fail('文件已经送达');if(job.state==='finishing')fail('目标正在校验并保存文件，请稍候查看结果');job.state='cancelled';job.error='';activeTasks.get(job.id)?.abort();}
    else if(action==='retry'){if(job.state!=='done'&&job.state!=='sending'&&job.state!=='finishing'&&job.state!=='relaying'){await requireOnline([job.targetId]);job.state=job.targetKind==='computer'?'queued':'waiting-device';job.error='';}}
    else if(['progress','done','claim','lease','finalizing','fail'].includes(action)){
      if(!owner||terminal.has(job.state)||!['waiting-relay','relaying','waiting-device','finishing'].includes(job.state))fail('任务无法中转');
      if(job.relayOwner&&job.relayOwner!==owner&&Date.now()-(job.relayAt||0)<60000)fail('另一个平板正在处理中');
      if(action!=='claim'&&job.relayOwner!==owner)fail('请先领取传输任务');
      if(job.state==='finishing'&&action==='claim')fail('接收端正在校验文件');
      job.relayOwner=owner;job.relayAt=Date.now();
      if(action==='fail'){job.state='failed';job.error=String(errorText||'接收设备未能保存文件').slice(0,240);}
      if(action==='finalizing')job.state='finishing';
      if(action==='lease'||action==='progress'){const heartbeat=controllers.get(owner)||{onlinePeers:new Map()};heartbeat.at=now();if(job.targetKind==='computer'&&action==='progress')heartbeat.onlinePeers.set(job.targetId,now());controllers.set(owner,heartbeat);}
      if(action==='claim'){if(!availability(job.targetId,job.targetKind).online)fail('目标设备已离线，无法中转');job.state=job.targetKind==='tablet'?'waiting-device':'relaying';job.route=job.targetKind==='tablet'?'tablet':'relay';}
      if(action==='progress'||action==='done'){if(!Number.isSafeInteger(offset)||offset<0||offset>job.file.size)fail('传输进度无效');job.offset=offset;}
      if(action==='done'){if(!receiptMatches(receipt,job.file))fail('接收端回执与文件不一致');if(offset!==job.file.size)fail('文件尚未传完');job.state='done';job.error='';}
    } else if(action==='release'&&owner&&job.relayOwner===owner&&!terminal.has(job.state)){job.state=job.targetKind==='tablet'?'waiting-device':'waiting-relay';delete job.relayOwner;}
    else fail('不支持此任务操作');
    await save();if(action==='retry')void pump();return {...job};
  }
  const retryTimer=setInterval(()=>{void refreshTargets().then(()=>{for(const j of jobs)if(['waiting-relay','offline'].includes(j.state)&&Date.now()-(j.lastAttempt||Date.parse(j.at))>30000&&availability(j.targetId,j.targetKind).online){j.state='queued';j.lastAttempt=Date.now();}void pump();}).catch(()=>{});},5000);retryTimer.unref();
  return {register,targets,refreshTargets,presence,touch,list,send,fileInUse:fileId=>jobs.some(j=>j.file.id===fileId&&!terminal.has(j.state)),update,handle,relay,async revoke(owner){await register(owner,[]);for(const [jobId,controller] of activeTasks){const job=jobs.find(j=>j.id===jobId);if(job&&!peers().some(p=>p.id===job.targetId)){job.state='failed';job.error='目标已解除绑定，传输已停止';controller.abort();}}},async close(){closed=true;for(const controller of activeTasks.values())controller.abort();clearInterval(retryTimer);await Promise.allSettled([pumping,checking,registering,receiving,dispatching]);await saving.catch(()=>{});},};
}
