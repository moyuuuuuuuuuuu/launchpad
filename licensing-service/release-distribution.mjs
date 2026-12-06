import {lstat,readFile} from 'node:fs/promises';
import {createPublicKey} from 'node:crypto';
import path from 'node:path';
import Core from '../web/release-core.js';
import {verifyReleaseCatalog,assertVerifiedCatalog} from '../agent/release-catalog.mjs';

export async function readReleaseFile(filename,limit){const stat=await lstat(filename);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>limit)throw new Error('版本发布文件类型或大小无效');return readFile(filename,'utf8');}
export async function releaseDistributionSettings(value,base){
  const fields=['schema','catalogFile','publicKeysFile','allowedDownloadOrigins','minimumRevision'];
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==fields.length||fields.some(field=>!Object.hasOwn(value,field))||value.schema!==1||!Number.isSafeInteger(value.minimumRevision)||value.minimumRevision<1||!Array.isArray(value.allowedDownloadOrigins)||!value.allowedDownloadOrigins.length||value.allowedDownloadOrigins.length>20)throw new Error('版本分发配置无效');
  for(const name of ['catalogFile','publicKeysFile'])if(typeof value[name]!=='string'||!value[name]||value[name].length>4096)throw new Error('版本分发文件路径无效');
  const allowedOrigins=value.allowedDownloadOrigins.map(Core.publicOrigin),publicKeys=JSON.parse(await readReleaseFile(path.resolve(base,value.publicKeysFile),65536));
  if(!publicKeys||typeof publicKeys!=='object'||Array.isArray(publicKeys)||!Object.keys(publicKeys).length||Object.keys(publicKeys).length>10)throw new Error('未配置独立的版本发布公钥');
  for(const [keyId,pem] of Object.entries(publicKeys)){
    if(!/^[A-Za-z0-9_-]{1,64}$/.test(keyId)||typeof pem!=='string'||pem.length>8192||!pem.startsWith('-----BEGIN PUBLIC KEY-----')||pem.includes('PRIVATE KEY'))throw new Error('版本发布公钥格式无效');
    const key=createPublicKey(pem);if(key.asymmetricKeyType!=='ec'||key.asymmetricKeyDetails?.namedCurve!=='prime256v1')throw new Error('版本发布公钥需要 P-256');
  }
  return {catalogFile:path.resolve(base,value.catalogFile),publicKeys,allowedOrigins,minRevision:value.minimumRevision};
}
export async function loadReleaseDistribution(settings,{now=Date.now}={}){
  const token=(await readReleaseFile(settings.catalogFile,262145)).trim(),at=()=>new Date(now()).toISOString();
  const catalog=verifyReleaseCatalog({token,...settings,at:at()});
  return Object.freeze({
    catalog,
    read(){try{assertVerifiedCatalog(catalog,{at:at(),minRevision:settings.minRevision});}catch{throw Object.assign(new Error('版本目录已过期或不能验证，请稍后重试；已有许可不受影响'),{status:503});}return {configured:true,catalog:token};},
  });
}
