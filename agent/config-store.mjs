import {readFile,lstat,readdir,mkdir,open,rename,link,rm} from 'node:fs/promises';
import {randomBytes,createHash,createPrivateKey,createPublicKey} from 'node:crypto';
import path from 'node:path';
import {validateScenes} from './commands.mjs';

const MAX=16*1024*1024,ID=/^[A-Za-z0-9_-]{1,128}$/;
const hash=value=>createHash('sha256').update(value).digest('hex');
const fail=message=>{throw Object.assign(new Error(message+'；原配置已保留，不会重建电脑身份或清除配对'),{code:'ELAUNCHPADCONFIG'});};
function object(value){return value&&typeof value==='object'&&!Array.isArray(value);}
function distinct(values){return new Set(values).size===values.length;}
export function validateAgentConfig(value){
 if(!object(value)||value.configurationSchema!==undefined&&value.configurationSchema!==1)fail('电脑配置格式不兼容');
 if(typeof value.id!=='string'||!/^[a-f0-9]{24}$/.test(value.id)||!Array.isArray(value.devices)||!Array.isArray(value.apps)||value.devices.length>10000||value.apps.length>20000)fail('电脑配置结构无效');
 if(typeof value.identityKey!=='string'||value.identityKey.length>16384)fail('原电脑身份密钥缺失或无效');
 try{const key=createPrivateKey(value.identityKey);if(key.asymmetricKeyType!=='ec'||key.asymmetricKeyDetails?.namedCurve!=='prime256v1')throw 0;}catch{fail('原电脑身份密钥缺失或无效');}
 if(!distinct(value.devices.map(device=>device?.id))||value.devices.some(device=>!object(device)||typeof device.id!=='string'||!ID.test(device.id)||typeof device.tokenHash!=='string'||!/^[a-f0-9]{64}$/.test(device.tokenHash)||device.controllerId!==undefined&&(typeof device.controllerId!=='string'||!ID.test(device.controllerId))))fail('已配对设备记录无效');
 if(!distinct(value.apps.map(app=>app?.id))||value.apps.some(app=>!object(app)||typeof app.id!=='string'||!/^[\w.-]{1,160}$/.test(app.id)||typeof app.name!=='string'||!app.name.trim()||typeof app.target!=='string'||!app.target||app.target.length>32768||app.kind!==undefined&&!['app','path','aumid','folder','website'].includes(app.kind)))fail('应用入口记录无效');
 if(value.displayName!==undefined&&(typeof value.displayName!=='string'||!value.displayName.trim()||value.displayName.length>80))fail('电脑名称无效');
 if(value.scenes!==undefined)try{validateScenes(value.scenes);}catch{fail('快捷流程记录无效');}
 if(value.filePeers!==undefined){
  if(!Array.isArray(value.filePeers)||value.filePeers.length>10000||!distinct(value.filePeers.map(peer=>peer?.id)))fail('电脑互信记录无效');
  for(const peer of value.filePeers)try{
   if(!object(peer)||typeof peer.id!=='string'||!ID.test(peer.id)||!Array.isArray(peer.owners)||peer.owners.some(owner=>typeof owner!=='string'||!ID.test(owner))||!object(peer.publicKey)||peer.publicKey.kty!=='EC'||peer.publicKey.crv!=='P-256'||peer.publicKey.d!==undefined)throw 0;
   const key=createPublicKey({key:peer.publicKey,format:'jwk'});if(key.asymmetricKeyType!=='ec'||key.asymmetricKeyDetails?.namedCurve!=='prime256v1')throw 0;
  }catch{fail('电脑互信记录无效');}
 }
 return value;
}

