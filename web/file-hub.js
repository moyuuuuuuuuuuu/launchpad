window.createLaunchpadFileHub=function(ctx){
 'use strict';
 const C=window.LaunchpadTransferCore,{api,devices,native,callbacks,nextId,isDemo}=ctx;
 function nativeCall(method,args=[],timeout=120000){return new Promise((resolve,reject)=>{if(!native?.[method])return reject(new Error('请更新客户端'));const id='files-'+nextId(),timer=setTimeout(()=>{callbacks.delete(id);reject(new Error('本机文件操作超时'));},timeout);callbacks.set(id,{resolve,reject,timer});try{native[method](id,...args);}catch(e){clearTimeout(timer);callbacks.delete(id);reject(e);}});}
 const shelf=ctx.shelf||window.createTransferShelf(nativeCall,native),listeners=new Set(),caps=new Map(),connections=new Map();
 let onlineCheck;const requests=new Map();
 const newId=()=>[...crypto.getRandomValues(new Uint8Array(12))].map(v=>v.toString(16).padStart(2,'0')).join('');
 const localHistory=Array.isArray(ctx.state?.fileTransfers)?ctx.state.fileTransfers:[];for(const job of localHistory)if(!['done','failed','cancelled'].includes(job.state)){job.state='failed';job.error='上次传输已中断，请重新选择源文件后续传';}
 const saveHistory=()=>{if(ctx.state){ctx.state.fileTransfers=localHistory.slice(-100);ctx.save?.();}};
 let activeLease=null,pulsing=false,finalizing=false;
 let epoch=0,working=false,manual=false,lastSync=0,report='',suspended=false;
 const power=ctx.power,knownJobs=new Map();
 const pendingStates=new Set(['queued','sending','waiting-relay','relaying','waiting-device','finishing']);
 function updateActivity(){
   if(suspended){power?.setTransferActive(false);return;}
   const pending=[...knownJobs].some(([source,jobs])=>online(source)===true&&jobs.some(job=>pendingStates.has(job.state)&&(job.targetKind==='tablet'||online(job.targetId)===true)));
   power?.setTransferActive(manual||!!activeLease||pending);
 }
 const emit=text=>{if(text!==undefined)report=text;for(const listener of listeners)listener(report);};
 const guard=e=>{if(e!==epoch||document.hidden||suspended)throw new Error('传输已中断，平板未完成缓存将清理');};
 const receiptMatches=(r,f)=>r&&r.size===f.size&&r.sha256===f.sha256&&/^[a-f0-9]{24}$/.test(r.id);
 const valid=f=>{if(!f||!Number.isSafeInteger(f.size)||f.size<0||f.size>C.limit||!/^[a-f0-9]{24}$/.test(f.id)||!/^[a-f0-9]{64}$/.test(f.sha256))throw new Error('文件信息无效，请更新电脑控制端');};
 async function refreshOnline(force=false){
   if(isDemo())return;
   if(onlineCheck)return onlineCheck;
   onlineCheck=Promise.all(devices().filter(d=>force||!connections.has(d.id)||Date.now()-connections.get(d.id).at>=4000).map(async d=>{
     try{
       let info;
       if(ctx.probe)info=await ctx.probe(d);
       else if(!crypto.subtle&&!native){
         // LAN HTTP pages do not expose WebCrypto. Keep the existing paired status
         // check there; computer-to-computer preflight still verifies signatures.
         info=await api('status','GET',undefined,d);
         if(info.id!==d.id||!d.publicKey?.x||!d.publicKey?.y||info.publicKey?.x!==d.publicKey.x||info.publicKey?.y!==d.publicKey.y)throw new Error('电脑身份无法确认');
       } else {
         const challenge=[...crypto.getRandomValues(new Uint8Array(32))].map(v=>v.toString(16).padStart(2,'0')).join('');
         info=await api('info?challenge='+challenge,'GET',undefined,d);
         if(!await window.LaunchpadConnection.verifyIdentity(d.publicKey,d.id,challenge,info))throw new Error('电脑身份无法确认');
       }
       caps.set(d.id,info.capabilities||[]);connections.set(d.id,{online:true,at:Date.now()});
     }catch{caps.delete(d.id);connections.set(d.id,{online:false,at:Date.now()});}
   })).finally(()=>{onlineCheck=null;updateActivity();});return onlineCheck;
 }
 function online(id){const c=connections.get(id);return c&&Date.now()-c.at<10000?c.online:null;}
 async function requireOnline(targets){await refreshOnline(true);const offline=targets.filter(d=>online(d.id)!==true);if(offline.length)throw new Error(offline.map(d=>d.name).join('、')+' 已离线，无法发送文件');}
 async function heartbeat(){
   const live=devices().filter(d=>online(d.id)===true&&caps.get(d.id)?.includes('fileMesh'));
   await Promise.all(live.map(d=>api('file-mesh/presence','POST',{onlinePeers:live.filter(p=>p.id!==d.id).map(p=>p.id)},d).catch(()=>{})));
 }
 async function sync(force=false){
   if(isDemo())return;await refreshOnline(force);
   if(force||Date.now()-lastSync>=15000){lastSync=Date.now();
     const hosts=devices().filter(d=>/^[a-f0-9]{24}$/.test(d.id)&&d.publicKey&&d.address);
     for(const host of hosts){if(online(host.id)!==true||!caps.get(host.id)?.includes('fileMesh'))continue;try{await api('file-mesh/peers','POST',{peers:hosts.filter(d=>d.id!==host.id).map(d=>({id:d.id,name:(d.computerName||d.name).slice(0,80),address:d.address,publicKey:d.publicKey,httpsRequired:d.httpsRequired===true}))},host);}catch{}}
   }
   await heartbeat();
 }
 async function relay(source,job,e){
   const target=devices().find(d=>d.id===job.targetId);if(!target)throw new Error('目标电脑已移除');await requireOnline([target]);await heartbeat();
   const relayCall=(op,input)=>api('file-mesh/relay','POST',{from:source.id,op,input},target);
   let receipt;let up=await relayCall('begin',{taskId:job.id,file:job.file});guard(e);
   if(up.done){if(!receiptMatches(up.done,job.file))throw new Error('接收回执与文件不一致');receipt=up.done;}else{
    if(up.offset){const proof=await api('files/'+job.file.id+'/prefix?length='+up.offset,'GET',undefined,source);guard(e);if(proof.sha256!==up.prefixSha256){await relayCall('cancel',{id:up.id});up=await relayCall('begin',{taskId:job.id,file:job.file});}}
    let offset=up.offset;
    if(!Number.isSafeInteger(offset)||offset<0||offset>job.file.size)throw new Error('接收端进度无效');
    while(offset<job.file.size){guard(e);let chunk=await api('files/'+job.file.id+'/chunk?offset='+offset,'GET',undefined,source);guard(e);if(chunk.offset<=offset||chunk.offset>job.file.size||C.decode(chunk.data).length!==chunk.offset-offset)throw new Error('源电脑分片无效');const result=await relayCall('chunk',{id:up.id,offset,data:chunk.data});guard(e);if(result.offset!==chunk.offset)throw new Error('接收端进度不一致');offset=chunk.offset;chunk=null;await api('file-mesh/update','POST',{id:job.id,action:'progress',offset},source);emit('正在中转 '+job.file.name+' · '+Math.round(offset/Math.max(1,job.file.size)*100)+'%');}
    guard(e);await api('file-mesh/update','POST',{id:job.id,action:'finalizing'},source);finalizing=true;emit('正在校验并保存 '+job.file.name);receipt=await relayCall('finish',{id:up.id,sha256:job.file.sha256});if(!receiptMatches(receipt,job.file))throw new Error('接收回执与文件不一致');
   }
   guard(e);await api('file-mesh/update','POST',{id:job.id,action:'done',offset:job.file.size,receipt},source);emit('已送达 '+target.name+' · 中转不保留文件');
 }
 async function saveFrom(source,file,id,e,onProgress,onFinalize){
   valid(file);let record,complete=false;
   try{
    guard(e);record=await shelf('begin',{id:id||undefined,name:file.name,size:file.size,sha256:file.sha256});guard(e);
    if(record.complete){complete=true;return record;}
    // Any interrupted tablet download is discarded; only complete intentional saves survive.
    if(record.offset){await shelf('remove',{id:record.id});record=await shelf('begin',{id:record.id,name:file.name,size:file.size,sha256:file.sha256});}
    let offset=0;
    while(offset<file.size){guard(e);let chunk=await api('files/'+file.id+'/chunk?offset='+offset,'GET',undefined,source);guard(e);if(chunk.offset<=offset||chunk.offset>file.size||C.decode(chunk.data).length!==chunk.offset-offset)throw new Error('下载分片无效');const saved=await shelf('append',{id:record.id,offset,data:chunk.data});guard(e);if(saved.offset!==chunk.offset)throw new Error('暂存进度无效');offset=chunk.offset;chunk=null;if(onProgress)await onProgress(offset);guard(e);emit('正在接收到平板 '+file.name+' · '+Math.round(offset/Math.max(1,file.size)*100)+'%');}
    guard(e);if(onProgress)await onProgress(file.size);if(onFinalize)await onFinalize();finalizing=true;emit('正在校验并保存 '+file.name);const done=await shelf('finish',{id:record.id,sha256:file.sha256});guard(e);if(!done.complete||!receiptMatches(done,file))throw new Error('本机保存回执与文件不一致');guard(e);complete=true;return done;
   }finally{finalizing=false;if(record&&!complete)await shelf('remove',{id:record.id}).catch(()=>{});}
 }
 async function tick(){
   if(working||manual||isDemo()||document.hidden||suspended)return;working=true;const e=epoch;
   try{
    await sync();guard(e);
    for(const source of devices()){
     if(online(source.id)!==true||!caps.get(source.id)?.includes('fileMesh')){knownJobs.delete(source.id);continue;}
     let jobs;try{jobs=(await api('file-mesh/jobs','GET',undefined,source)).jobs;if(!Array.isArray(jobs))throw Error('传输任务无效');knownJobs.set(source.id,jobs);updateActivity();}catch{knownJobs.delete(source.id);continue;}
     for(const job of jobs.filter(j=>['waiting-relay','relaying','waiting-device'].includes(j.state))){
      guard(e);valid(job.file);
      if(job.targetKind==='computer'&&!devices().some(d=>d.id===job.targetId))continue;
      if(job.targetKind==='computer'&&online(job.targetId)!==true)continue;
      try{
       await api('file-mesh/update','POST',{id:job.id,action:'claim'},source);activeLease={source,id:job.id};updateActivity();guard(e);
       if(job.targetKind==='tablet'){
        const receipt=await saveFrom(source,job.file,job.id,e,offset=>api('file-mesh/update','POST',{id:job.id,action:'progress',offset},source),()=>api('file-mesh/update','POST',{id:job.id,action:'finalizing'},source));guard(e);await api('file-mesh/update','POST',{id:job.id,action:'done',offset:job.file.size,receipt},source);emit('电脑明确发送到平板：已保存 '+job.file.name);
       }else await relay(source,job,e);
       job.state='done';
      }catch(error){const failed=/空间不足|接收目录|校验失败|回执.*不一致|文件信息无效|授权.*失效/.test(error.message);await api('file-mesh/update','POST',{id:job.id,action:failed?'fail':'release',error:error.message},source).catch(()=>{});job.state=failed?'failed':job.state;emit(error.message);if(e!==epoch||suspended)throw error;}finally{activeLease=null;finalizing=false;updateActivity();}
     }
    }
   }catch(error){if(e!==epoch)emit('传输中断，平板未完成缓存已清理');}
   finally{working=false;updateActivity();}
 }
 async function exclusive(fn){if(working||manual)throw new Error('正在传输，请等待完成或先取消');if(isDemo())throw new Error('体验模式不传输真实文件');manual=true;suspended=false;updateActivity();const e=epoch;try{return await fn(e);}finally{manual=false;updateActivity();}}
 async function sendLocal(file,targets){return exclusive(async e=>{
   if(!targets.length)throw new Error('请选择目标设备');await refreshOnline(true);if(!targets.some(d=>online(d.id)===true))throw new Error('目标设备已离线，无法发送文件');if(file.size>C.limit)throw new Error('单文件支持至 8 GB');
   const local=!!file.complete;let hash=file.sha256;
   if(!local){const digest=new C.Hash();for(let offset=0;offset<file.size;offset+=C.chunkSize){guard(e);digest.update(new Uint8Array(await file.slice(offset,offset+C.chunkSize).arrayBuffer()));emit('正在校验 '+file.name+' · '+Math.round(Math.min(file.size,offset+C.chunkSize)/Math.max(1,file.size)*100)+'%');}hash=digest.digest();}
   const deliveryId=new C.Hash().update(new TextEncoder().encode(hash+':'+file.name+':'+file.size)).digest().slice(0,24);
   const readPart=async(offset,limit=C.chunkSize)=>local?await shelf('chunk',{id:file.id,offset,limit}):{data:C.encode(new Uint8Array(await file.slice(offset,offset+limit).arrayBuffer()))};
   const outcomes=[];
   for(const target of targets){
    const localJob={id:newId(),file:{id:deliveryId,name:file.name,size:file.size,sha256:hash},targetId:target.id,targetName:target.name,state:'sending',offset:0,route:'tablet',at:new Date().toISOString(),error:''};localHistory.push(localJob);if(localHistory.length>100)localHistory.splice(0,localHistory.length-100);saveHistory();
    try{
      guard(e);await requireOnline([target]);let created=await api('files','POST',{name:file.name,size:file.size,sha256:hash,deliveryId},target);
      if(created.done){if(!receiptMatches(created.done,{size:file.size,sha256:hash}))throw new Error('接收回执与文件不一致');localJob.state='done';localJob.offset=file.size;outcomes.push(target.name+'：已存在，跳过传输');continue;}
      let offset=created.offset||0;
      if(!Number.isSafeInteger(offset)||offset<0||offset>file.size)throw new Error('接收端进度无效');
      if(offset){const prefix=new C.Hash();let read=0;while(read<offset){guard(e);const part=await readPart(read,Math.min(C.chunkSize,offset-read)),bytes=C.decode(part.data);prefix.update(bytes.subarray(0,Math.min(bytes.length,offset-read)));if(!bytes.length)throw new Error('本机文件分片无效');read+=Math.min(bytes.length,offset-read);}
       if(prefix.digest()!==created.prefixSha256){await api('files/'+created.id,'DELETE',undefined,target);created=await api('files','POST',{name:file.name,size:file.size,sha256:hash,deliveryId},target);offset=0;}
      }
      while(offset<file.size){guard(e);const part=await readPart(offset,Math.min(C.chunkSize,created.chunkSize||49152));guard(e);const result=await api('files/'+created.id+'/chunk','POST',{offset,data:part.data},target);const length=C.decode(part.data).length;if(!length||result.offset!==offset+length)throw new Error('接收端进度无效');offset=result.offset;localJob.offset=offset;emit('发送到 '+target.name+' · '+Math.round(offset/Math.max(1,file.size)*100)+'%');}
      guard(e);localJob.state='finishing';finalizing=true;emit('正在校验并保存 '+file.name);const receipt=await api('files/'+created.id+'/finish','POST',{sha256:hash},target);if(!receiptMatches(receipt,{size:file.size,sha256:hash}))throw new Error('接收回执与文件不一致');localJob.state='done';localJob.offset=file.size;outcomes.push(target.name+'：已送达');
    }catch(error){localJob.state=e!==epoch?'cancelled':'failed';localJob.error=error.message;outcomes.push(target.name+'：'+error.message);if(e!==epoch)throw error;}finally{finalizing=false;saveHistory();}
   }emit(outcomes.join('；'));return outcomes;
 });}
 function suspend(){if(suspended)return;epoch++;suspended=true;knownJobs.clear();power?.setTransferActive(false);scanTask?.pause();pulseTask?.pause();void shelf('purge').catch(()=>{});emit('传输已中断，平板未完成缓存已清理');}
 const boot=shelf('purge').catch(()=>{});
 async function pulse(){if(pulsing||document.hidden||suspended||(!working&&!manual))return;pulsing=true;try{await refreshOnline();await heartbeat();if(activeLease)await api('file-mesh/update','POST',{id:activeLease.id,action:'lease'},activeLease.source);}catch{}finally{pulsing=false;}}
 let scanTask,pulseTask,interval;
 if(power){scanTask=power.schedule(3000,()=>boot.then(tick),{initialDelay:1500});pulseTask=power.schedule(3000,pulse);}
 else{interval=setInterval(()=>{void pulse();void boot.then(tick);},3000);setTimeout(()=>void boot.then(tick),1500);}
 function resume(){suspended=false;lastSync=0;if(scanTask){scanTask.resume();pulseTask.resume();}else void tick();}
 document.addEventListener('visibilitychange',()=>{if(document.hidden)suspend();else resume();});window.addEventListener('pagehide',suspend);
 return {
  cancel(){epoch++;void shelf('purge').catch(()=>{});emit('已中断，平板未完成缓存已清理');},
  online,refreshOnline,localJobs:()=>localHistory.slice(-100).reverse().map(j=>({...j})),
  shelf,subscribe(fn){listeners.add(fn);fn(report);return()=>listeners.delete(fn);},
  async exportText(name,text){return exclusive(async e=>{
   await boot;guard(e);
   if(typeof name!=='string'||!/^launchpad-workspace-(default|[a-f0-9]{32})\.json$/.test(name)||typeof text!=='string'||text.length>2*1024*1024)throw new Error('场景配置导出信息无效');
   const bytes=new TextEncoder().encode(text);if(bytes.length>2*1024*1024)throw new Error('场景配置超过 2 MB');
   const digest=new C.Hash().update(bytes).digest();let record,exportStarted=false;
   try{
    record=await shelf('begin',{name,size:bytes.length,sha256:digest});
    for(let offset=0;offset<bytes.length;offset+=C.chunkSize){guard(e);const part=bytes.subarray(offset,offset+C.chunkSize),reply=await shelf('append',{id:record.id,offset,data:C.encode(part)});if(reply.offset!==offset+part.length)throw new Error('场景配置导出进度无效');}
    guard(e);await shelf('finish',{id:record.id,sha256:digest});guard(e);exportStarted=true;
    await shelf('export',{id:record.id});let cleanupPending=false;await shelf('remove',{id:record.id}).catch(()=>{cleanupPending=true;});return {ok:true,cleanupPending};
   }catch(error){if(record&&!exportStarted)await shelf('remove',{id:record.id}).catch(()=>{});if(exportStarted)throw new Error('导出未确认，配置副本已保留在本机文件暂存，可稍后重试');throw error;}
  });},
  get busy(){return working||manual;},get cancellable(){return !finalizing;},suspend,resume,
  async save(source,file){return exclusive(async e=>{await requireOnline([source]);const result=await saveFrom(source,file,undefined,e);emit('已主动保存到平板，可稍后发送');return result;});},
  sendLocal,
  async dispatch(source,fileIds,targetIds){return exclusive(async e=>{await requireOnline([source]);await sync(true);guard(e);const key=JSON.stringify([source.id,[...fileIds].sort(),[...targetIds].sort()]);const requestId=requests.get(key)||newId();requests.set(key,requestId);const result=await api('file-mesh/send','POST',{fileIds:[...fileIds],targetIds:[...targetIds],requestId},source);knownJobs.set(source.id,result.jobs||[]);requests.delete(key);return result;});},
  async jobs(source){return isDemo()?[]:(await api('file-mesh/jobs','GET',undefined,source)).jobs;},
  async job(source,id,action){return api('file-mesh/update','POST',{id,action},source);},
  async removePrepared(source,id){return api('files/'+id,'DELETE',undefined,source);},
  async files(source){if(isDemo())return {files:[],maxSize:C.limit,chunkSize:C.chunkSize};await requireOnline([source]);return api('files','GET',undefined,source);},
  dispose(){suspend();clearInterval(interval);scanTask?.dispose();pulseTask?.dispose();}
 };
};
