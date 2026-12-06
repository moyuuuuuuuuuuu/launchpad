import { DatabaseSync, backup } from 'node:sqlite';
import { open, stat, link, unlink, chmod, mkdir, rm } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
import { lockDataDirectory } from '../agent/data-directory-lock.mjs';

function validate(db) {
  const version=db.prepare('PRAGMA user_version').get().user_version;
  if (![1,2,3,4,5].includes(version) || db.prepare('PRAGMA integrity_check').all().some(row => row.integrity_check !== 'ok') || db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('授权备份版本或完整性校验失败');
  if (!db.prepare("SELECT value FROM meta WHERE key='clock'").get() || !db.prepare('SELECT name FROM sqlite_schema WHERE name=?').get('billing_events')) throw new Error('这不是完整的授权数据库');
  if(version>=2&&!db.prepare('SELECT name FROM sqlite_schema WHERE name=?').get('device_revocations'))throw new Error('授权迁移记录缺失');
  if(version>=3&&!db.prepare('SELECT name FROM sqlite_schema WHERE name=?').get('purchase_orders'))throw new Error('购买订单记录缺失');
  if(version>=5&&!db.prepare('SELECT name FROM sqlite_schema WHERE name=?').get('manual_subscriptions'))throw new Error('手动订阅记录缺失');
  if(version>=4&&!db.prepare('SELECT name FROM sqlite_schema WHERE name=?').get('payment_notifications'))throw new Error('支付通知记录缺失');
}
async function sourceFile(filename) {
  const info = await stat(filename);
  if (!info.isFile()) throw new Error('授权数据库文件不存在或类型无效');
}
/** Live, read-only triage. Does not need the issuer key, migrate the schema or expose payment payloads. */
export async function inspectPaymentNotifications(dataDir, options={}) {
  if(!options||typeof options!=='object'||Array.isArray(options)||Object.keys(options).some(key=>!['state','limit','afterId'].includes(key)))throw new Error('通知查询选项无效');
  const {state='review',limit=20,afterId=null}=options;
  if(!['pending','applied','review','all'].includes(state)||!Number.isSafeInteger(limit)||limit<1||limit>100||afterId!==null&&(typeof afterId!=='string'||!/^notice_[a-f0-9]{32}$/.test(afterId)))throw new Error('通知查询范围无效');
  const filename=path.join(path.resolve(dataDir),'licensing.sqlite');await sourceFile(filename);
  const db=new DatabaseSync(filename,{readOnly:true,allowExtension:false});
  try{
    db.exec('BEGIN');
    const version=db.prepare('PRAGMA user_version').get().user_version;
    if(![4,5].includes(version))throw new Error('请使用与支付通知数据库匹配的核查版本；不会自动迁移');
    const counts={pending:0,review:0,applied:0};for(const row of db.prepare('SELECT state,COUNT(*) n FROM payment_notifications GROUP BY state').all())counts[row.state]=row.n;
    const previous=afterId?db.prepare('SELECT received_at,id FROM payment_notifications WHERE id=?').get(afterId):null;
    if(afterId&&!previous)throw new Error('通知分页位置不存在');
    const clauses=[],args=[];if(state!=='all'){clauses.push('state=?');args.push(state);}
    if(previous){clauses.push('(received_at>? OR (received_at=? AND id>?))');args.push(previous.received_at,previous.received_at,previous.id);}
    const rows=db.prepare('SELECT id,state,type,received_at,updated_at,attempts,retry_at,reason FROM payment_notifications'+(clauses.length?' WHERE '+clauses.join(' AND '):'')+' ORDER BY received_at,id LIMIT ?').all(...args,limit);
    const items=rows.map(row=>({id:row.id,state:row.state,type:row.type,receivedAt:new Date(row.received_at).toISOString(),updatedAt:new Date(row.updated_at).toISOString(),attempts:row.attempts,retryAt:row.state==='pending'?new Date(row.retry_at).toISOString():null,reason:row.reason}));
    db.exec('COMMIT');return {schema:1,databaseSchema:version,counts,items,nextAfterId:rows.length===limit?rows.at(-1).id:null};
  }catch(error){try{db.exec('ROLLBACK');}catch{}throw error;}
  finally{db.close();}
}
/** Offline, exclusive backup: refuses a live service and never overwrites a prior backup. */
export async function backupLicensingDatabase(dataDir, destination) {
  const root = path.resolve(dataDir), target = path.resolve(destination);
  await sourceFile(path.join(root, 'licensing.sqlite'));
  const lock = await lockDataDirectory(root), temporary = target + '.' + randomBytes(12).toString('hex') + '.tmp'; let created = false, db;
  try {
    // A pre-upgrade backup must preserve the old schema, not migrate it before copying.
    db = new DatabaseSync(path.join(root,'licensing.sqlite'), {readOnly:true,allowExtension:false});
    validate(db);
    const file = await open(temporary, 'wx', 0o600); created = true; await file.close();
    await backup(db, temporary);
    const checked = new DatabaseSync(temporary, { readOnly: true }); try { validate(checked); } finally { checked.close(); }
    const flush = await open(temporary, 'r+'); try { await flush.sync(); } finally { await flush.close(); }
    await link(temporary, target); // Exclusive publication: EEXIST preserves the old backup.
    return { ok: true };
  } finally { try { if (created) await unlink(temporary).catch(() => {}); db?.close(); } finally { await lock.release(); } }
}
/** Restores only into a newly created directory; existing user data is never replaced. */
export async function restoreLicensingDatabase(backupFile, dataDir) {
  const source = path.resolve(backupFile), target = path.resolve(dataDir); await sourceFile(source);
  const db = new DatabaseSync(source, { readOnly: true }); let created = false, lock;
  try {
    validate(db); await mkdir(target, { mode: 0o700 }); created = true; lock = await lockDataDirectory(target);
    const filename = path.join(target, 'licensing.sqlite'), file = await open(filename, 'wx', 0o600); await file.close();
    await backup(db, filename); await chmod(filename, 0o600);
    const checked = new DatabaseSync(filename, { readOnly: true }); try { validate(checked); } finally { checked.close(); }
    const flush = await open(filename, 'r+'); try { await flush.sync(); } finally { await flush.close(); }
    return { ok: true };
  } catch (error) { if (created) await rm(target, { recursive: true, force: true }); throw error; }
  finally { db.close(); await lock?.release(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const [operation, source, ...rest] = process.argv.slice(2);
  try {
    if(operation==='notifications'){
      if(!source||rest.length%2)throw new Error('参数无效');const options={},seen=new Set();
      for(let index=0;index<rest.length;index+=2){const flag=rest[index],value=rest[index+1];if(!['--state','--limit','--after'].includes(flag)||seen.has(flag))throw new Error('参数无效');seen.add(flag);
        if(flag==='--state')options.state=value;else if(flag==='--after')options.afterId=value;else{if(!/^[1-9]\d{0,2}$/.test(value))throw new Error('数量无效');options.limit=Number(value);}}
      console.log(JSON.stringify(await inspectPaymentNotifications(source,options)));
    }else{
      const [target,...extra]=rest;if (!source || !target || extra.length || !['backup', 'restore'].includes(operation)) throw new Error('参数无效');
      if (operation === 'backup') await backupLicensingDatabase(source, target); else await restoreLicensingDatabase(source, target);
      console.log(operation === 'backup' ? '授权数据库备份已校验并完成；签发密钥须单独安全备份。' : '授权数据库已恢复到新目录；请先复核配置与密钥再启动服务。');
    }
  } catch { console.error('操作未完成：请检查参数、匹配版本、数据目录、目标是否已存在及完整性；备份 / 恢复需先停服务，只读通知核查可在服务运行时使用。原有数据不会被覆盖。'); process.exitCode = 1; }
}
