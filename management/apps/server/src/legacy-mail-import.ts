import type {Pool} from 'mysql2/promise';
import {lstat,readFile} from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {rows,exec,transaction} from './db.js';
import {gatewayUrl,mailConfig,saveIntegration} from './integrations/configuration.js';

const sourceKey='licensing-mail-v1';
type Result='imported'|'managed'|'absent';
const object=(value:unknown):value is Record<string,unknown>=>Boolean(value)&&typeof value==='object'&&!Array.isArray(value);
function json(value:unknown):Record<string,unknown>{
 try{const result=typeof value==='string'?JSON.parse(value):value;if(!object(result))throw 0;return result;}catch{throw new Error('旧邮件配置或后台配置格式无效');}
}
async function privateFile(filename:string,limit:number){
 const info=await lstat(filename);
 if(!info.isFile()||info.isSymbolicLink()||info.size>limit||process.platform!=='win32'&&(info.mode&0o077))throw new Error('旧邮件配置和凭据必须为受保护的普通文件');
 return readFile(filename,'utf8');
}
async function legacy(filename:string){
 const source=json(await privateFile(filename,65536));if(source.mail===undefined)return null;
 const mail=source.mail;
 if(!object(mail)||Object.keys(mail).some(key=>!['endpoint','protocol','tokenFile'].includes(key))||mail.endpoint!==gatewayUrl||mail.protocol!=='project-mail'||typeof mail.tokenFile!=='string'||!mail.tokenFile)throw new Error('旧邮件协议或网关地址不兼容，原配置保留');
 const base=path.dirname(path.resolve(filename)),target=path.resolve(base,mail.tokenFile),relative=path.relative(base,target);
 if(relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative))throw new Error('旧邮件凭据必须位于来源配置目录内');
 const token=(await privateFile(target,4096)).trim();if(!/^[A-Za-z0-9_-]{32,128}$/.test(token))throw new Error('旧邮件凭据格式无效');
 return {token,fingerprint:createHash('sha256').update(JSON.stringify({endpoint:mail.endpoint,protocol:mail.protocol,token})).digest('hex')};
}

/** One-time, locked import into a pristine row. Completed/managed imports never read the legacy files again. */
export async function importLegacyMail(db:Pool,key:string,filename:string):Promise<{result:Result;duplicate:boolean}> {
 if(typeof filename!=='string'||!filename)throw new Error('请指定旧邮件配置文件');
 return transaction(db,async connection=>{
  const [settings]=await rows(connection,'SELECT id FROM admin_settings WHERE id=1 FOR UPDATE');if(!settings)throw new Error('请先完成后台初始化');
  const [prior]=await rows<{result:Result}>(connection,'SELECT result FROM admin_configuration_imports WHERE source_key=?',[sourceKey]);
  if(prior)return {result:prior.result,duplicate:true};
  const [current]=await rows<{enabled:number;config_json:unknown;secrets_json:unknown}>(connection,"SELECT enabled,config_json,secrets_json FROM admin_integrations WHERE kind='mail' FOR UPDATE");
  if(!current)throw new Error('后台邮件配置尚未初始化');
  let result:Result='managed',fingerprint:string|null=null;
  if(!current.enabled&&Object.keys(json(current.config_json)).length===0&&Object.keys(json(current.secrets_json)).length===0){
   const source=await legacy(filename);
   if(source){
    await saveIntegration(connection,key,'mail',true,mailConfig.parse({project_name:'启动台'}),{project_token:source.token});
    result='imported';fingerprint=source.fingerprint;
   }else result='absent';
  }
  await exec(connection,'INSERT INTO admin_configuration_imports (source_key,result,source_fingerprint) VALUES (?,?,?)',[sourceKey,result,fingerprint]);
  await exec(connection,'INSERT INTO admin_operation_logs (user_id,username,action,target,method,path,status_code,ip,request_id,duration_ms) VALUES (?,?,?,?,?,?,?,?,?,?)',[null,'system','导入旧业务邮件配置',`邮件网关：${result}`,'IMPORT','/migration/licensing-mail-v1',200,'127.0.0.1',randomUUID(),0]);
  return {result,duplicate:false};
 });
}
