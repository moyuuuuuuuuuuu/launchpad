import Core from '../web/release-core.js';
import LicenseCore from '../web/license-core.js';
import {createPrivateKey,createPublicKey,KeyObject,sign,verify} from 'node:crypto';
import {licenseAllowsVersion} from './license-credentials.mjs';

const verified=new WeakSet(),KEY=/^[A-Za-z0-9_-]{1,64}$/;
function key(value,privateKey=false){const result=value instanceof KeyObject?value:privateKey?createPrivateKey(value):createPublicKey(value);if(result.type!==(privateKey?'private':'public')||result.asymmetricKeyType!=='ec'||result.asymmetricKeyDetails?.namedCurve!=='prime256v1')throw new TypeError('版本目录需要独立的 P-256 签名密钥');return result;}
function decode(value){if(typeof value!=='string'||!value||!/^[A-Za-z0-9_-]+$/.test(value))throw new TypeError('版本目录编码无效');const bytes=Buffer.from(value,'base64url');if(bytes.toString('base64url')!==value)throw new TypeError('版本目录编码不规范');return bytes;}
/** Release-pipeline operation. No signing key is supplied by customer clients. */
export function signReleaseCatalog({catalog,privateKey,keyId,allowedOrigins}){
  if(!KEY.test(keyId||''))throw new TypeError('版本目录签名编号无效');
  const payload=Buffer.from(JSON.stringify(Core.normalize(catalog,allowedOrigins))).toString('base64url'),message='lpr1.'+keyId+'.'+payload;
  const token=message+'.'+sign('sha256',Buffer.from(message),{key:key(privateKey,true),dsaEncoding:'ieee-p1363'}).toString('base64url');
  if(token.length>262144)throw new TypeError('版本目录过大');return token;
}
export function verifyReleaseCatalog({token,publicKeys,allowedOrigins,at=new Date().toISOString(),minRevision=0}){
  if(typeof token!=='string'||token.length>262144)throw new TypeError('版本目录过大或无效');const parts=token.split('.');
  if(parts.length!==4||parts[0]!=='lpr1'||!KEY.test(parts[1])||!publicKeys||!Object.hasOwn(publicKeys,parts[1]))throw new Error('版本目录签名来源未知');
  const signature=decode(parts[3]);if(signature.length!==64||!verify('sha256',Buffer.from(parts.slice(0,3).join('.')),{key:key(publicKeys[parts[1]]),dsaEncoding:'ieee-p1363'},signature))throw new Error('版本目录签名无效');
  const catalog=Core.normalize(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(decode(parts[2]))),allowedOrigins);Core.freshness(catalog,at,minRevision);
  verified.add(catalog);return catalog;
}
export function assertVerifiedCatalog(catalog,{at=new Date().toISOString(),minRevision=0}={}){if(!verified.has(catalog))throw new TypeError('需要通过验签的版本目录');Core.freshness(catalog,at,minRevision);return catalog;}
export function recommendRelease(catalog,{license,...options},{at=new Date().toISOString(),minRevision=0}={}){
  assertVerifiedCatalog(catalog,{at,minRevision});
  if(license)licenseAllowsVersion(license,'0.0.0');
  const current=license?LicenseCore.evaluate(license.claims,license.keyId,at):null;
  return Core.select(catalog,{...options,allowsPro:version=>current?LicenseCore.allows(current,version):false});
}
