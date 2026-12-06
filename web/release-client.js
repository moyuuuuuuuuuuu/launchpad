window.createLaunchpadReleaseClient=function(context){
  'use strict';
  const Core=window.LaunchpadReleaseCore,now=context.now||Date.now;
  let settings,record=null,loaded=false,catalog=null,prepared=null,epoch=0,queue=Promise.resolve(),observedRevision=0,observedHash='',active=false;
  const copy=value=>JSON.parse(JSON.stringify(value));
  const guard=ticket=>{if(ticket!==epoch||context.isDemo?.()||context.isSuspended?.())throw new Error('版本请求已暂停，请返回启动台后重试');};
  const decode=value=>{if(typeof value!=='string'||!value||!/^[A-Za-z0-9_-]+$/.test(value))throw new Error('版本目录编码无效');const text=atob(value.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-value.length%4)%4));if(btoa(text).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')!==value)throw new Error('版本目录编码无效');return Uint8Array.from(text,char=>char.charCodeAt(0));};
  function parse(token,metadataOnly=false){if(typeof token!=='string'||token.length>262144)throw new Error('版本目录过大');const parts=token.split('.');if(parts.length!==4||parts[0]!=='lpr1'||!/^[A-Za-z0-9_-]{1,64}$/.test(parts[1])||decode(parts[3]).length!==64)throw new Error('版本目录协议无效');const bytes=decode(parts[2]),raw=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)),value=metadataOnly?raw:Core.normalize(raw,settings.allowedDownloadOrigins);return {value,hash:new window.LaunchpadTransferCore.Hash().update(bytes).digest()};}
  function at(){return new Date(Math.max(now(),record?Date.parse(record.clockFloor):0)).toISOString();}
  function inspect(value,metadataOnly=false){
    const fields=['schema','revision','contentHash','generatedAt','clockFloor','catalog'];
    if(!value||Object.keys(value).length!==fields.length||fields.some(key=>!Object.hasOwn(value,key))||value.schema!==1||!Number.isInteger(value.revision)||value.revision<1||!/^[a-f0-9]{64}$/.test(value.contentHash))throw new Error('版本记录无法读取，原记录已保留');
    const checked=parse(value.catalog,metadataOnly);if(checked.value.schema!==1||checked.value.product!=='launchpad-releases'||checked.value.revision!==value.revision||checked.hash!==value.contentHash||checked.value.generatedAt!==value.generatedAt||!Number.isFinite(Date.parse(value.clockFloor))||Date.parse(value.clockFloor)<Date.parse(value.generatedAt))throw new Error('版本记录不一致，原记录已保留');return checked;
  }
  async function load(ticket){
    if(loaded)return;settings=await context.bridge('config',{});guard(ticket);
    if(settings?.schema!==1||typeof settings.configured!=='boolean'||typeof settings.version!=='string'||!Number.isInteger(settings.build)||settings.build<0||!Number.isInteger(settings.minimumRevision)||settings.minimumRevision<1||settings.minimumRevision>2147483647||!['android-universal','ios-arm64'].includes(settings.platform)||settings.signerSha256!==null&&!/^[a-f0-9]{64}$/.test(settings.signerSha256)||!Array.isArray(settings.allowedDownloadOrigins))throw new Error('原生版本配置无效，请更新安装版');
    observedRevision=Math.max(observedRevision,settings.minimumRevision);
    if(settings.configured){Core.publicOrigin(settings.serviceOrigin);settings.allowedDownloadOrigins.forEach(Core.publicOrigin);const saved=await context.bridge('read',{});guard(ticket);record=saved.record??null;if(record){inspect(record,true);observedRevision=Math.max(observedRevision,record.revision);}}
    loaded=true;
  }
  async function accept(token,ticket){
    const checked=parse(token);Core.freshness(checked.value,at(),Math.max(observedRevision,record?.revision||0));
    if(checked.value.revision===observedRevision&&observedHash&&observedHash!==checked.hash)throw new Error('同一版本目录修订内容冲突');
    observedRevision=checked.value.revision;observedHash=checked.hash;
    const saved=await context.bridge('accept',{catalog:token});guard(ticket);
    const confirmed=inspect(saved?.record);if(saved.record.catalog!==token||confirmed.hash!==checked.hash)throw new Error('原生端未确认保存此版本目录');
    record=copy(saved.record);catalog=confirmed.value;return catalog;
  }
  async function status(ticket){
    let result=catalog,error='';
    if(!result&&record)try{result=await accept(record.catalog,ticket);}catch(failure){guard(ticket);error=failure.message;}
    if(result)try{Core.freshness(result,at(),observedRevision);}catch(failure){result=null;error=failure.message;}
    let recommendation=null,license=null;
    if(result){try{license=await context.localLicense?.();}catch{}guard(ticket);
      const allowsPro=version=>!!license&&!license.error&&license.deviceStatus!=='revoked'&&window.LaunchpadLicenseCore.allows({revoked:false,subscriptionActive:license.access==='subscription',trialActive:license.access==='trial',claims:{fallbackFeatureVersion:license.fallbackFeatureVersion||null}},version);
      recommendation=Core.select(result,{target:settings.platform,installedBuild:settings.build,installedSigner:settings.signerSha256,allowsPro});
    }
    if(result&&settings.downloadSupported===true){const response=await context.bridge('prepared',{});guard(ticket);prepared=checkPrepared(response?.prepared??null,result);}
    return {configured:settings.configured,version:settings.version,build:settings.build,platform:settings.platform,revision:result?.revision||null,catalog:result,recommendation,error,downloadSupported:settings.downloadSupported===true,canInstallPackages:settings.canInstallPackages===true,prepared:result?prepared:null};
  }
  function checkPrepared(value,current=catalog){
    if(value===null)return null;const artifact=current?.releases.find(release=>release.version===value.version)?.artifacts.find(artifact=>artifact.target===settings.platform);
    if(!artifact||!/^[a-f0-9]{32}$/.test(value?.id||'')||value.verified!==true||value.installed!==false||value.build!==artifact.build||value.size!==artifact.size||Core.artifactBlock(artifact,{installedBuild:settings.build,installedSigner:settings.signerSha256}))throw new Error('原生下载记录与当前版本目录不匹配');return copy(value);
  }
  async function execute(operation,ticket,input){guard(ticket);await load(ticket);guard(ticket);
    if(operation==='refresh'){
      if(!settings.configured)throw new Error('正式版本交付尚未配置，当前没有可验证的下载');
      const response=await context.bridge('fetch',{});guard(ticket);
      if(response?.status!==200||!response.body||response.body.configured!==true||typeof response.body.catalog!=='string')throw new Error('正式安装包目录尚不可用，已有许可和配置保留');
      await accept(response.body.catalog,ticket);
    }else if(['download','install','installSettings','discard'].includes(operation)){
      if(settings.downloadSupported!==true)throw new Error('此安装渠道不使用直接下载安装，请通过原渠道更新');
      if(!catalog&&record)await accept(record.catalog,ticket);if(!catalog)throw new Error('请先检查正式版本目录');Core.freshness(catalog,at(),observedRevision);
      if(operation==='download'){
        const artifact=catalog.releases.find(release=>release.version===input.version)?.artifacts.find(artifact=>artifact.target===settings.platform);
        if(!artifact||Core.artifactBlock(artifact,{installedBuild:settings.build,installedSigner:settings.signerSha256}))throw new Error('此安装包构建号或签名不兼容，不能覆盖升级');
        const downloaded=await context.bridge('download',{version:input.version});guard(ticket);prepared=checkPrepared(downloaded);
      }else{
        if(!prepared||prepared.id!==input.id)throw new Error('请重新读取已下载的安装包');
        const result=await context.bridge(operation,{id:input.id});guard(ticket);
        if(operation==='discard'){if(result?.ok!==true)throw new Error('下载缓存移除未确认');prepared=null;}
        else{if(result?.installed!==false||result?.handedToSystem!==true&&result?.openedSettings!==true&&result?.needsPermission!==true)throw new Error('系统安装操作未确认');return copy(result);}
      }
    }else if(operation!=='status')throw new Error('版本目录操作无效');
    return status(ticket);
  }
  const invalidate=()=>{epoch++;loaded=false;catalog=null;prepared=null;};
  return {run(operation='status',input={}){const ticket=epoch,payload=copy(input),task=queue.catch(()=>{}).then(async()=>{active=true;try{return await execute(operation,ticket,payload);}finally{active=false;}});queue=task;return task;},async cancel(){invalidate();return context.bridge('cancel',{});},suspend(){invalidate();if(active)void context.bridge('cancel',{}).catch(()=>{});},get supported(){return typeof context.bridge==='function';}};
};
