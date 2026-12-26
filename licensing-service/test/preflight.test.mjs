import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { generateKeyPairSync,createCipheriv,randomBytes } from 'node:crypto';
import { testDatabase } from './mysql-fixture.mjs';
import { inspectServiceDeployment } from '../preflight.mjs';
import { openLicensingDatabase } from '../database.mjs';
import { createLegacySqlite } from './fixtures/legacy-sqlite.mjs';

test('startup preflight checks MySQL without migrations or writes and blocks unimported SQLite', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'launchpad-mysql-preflight-')), database = testDatabase(dir);
  try {
    const filename = path.join(dir, 'service.json');
    await writeFile(path.join(dir, 'key.pem'), generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    await writeFile(path.join(dir, 'pepper'), 'x'.repeat(43), { mode: 0o600 }); await writeFile(path.join(dir, 'releases.json'), '[]');
    await writeFile(filename, JSON.stringify({ mode: 'development', issuer: 'https://license.example.test', dataDir: '.', keyId: 'fixture', privateKeyFile: 'key.pem', authPepperFile: 'pepper', releasesFile: 'releases.json', database }));
    const first = await inspectServiceDeployment(filename); assert.equal(first.ok, true); assert.equal(first.database.engine, 'mysql'); assert.equal(first.database.exists, false);
    const unchanged = await inspectServiceDeployment(filename); assert.equal(unchanged.database.exists, false);
    const store = await openLicensingDatabase(database, () => 1000); await store.transaction(() => {});
    try {
      const ready = await inspectServiceDeployment(filename); assert.equal(ready.ok, true); assert.equal(ready.database.schema, 1);
      assert.equal((await store.db.prepare("SELECT value FROM licensing_meta WHERE meta_key='clock'").get()).value, '1000');
      const legacy = createLegacySqlite(path.join(dir, 'licensing.sqlite')); legacy.close();
      const blocked = await inspectServiceDeployment(filename); assert.equal(blocked.ok, false); assert(blocked.issues.some(issue => issue.code === 'SQLITE_IMPORT_REQUIRED'));
    } finally { await store.close(); }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('managed mail preflight reads current encrypted admin settings without old token files or writes',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'launchpad-managed-mail-preflight-')),database=testDatabase(dir),key='67'.repeat(32);
 const store=await openLicensingDatabase(database,()=>1000);let original;
 try{
  await store.transaction(()=>{});
  await store.db.exec('CREATE TABLE IF NOT EXISTS admin_integrations (kind VARCHAR(20) PRIMARY KEY,enabled BOOLEAN NOT NULL DEFAULT FALSE,config_json JSON NOT NULL,secrets_json JSON NOT NULL,updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP)');
  original=await store.db.prepare("SELECT enabled,config_json,secrets_json FROM admin_integrations WHERE kind='mail'").get();
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',Buffer.from(key,'hex'),iv),content=Buffer.concat([cipher.update('fixture_preflight_project_token_1234567890'),cipher.final()]);
  const sealed=['v1',iv.toString('base64'),cipher.getAuthTag().toString('base64'),content.toString('base64')].join('.');
  await store.db.prepare("INSERT INTO admin_integrations (kind,enabled,config_json,secrets_json) VALUES ('mail',1,?,?) ON DUPLICATE KEY UPDATE enabled=VALUES(enabled),config_json=VALUES(config_json),secrets_json=VALUES(secrets_json)").run(JSON.stringify({project_name:'启动台'}),JSON.stringify({project_token:sealed}));
  await writeFile(path.join(dir,'key.pem'),generateKeyPairSync('ec',{namedCurve:'prime256v1'}).privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});await writeFile(path.join(dir,'pepper'),'x'.repeat(43),{mode:0o600});await writeFile(path.join(dir,'releases.json'),'[]');
  const filename=path.join(dir,'service.json');await writeFile(filename,JSON.stringify({mode:'development',issuer:'https://license.example.test',dataDir:'.',keyId:'fixture',privateKeyFile:'key.pem',authPepperFile:'pepper',releasesFile:'releases.json',database,mail:{endpoint:'https://mail.moyuu.ink/v1/send',protocol:'project-mail',tokenFile:'removed-legacy-token'}}));
  const options={env:{LAUNCHPAD_MAIL_SOURCE:'management',CONFIG_ENCRYPTION_KEY:key}};
  const enabled=await inspectServiceDeployment(filename,options);assert.equal(enabled.ok,true);assert.equal(enabled.mailConfigured,true);assert.ok(enabled.notes.includes('MAIL_SOURCE_MANAGEMENT'));assert.ok(!enabled.notes.includes('MAIL_NOT_CONFIGURED'));
  await store.db.prepare("UPDATE admin_integrations SET enabled=0 WHERE kind='mail'").run();
  const disabled=await inspectServiceDeployment(filename,options);assert.equal(disabled.ok,true);assert.equal(disabled.mailConfigured,false);assert.ok(disabled.notes.includes('MAIL_NOT_CONFIGURED'));
  await store.db.prepare("UPDATE admin_integrations SET enabled=1,secrets_json=? WHERE kind='mail'").run(JSON.stringify({project_token:'v1.invalid'}));
  const broken=await inspectServiceDeployment(filename,options);assert.equal(broken.ok,false);assert.ok(broken.issues.some(value=>value.code==='MAIL_CONFIG'));
  assert.equal((await store.db.prepare("SELECT value FROM licensing_meta WHERE meta_key='clock'").get()).value,'1000');
 }finally{
  if(original)await store.db.prepare("UPDATE admin_integrations SET enabled=?,config_json=?,secrets_json=? WHERE kind='mail'").run(original.enabled,typeof original.config_json==='string'?original.config_json:JSON.stringify(original.config_json),typeof original.secrets_json==='string'?original.secrets_json:JSON.stringify(original.secrets_json));
  else await store.db.prepare("DELETE FROM admin_integrations WHERE kind='mail'").run();
  await store.close();await rm(dir,{recursive:true,force:true});
 }
});
