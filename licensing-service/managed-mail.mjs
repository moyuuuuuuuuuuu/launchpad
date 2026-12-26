import {createDecipheriv} from 'node:crypto';
import {createMailDelivery} from './mail-delivery.mjs';

export const MANAGEMENT_MAIL_GATEWAY_URL='https://mail.moyuu.ink/v1/send';
const object=value=>value&&typeof value==='object'&&!Array.isArray(value);
function json(value){try{const result=typeof value==='string'?JSON.parse(value):value;if(!object(result))throw 0;return result;}catch{throw new Error('后台邮件配置无效');}}
function unseal(value,key){
  try{
    if(typeof value!=='string'||value.length>2048)throw 0;
    const parts=value.split('.');if(parts.length!==4||parts[0]!=='v1')throw 0;
    const decode=text=>{const bytes=Buffer.from(text,'base64');if(bytes.toString('base64')!==text)throw 0;return bytes;};
    const iv=decode(parts[1]),tag=decode(parts[2]),content=decode(parts[3]);if(iv.length!==12||tag.length!==16||content.length>256)throw 0;
    const decipher=createDecipheriv('aes-256-gcm',Buffer.from(key,'hex'),iv);decipher.setAuthTag(tag);
    const token=Buffer.concat([decipher.update(content),decipher.final()]).toString('utf8');
    if(!/^[A-Za-z0-9_-]{32,128}$/.test(token))throw 0;
    return token;
  }catch{throw new Error('后台邮件凭据无法解密或格式无效');}
}

/** Reads the current owning admin row before every capability check and send; no legacy fallback or credential cache. */
export function createManagedMailDelivery({readSettings,key,fetchImpl=fetch}) {
  if(typeof readSettings!=='function'||typeof key!=='string'||!/^[a-f0-9]{64}$/i.test(key))throw new Error('后台邮件配置读取器或加密密钥无效');
  async function current(){
    const row=await readSettings();
    if(!row||row.enabled===false||row.enabled===0)return null;
    if(row.enabled!==true&&row.enabled!==1)throw new Error('后台邮件启停配置无效');
    const config=json(row.config_json),secrets=json(row.secrets_json);
    if(!secrets.project_token)return null;
    const projectName=config.project_name??'我的项目';
    if(typeof projectName!=='string'||!projectName.trim()||projectName.length>50||/[\x00-\x1f\x7f]/.test(projectName))throw new Error('后台邮件项目名称无效');
    return {token:unseal(secrets.project_token,key),projectName:projectName.trim()};
  }
  const deliver=async message=>{
    const settings=await current();if(!settings)throw new Error('后台邮件网关尚未启用或凭据未配置');
    return createMailDelivery({endpoint:MANAGEMENT_MAIL_GATEWAY_URL,protocol:'project-mail',...settings,fetchImpl})(message);
  };
  deliver.configured=async()=>Boolean(await current());
  return deliver;
}
