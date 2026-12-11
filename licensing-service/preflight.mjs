import { readFile, lstat } from 'node:fs/promises';
import { createPrivateKey } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
import { loadServiceConfig } from './config.mjs';
import { calculateSubscription } from '../agent/subscription-policy.mjs';
import { verifyLicensingBundle } from './bundle-integrity.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const within=(parent,value)=>{const relative=path.relative(parent,value);return relative===''||!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative);};
const placeholder=hostname=>hostname==='localhost'||hostname.endsWith('.localhost')||/\.(?:test|invalid|example)$/.test(hostname)||['example.com','example.net','example.org'].some(value=>hostname===value||hostname.endsWith('.'+value));

/** Local, read-only startup checks. This does not verify sales, DNS, TLS, mail delivery or production readiness. */
export async function inspectServiceDeployment(filename,{requireProduction=false,bundleRoot}={}) {
  const issues=[],notes=['PAYMENTS_NOT_CONNECTED'],result={schema:1,ok:false,nodeVersion:process.versions.node,expectedNodeVersion:null,mode:'unknown',database:null,mailConfigured:false,releaseCatalogConfigured:false,paymentsEnabled:false,commercialReady:false,issues,notes};
  const issue=(code,message)=>issues.push({code,message});
  let policy;
  try{policy=JSON.parse(await readFile(path.join(root,'deploy/licensing/runtime.json'),'utf8'));if(policy.schema!==1||typeof policy.nodeVersion!=='string'||policy.databaseSchema!==5)throw 0;result.expectedNodeVersion=policy.nodeVersion;}
  catch{issue('RUNTIME_POLICY','缺少匹配的运行时规则');return result;}
  if(Number(process.versions.node.split('.')[0])<24){issue('NODE_VERSION','授权服务需要 Node 24 或以上');return result;}
  if(bundleRoot){try{await verifyLicensingBundle(bundleRoot);}catch{issue('BUNDLE_INTEGRITY','部署包缺失、变更或含有额外文件');return result;}}
  let config,raw;
  try{
    config=await loadServiceConfig(filename);
    raw=JSON.parse(await readFile(path.resolve(filename),'utf8'));
    const key=createPrivateKey(config.service.privateKey);
    if(key.asymmetricKeyType!=='ec'||key.asymmetricKeyDetails?.namedCurve!=='prime256v1'||typeof config.service.keyId!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(config.service.keyId))throw 0;
    calculateSubscription({releases:config.service.releases,at:new Date().toISOString()});
  }catch{issue('SERVICE_CONFIG','配置、签发密钥、文件权限或正式版本目录未通过检查');return result;}
  const production=!config.http.development;result.mode=production?'production':'development';result.mailConfigured=typeof config.service.deliverCode==='function';result.releaseCatalogConfigured=!!config.http.releaseDistribution;
  if(requireProduction&&!production)issue('PRODUCTION_MODE','该启动检查要求 production 模式');
  if(production||requireProduction){
    if(process.versions.node!==policy.nodeVersion)issue('RUNTIME_PIN','请使用部署规则固定的 Node 版本并完成回归');
    if(placeholder(new URL(config.service.issuer).hostname))issue('ISSUER_PLACEHOLDER','生产身份仍是占位域名');
  }else if(process.versions.node!==policy.nodeVersion)notes.push('RUNTIME_DIFFERS_FROM_PIN');
  if(!result.mailConfigured)notes.push('MAIL_NOT_CONFIGURED');
  if(!result.releaseCatalogConfigured)notes.push('RELEASE_CATALOG_NOT_CONFIGURED');
  if(!config.service.pricing)notes.push('PRICING_NOT_CONFIGURED');
  if(bundleRoot){
    const base=path.dirname(path.resolve(filename));
    const external=[path.resolve(filename),config.service.dataDir,...['privateKeyFile','authPepperFile','releasesFile'].map(name=>path.resolve(base,raw[name]))];
    if(raw.mail?.tokenFile)external.push(path.resolve(base,raw.mail.tokenFile));
    if(raw.admin?.passwordHashFile)external.push(path.resolve(base,raw.admin.passwordHashFile));
    if(raw.releaseDistribution?.catalogFile)external.push(path.resolve(base,raw.releaseDistribution.catalogFile));
    if(external.some(value=>within(path.resolve(bundleRoot),value)))issue('MUTABLE_BUNDLE','配置、密钥、版本目录和数据应放在部署包外');
  }
  try{
    const directory=await lstat(config.service.dataDir);
    if(!directory.isDirectory()||directory.isSymbolicLink())throw 0;
    if(process.platform!=='win32'&&(directory.mode&0o077))issue('DATA_PERMISSIONS','已有数据目录应仅服务用户可访问');
  }catch(error){
    if(error?.code==='ENOENT'){result.database={exists:false,schema:null,willMigrate:false};result.ok=issues.length===0;return result;}
    issue('DATA_DIRECTORY','已有数据目录类型或访问权限无效');return result;
  }
  const database=path.join(config.service.dataDir,'licensing.sqlite');let db;
  try{
    const file=await lstat(database);if(!file.isFile()||file.isSymbolicLink())throw 0;
    if(process.platform!=='win32'&&(file.mode&0o077))issue('DATABASE_PERMISSIONS','数据库应仅服务用户可访问');
    db=new DatabaseSync(database,{readOnly:true,allowExtension:false});db.exec('BEGIN');
    const version=db.prepare('PRAGMA user_version').get().user_version;
    result.database={exists:true,schema:version,willMigrate:version<policy.databaseSchema};
    if(![1,2,3,4,5].includes(version))issue('DATABASE_SCHEMA','已有数据库版本不受支持，请保留原文件并使用匹配版本');
    else{
      const names=['meta','accounts','periods','billing_events',...(version>=2?['device_revocations']:[]),...(version>=3?['purchase_orders']:[]),...(version>=4?['payment_notifications']:[]),...(version>=5?['manual_subscriptions']:[])];
      if(names.some(name=>!db.prepare('SELECT name FROM sqlite_schema WHERE type=\'table\' AND name=?').get(name))||db.prepare('PRAGMA integrity_check').all().some(row=>row.integrity_check!=='ok')||db.prepare('PRAGMA foreign_key_check').all().length)issue('DATABASE_INTEGRITY','数据库完整性或关键记录未通过检查');
      const clock=db.prepare("SELECT value FROM meta WHERE key='clock'").get()?.value;
      if(typeof clock!=='string'||!/^\d+$/.test(clock)||!Number.isSafeInteger(Number(clock)))issue('DATABASE_CLOCK','数据库时间记录无效');
      else if(production&&Number(clock)>Date.now()+300000)issue('CLOCK_AHEAD','已有财务时间晚于系统时间，请先核对时钟');
      if(version<policy.databaseSchema)notes.push('BACKUP_BEFORE_SCHEMA_MIGRATION');
    }
    db.exec('COMMIT');
  }catch(error){
    if(error?.code==='ENOENT')result.database={exists:false,schema:null,willMigrate:false};
    else issue('DATABASE_READ','已有数据库无法只读核查，原记录未改动');
  }finally{if(db){try{db.exec('ROLLBACK');}catch{}db.close();}}
  result.ok=issues.length===0;return result;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(realpathSync(process.argv[1])).href){
  try{
    const args=process.argv.slice(2);if(args.some(value=>value!=='--production')||args.length>1)throw 0;
    const manifest=path.join(root,'bundle-manifest.json');let bundled=false;try{await lstat(manifest);bundled=true;}catch(error){if(error.code!=='ENOENT')throw error;}
    const result=await inspectServiceDeployment(process.env.LAUNCHPAD_LICENSE_CONFIG,{requireProduction:args.includes('--production'),...(bundled?{bundleRoot:root}:{})});console.log(JSON.stringify(result));if(!result.ok)process.exitCode=1;
  }catch{console.error('启动检查未完成：请核对运行时、配置和部署版本；未打印敏感内容。');process.exitCode=1;}
}
