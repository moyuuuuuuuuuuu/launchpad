(function(scope){
'use strict';
const fail=message=>{throw new TypeError(message);},object=value=>value&&typeof value==='object'&&!Array.isArray(value);
const exact=(value,fields)=>{if(!object(value)||Object.keys(value).length!==fields.length||fields.some(key=>!Object.hasOwn(value,key)))fail('版本目录字段无效');};
const stamp=value=>{if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)||!Number.isFinite(Date.parse(value))||new Date(value).toISOString()!==value)fail('版本目录时间无效');return Date.parse(value);};
function version(value){if(typeof value!=='string'||!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value))fail('只接受正式功能版本');const parts=value.split('.').map(Number);if(parts.some(part=>!Number.isSafeInteger(part)))fail('版本号过大');return parts;}
const compare=(a,b)=>{const x=version(a),y=version(b);return x[0]-y[0]||x[1]-y[1]||x[2]-y[2];};
const extensions={'android-universal':['apk'],'mac-arm64':['dmg','zip'],'mac-x64':['dmg','zip'],'windows-x64':['exe'],'ios-arm64':['ipa']};
function publicOrigin(value){
  try{const url=new URL(value),host=url.hostname.toLowerCase();if(url.protocol!=='https:'||url.origin!==value||url.username||url.password||!host.includes('.')||/^[\d.]+$/.test(host)||host.includes(':')||host.endsWith('.')||/(^|\.)(localhost|local|internal|home|lan)$/.test(host))throw 0;return url.origin;}catch{fail('下载来源必须是固定的公共 HTTPS 地址');}
}
function normalize(value,origins){
  exact(value,['schema','product','revision','generatedAt','expiresAt','releases']);
  if(value.schema!==1||value.product!=='launchpad-releases'||!Number.isSafeInteger(value.revision)||value.revision<1||value.revision>2147483647)fail('版本目录协议无效');
  const generated=stamp(value.generatedAt),expires=stamp(value.expiresAt);
  if(expires<=generated||expires-generated>30*86400000)fail('版本目录有效期最多 30 天');
  if(!Array.isArray(origins)||!origins.length||origins.length>20)fail('未配置可信下载来源');
  const allowed=new Set(origins.map(publicOrigin));
  if(!Array.isArray(value.releases)||value.releases.length>100)fail('版本目录条目过多');
  const versions=new Set(),urls=new Set();
  const releases=value.releases.map(release=>{
    exact(release,['version','featureVersion','releasedAt','transportProtocol','configurationSchema','artifacts']);const parts=version(release.version);
    if(release.featureVersion!==parts.slice(0,2).join('.')||versions.has(release.version))fail('功能版本归属重复或不一致');versions.add(release.version);
    const released=stamp(release.releasedAt);if(released>generated||release.transportProtocol!==1||release.configurationSchema!==1)fail('该版本缺少兼容的加密或配置支持');
    if(!Array.isArray(release.artifacts)||!release.artifacts.length||release.artifacts.length>5)fail('安装包条目无效');
    const targets=new Set();
    const artifacts=release.artifacts.map(artifact=>{
      exact(artifact,['target','fileName','url','size','sha256','build','packageId','signerSha256','publishedAt']);
      const target=artifact.target;if(!Object.hasOwn(extensions,target)||targets.has(target))fail('安装包平台无效或重复');targets.add(target);
      if(typeof artifact.fileName!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/.test(artifact.fileName)||!extensions[target].includes(artifact.fileName.split('.').pop())||/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(artifact.fileName))fail('安装包文件名无效');
      let url;try{url=new URL(artifact.url);if(url.username||url.password||url.hash||url.search||artifact.url.length>2048||!allowed.has(publicOrigin(url.origin))||decodeURIComponent(url.pathname.split('/').pop())!==artifact.fileName)throw 0;}catch{fail('安装包不在可信下载来源或文件名不一致');}
      if(urls.has(url.href))fail('不同安装包不能共用可覆盖的下载地址');urls.add(url.href);
      if(!Number.isSafeInteger(artifact.size)||artifact.size<1||artifact.size>8*1024**3||!Number.isSafeInteger(artifact.build)||artifact.build<1||artifact.build>2147483647)fail('安装包大小或构建号无效');
      if(!/^[a-f0-9]{64}$/.test(artifact.sha256)||!/^[a-f0-9]{64}$/.test(artifact.signerSha256))fail('安装包校验或签名指纹无效');
      const packageId=target.startsWith('mac-')||target==='windows-x64'?'com.moyuu.launchpad.companion':target==='ios-arm64'?'com.moyuu.launchpad.ios':'com.moyuu.launchpad';
      if(artifact.packageId!==packageId)fail('安装包不能更换原应用标识');
      const published=stamp(artifact.publishedAt);if(published<released||published>generated)fail('安装构建发布时间无效');
      return Object.freeze({...artifact,url:url.href});
    });
    return Object.freeze({...release,artifacts:Object.freeze(artifacts)});
  }).sort((a,b)=>compare(b.version,a.version));
  return Object.freeze({...value,releases:Object.freeze(releases)});
}
function freshness(catalog,at,minRevision=0){const now=stamp(at);if(!Number.isSafeInteger(minRevision)||minRevision<0||catalog.revision<minRevision)fail('版本目录早于已确认的修订');if(now<stamp(catalog.generatedAt)||now>=stamp(catalog.expiresAt))fail('版本目录尚未生效或已过期，请刷新；已有许可不受影响');}
function installation(target,build,signer){if(!Object.hasOwn(extensions,target)||!Number.isSafeInteger(build)||build<0||signer!==null&&!/^[a-f0-9]{64}$/.test(signer))fail('本机安装信息无效');}
function artifactBlock(artifact,{installedBuild=0,installedSigner=null}={}){
  installation(artifact.target,installedBuild,installedSigner);
  if(installedSigner!==null&&artifact.signerSha256!==installedSigner)return 'signer-mismatch';
  if(artifact.target==='android-universal'&&artifact.build<=installedBuild)return 'compatible-rebuild-required';
  if(installedBuild>0&&installedSigner===null)return 'installed-signer-required';
  return null;
}
function select(catalog,{target,allowsPro=()=>false,installedBuild=0,installedSigner=null}){
  installation(target,installedBuild,installedSigner);
  const forTarget=release=>{const artifact=release?.artifacts.find(value=>value.target===target);if(!artifact)return null;return Object.freeze({release,artifact,blocked:artifactBlock(artifact,{installedBuild,installedSigner})});};
  const available=catalog.releases.filter(release=>release.artifacts.some(value=>value.target===target));
  const latest=forTarget(available[0]),pro=forTarget(available.find(release=>allowsPro(release.version)===true));
  return Object.freeze({latest,pro,recommended:pro||latest,access:pro?'pro':'free'});
}
scope.LaunchpadReleaseCore={normalize,freshness,select,artifactBlock,version,compare,publicOrigin};
if(typeof module!=='undefined')module.exports=scope.LaunchpadReleaseCore;
})(typeof window==='undefined'?globalThis:window);
