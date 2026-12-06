import {lstat,readFile,open,rename,rm} from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
import path from 'node:path';

const VERSION=/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const STATE='transport-policy.json';
const corrupt=()=>new Error('安全连接设置无法读取，已停止启动；请保留 transport-policy.json 原文件并修复，不会改用 HTTP');

export function selectTransportPolicy({version,requested,remembered=false}){
  const match=typeof version==='string'&&version.length<=128&&VERSION.exec(version);
  if(!match||match[4]?.split('.').some(part=>/^\d+$/.test(part)&&part.length>1&&part.startsWith('0')))throw new Error('控制端构建版本无效，无法确定安全连接策略');
  if(requested!==undefined&&!['http','https'].includes(requested))throw new Error('连接协议仅支持 http 或 https');
  const formal=!match[4];
  if(requested==='http'&&(formal||remembered))throw new Error(formal?'正式版控制端要求 HTTPS，不能使用 HTTP；请更新启动设置':'这台电脑已启用 HTTPS，不能改回 HTTP；请保留原配对与安全设置');
  const scheme=formal||remembered||requested==='https'?'https':'http';
  return {scheme,httpsRequired:scheme==='https',policy:formal?'formal':remembered?'remembered':scheme==='https'?'explicit':'beta-legacy'};
}

/** Called under the agent data-directory lock, before identity / credentials are loaded. */
export async function loadTransportPolicy({dataDir,version,requested,writeState}){
  const filename=path.join(dataDir,STATE);let remembered=false,existing=false;
  try{
    const stat=await lstat(filename);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>4096)throw corrupt();
    const value=JSON.parse(await readFile(filename,'utf8'));
    if(!value||Object.keys(value).sort().join(',')!=='httpsRequired,schema'||value.schema!==1||value.httpsRequired!==true)throw corrupt();
    remembered=true;existing=true;
  }catch(error){if(error.code!=='ENOENT')throw corrupt();}
  // Earlier HTTPS builds had a certificate but no separate policy file. Its presence is
  // evidence of an attempted upgrade, even if the certificate is now damaged / a symlink.
  // Certificate validation remains the responsibility of tls-identity; never fall back.
  if(!remembered){try{await lstat(path.join(dataDir,'tls-certificate.json'));remembered=true;}catch(error){if(error.code!=='ENOENT')throw corrupt();}}
  const policy=selectTransportPolicy({version,requested,remembered});
  if(policy.httpsRequired&&!existing){
    const state={schema:1,httpsRequired:true},temporary=filename+'.'+randomBytes(12).toString('hex')+'.tmp';let file;
    try{
      if(writeState)await writeState(state);
      else{file=await open(temporary,'wx',0o600);await file.writeFile(JSON.stringify(state));await file.sync();await file.close();file=null;await rename(temporary,filename);}
    }catch{throw new Error('安全连接要求无法保存，已停止启动；请检查控制端存储，不会改用 HTTP');}
    finally{await file?.close();await rm(temporary,{force:true});}
  }
  return policy;
}