async function regular(filename,limit=MAX){const info=await lstat(filename);if(!info.isFile()||info.isSymbolicLink()||info.size>limit)fail('配置文件类型或大小无效');const bytes=await readFile(filename);if(bytes.length>limit)fail('配置文件大小无效');try{return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}catch{throw new SyntaxError('电脑配置编码无效，原文件已保留');}}
async function atomic(filename,text){
 const temporary=filename+'.'+randomBytes(12).toString('hex')+'.tmp';let file;
 try{file=await open(temporary,'wx',0o600);await file.writeFile(text);await file.sync();await file.close();file=null;await rename(temporary,filename);if(await regular(filename)!==text)fail('配置写入未确认');}
 finally{await file?.close();await rm(temporary,{force:true});}
}
export async function openAgentConfig({dataDir,writeState}={}){
 const filename=path.join(dataDir,'config.json'),directory=path.join(dataDir,'.configuration-checkpoints');let original=null,config,unconfirmed=false;
 try{original=await regular(filename);try{config=JSON.parse(original);}catch{throw new SyntaxError('电脑配置无法读取，原文件已保留');}validateAgentConfig(config);}
 catch(error){if(error.code!=='ENOENT')throw error;const artifacts=['tls-certificate.json','transport-policy.json','peer-security.json','scene-peer.json','scene-jobs.json','scene-retired.json','scene-history','licenses.json','launch-history.json','file-jobs.json','transfers','.configuration-checkpoints'];for(const name of artifacts){try{await lstat(path.join(dataDir,name));}catch(cause){if(cause.code==='ENOENT')continue;throw cause;}fail('已有电脑数据但主配置缺失，请从可信备份恢复');}config={id:randomBytes(12).toString('hex'),devices:[],apps:[]};}
 let queue=Promise.resolve();
 const serialize=task=>{const result=queue.catch(()=>{}).then(task);queue=result;return result;};
 async function checkpoints(){
  let files;try{const info=await lstat(directory);if(!info.isDirectory()||info.isSymbolicLink())fail('配置检查点目录无效');files=await readdir(directory);}catch(error){if(error.code==='ENOENT')return [];throw error;}
  const values=[];for(const name of files.filter(name=>/^[a-f0-9]{64}\.json$/.test(name)))try{const entry=JSON.parse(await regular(path.join(directory,name),MAX*2+32768));if(entry?.schema!==1||entry.kind!=='launchpad-agent-configuration'||typeof entry.configuration!=='string'||hash(entry.configuration)!==name.slice(0,64)||entry.sha256!==name.slice(0,64)||!Number.isSafeInteger(entry.createdAt)||entry.createdAt<1)throw 0;validateAgentConfig(JSON.parse(entry.configuration));values.push({...entry,name});}catch{}
  return values.sort((a,b)=>b.createdAt-a.createdAt);
 }
 return {config,
  checkpoint(version){return serialize(async()=>{
   if(original===null)return null;const sha256=hash(original),target=path.join(directory,sha256+'.json');
   await mkdir(directory,{recursive:true,mode:0o700});const info=await lstat(directory);if(!info.isDirectory()||info.isSymbolicLink())fail('配置检查点目录无效');
   try{let existing;const text=await regular(target,MAX*2+32768);try{existing=JSON.parse(text);}catch{fail('同名配置检查点无法读取');}if(!object(existing)||existing.schema!==1||existing.kind!=='launchpad-agent-configuration'||!Number.isSafeInteger(existing.createdAt)||existing.createdAt<1||existing.configuration!==original||existing.sha256!==sha256)fail('同名配置检查点内容冲突');return sha256;}catch(error){if(error.code!=='ENOENT')throw error;}
   const previous=await checkpoints(),createdAt=Math.max(Date.now(),...previous.map(value=>value.createdAt+1));
   if(!Number.isSafeInteger(createdAt))fail('配置检查点时间无效');
   const record={schema:1,kind:'launchpad-agent-configuration',createdAt,startupVersion:version,sha256,configuration:original},text=JSON.stringify(record),temporary=target+'.'+randomBytes(12).toString('hex')+'.tmp';let file,created=false;
   try{file=await open(temporary,'wx',0o600);created=true;await file.writeFile(text);await file.sync();await file.close();file=null;if(await regular(temporary,MAX*2+32768)!==text)fail('配置检查点写入未确认');await link(temporary,target);}
   finally{await file?.close();if(created)await rm(temporary,{force:true});}
   const all=await checkpoints();for(const item of all.slice(5))await rm(path.join(directory,item.name));return sha256;
  });},
  save(){let text;try{validateAgentConfig(config);text=JSON.stringify(config,null,2);if(Buffer.byteLength(text)>MAX)fail('配置超过 16 MB 技术上限');}catch(error){return Promise.reject(error);}return serialize(async()=>{if(unconfirmed)fail('配置写入尚未确认，请重启后核查存储');try{await (writeState||atomic)(filename,text);}catch(error){unconfirmed=true;throw error;}});},
  flush(){return queue;},
 };
}
