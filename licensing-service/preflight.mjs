import { readFile, lstat } from 'node:fs/promises';
import { createPrivateKey } from 'node:crypto';
import { openLicensingDatabase } from './database.mjs';
import { MYSQL_SCHEMA } from './mysql-schema.mjs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
import { loadServiceConfig } from './config.mjs';
import { calculateSubscription } from '../agent/subscription-policy.mjs';
import { verifyLicensingBundle } from './bundle-integrity.mjs';
import { createManagedMailDelivery } from './managed-mail.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const within=(parent,value)=>{const relative=path.relative(parent,value);return relative===''||!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative);};
const placeholder=hostname=>hostname==='localhost'||hostname.endsWith('.localhost')||/\.(?:test|invalid|example)$/.test(hostname)||['example.com','example.net','example.org'].some(value=>hostname===value||hostname.endsWith('.'+value));

/** Local, read-only startup checks. This does not verify sales, DNS, TLS, mail delivery or production readiness. */
export async function inspectServiceDeployment(filename,{requireProduction=false,bundleRoot,env=process.env}={}) {
  const issues=[],notes=['PAYMENTS_NOT_CONNECTED'],result={schema:1,ok:false,nodeVersion:process.versions.node,expectedNodeVersion:null,mode:'unknown',database:null,mailConfigured:false,releaseCatalogConfigured:false,paymentsEnabled:false,commercialReady:false,issues,notes};
  const issue=(code,message)=>issues.push({code,message});
  let policy;
  try{policy=JSON.parse(await readFile(path.join(root,'deploy/licensing/runtime.json'),'utf8'));if(policy.schema!==1||typeof policy.nodeVersion!=='string'||policy.databaseSchema!==1)throw 0;result.expectedNodeVersion=policy.nodeVersion;}
  catch{issue('RUNTIME_POLICY','缺少匹配的运行时规则');return result;}
  if(Number(process.versions.node.split('.')[0])<24){issue('NODE_VERSION','授权服务需要 Node 24 或以上');return result;}
  if(bundleRoot){try{await verifyLicensingBundle(bundleRoot);}catch{issue('BUNDLE_INTEGRITY','部署包缺失、变更或含有额外文件');return result;}}
  let config,raw;
  try{
    config=await loadServiceConfig(filename,{env});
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
  try {
    const directory = await lstat(config.service.dataDir);
    if (!directory.isDirectory() || directory.isSymbolicLink()) throw new Error('directory');
    if (process.platform !== 'win32' && (directory.mode & 0o077)) issue('DATA_PERMISSIONS', '已有运行数据目录应仅服务用户可访问');
  } catch (error) { if (error.code !== 'ENOENT') { issue('DATA_DIRECTORY', '运行数据目录类型或权限无效'); return result; } }
  let store;
  try {
    store = await openLicensingDatabase(config.service.database, Date.now, { migrate: false });
    if(config.service.managedMail){
      notes.push('MAIL_SOURCE_MANAGEMENT');
      const adminTable=await store.db.prepare("SELECT TABLE_NAME n FROM information_schema.tables WHERE TABLE_SCHEMA=? AND TABLE_NAME='admin_integrations'").get(config.service.database.database);
      if(adminTable){
        try{result.mailConfigured=await createManagedMailDelivery({key:config.service.managedMail.key,readSettings:()=>store.db.prepare("SELECT enabled,config_json,secrets_json FROM admin_integrations WHERE kind='mail'").get()}).configured();}
        catch{issue('MAIL_CONFIG','后台邮件配置或加密凭据未通过检查');}
      }else notes.push('MANAGEMENT_MAIL_NOT_INITIALIZED');
    }
    const table = await store.db.prepare('SELECT TABLE_NAME n FROM information_schema.tables WHERE TABLE_SCHEMA=? AND TABLE_NAME=?').get(config.service.database.database, (config.service.database.tablePrefix ?? 'licensing_') + 'schema_migrations');
    result.database = { engine: 'mysql', exists: !!table, schema: null, willMigrate: !table };
    if (table) {
      const versions = await store.db.prepare('SELECT version,checksum FROM licensing_schema_migrations ORDER BY version').all();
      const checksum = createHash('sha256').update(MYSQL_SCHEMA.join('\n')).digest('hex');
      if (versions.length && (versions.length !== 1 || versions[0].version !== 1 || versions[0].checksum !== checksum)) issue('DATABASE_SCHEMA', 'MySQL 业务迁移版本或校验值不匹配');
      else if (!versions.length) result.database.willMigrate = true;
      else {
        result.database.schema = 1;
        const clock = (await store.db.prepare("SELECT value FROM licensing_meta WHERE meta_key='clock'").get())?.value;
        if (typeof clock !== 'string' || !/^\d+$/.test(clock) || !Number.isSafeInteger(Number(clock))) issue('DATABASE_CLOCK', 'MySQL 业务时间记录无效');
        else if (production && Number(clock) > Date.now() + 300000) issue('CLOCK_AHEAD', '已有财务时间晚于系统时间，请先核对时钟');
      }
    }
    const legacy = await lstat(path.join(config.service.dataDir, 'licensing.sqlite')).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (legacy && (!table || result.database.schema !== 1 || !(await store.db.prepare("SELECT value FROM licensing_meta WHERE meta_key='sqlite-import-v1'").get()))) issue('SQLITE_IMPORT_REQUIRED', '发现旧 SQLite 数据，必须先停服务并导入 MySQL，禁止启动空业务库');
  } catch { issue('DATABASE_READ', 'MySQL 无法只读核查，请核对数据库连接和匹配版本'); }
  finally { await store?.close(); }
  if(!result.mailConfigured)notes.push('MAIL_NOT_CONFIGURED');
  result.ok=issues.length===0;return result;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(realpathSync(process.argv[1])).href){
  try{
    const args=process.argv.slice(2);if(args.some(value=>value!=='--production')||args.length>1)throw 0;
    const manifest=path.join(root,'bundle-manifest.json');let bundled=false;try{await lstat(manifest);bundled=true;}catch(error){if(error.code!=='ENOENT')throw error;}
    const result=await inspectServiceDeployment(process.env.LAUNCHPAD_LICENSE_CONFIG,{requireProduction:args.includes('--production'),...(bundled?{bundleRoot:root}:{})});console.log(JSON.stringify(result));if(!result.ok)process.exitCode=1;
  }catch{console.error('启动检查未完成：请核对运行时、配置和部署版本；未打印敏感内容。');process.exitCode=1;}
}
