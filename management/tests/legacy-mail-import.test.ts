import {before,after,beforeEach,test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm,unlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createDb,migrate,rows,exec} from '../apps/server/src/db.js';
import {initialize} from '../apps/server/src/foundation.js';
import {importLegacyMail} from '../apps/server/src/legacy-mail-import.js';
import {unseal,saveIntegration,publicIntegration} from '../apps/server/src/integrations/configuration.js';
import {testConfig} from './helpers.js';

const config=testConfig(),db=createDb(config),token='fixture_legacy_mail_token_12345678901234567890';
const sourceKey='licensing-mail-v1';
let directory:string,filename:string;
let original: {enabled:number;config_json:unknown;secrets_json:unknown};
let originalMarker: Record<string,unknown>|undefined;
before(async()=>{
 await migrate(db);await initialize(db,config);
 [original]=await rows(db,"SELECT enabled,config_json,secrets_json FROM admin_integrations WHERE kind='mail'");
 [originalMarker]=await rows(db,'SELECT * FROM admin_configuration_imports WHERE source_key=?',[sourceKey]);
 directory=await mkdtemp(path.join(tmpdir(),'launchpad-legacy-mail-import-'));filename=path.join(directory,'service.json');
});
beforeEach(async()=>{
 await exec(db,'DELETE FROM admin_configuration_imports WHERE source_key=?',[sourceKey]);
 await exec(db,"UPDATE admin_integrations SET enabled=0,config_json=JSON_OBJECT(),secrets_json=JSON_OBJECT() WHERE kind='mail'");
 await writeFile(path.join(directory,'mail-token'),token+'\n',{mode:0o600});
 await writeFile(filename,JSON.stringify({mail:{endpoint:'https://mail.moyuu.ink/v1/send',protocol:'project-mail',tokenFile:'./mail-token'}}),{mode:0o600});
});
after(async()=>{
 try{
  if(original)await exec(db,"UPDATE admin_integrations SET enabled=?,config_json=?,secrets_json=? WHERE kind='mail'",[original.enabled,typeof original.config_json==='string'?original.config_json:JSON.stringify(original.config_json),typeof original.secrets_json==='string'?original.secrets_json:JSON.stringify(original.secrets_json)]);
  await exec(db,'DELETE FROM admin_configuration_imports WHERE source_key=?',[sourceKey]);
  if(originalMarker)await exec(db,'INSERT INTO admin_configuration_imports (source_key,result,source_fingerprint,completed_at) VALUES (?,?,?,?)',[originalMarker.source_key,originalMarker.result,originalMarker.source_fingerprint,originalMarker.completed_at]);
 }finally{await db.end();if(directory)await rm(directory,{recursive:true,force:true});}
});

test('旧邮件一次导入为加密启用配置，接口只返回凭据已配置',async()=>{
 const result=await importLegacyMail(db,config.CONFIG_ENCRYPTION_KEY,filename);assert.equal(result.result,'imported');assert.equal(result.duplicate,false);
 const [stored]=await rows<{enabled:number;config_json:Record<string,unknown>;secrets_json:{project_token:string}}>(db,"SELECT * FROM admin_integrations WHERE kind='mail'");
 assert.equal(stored.enabled,1);assert.equal(stored.config_json.project_name,'启动台');assert.ok(!JSON.stringify(stored).includes(token));assert.equal(unseal(stored.secrets_json.project_token,config.CONFIG_ENCRYPTION_KEY),token);
 const visible=await publicIntegration(db,'mail');assert.equal(visible.enabled,true);assert.equal(visible.secrets_configured.project_token,true);assert.ok(!JSON.stringify(visible).includes(token));
});

test('导入后不再读取旧文件，不覆盖后续后台修改或停用',async()=>{
 await importLegacyMail(db,config.CONFIG_ENCRYPTION_KEY,filename);
 await saveIntegration(db,config.CONFIG_ENCRYPTION_KEY,'mail',false,{project_name:'已由后台维护'},{});
 await unlink(filename);await unlink(path.join(directory,'mail-token'));
 const repeated=await importLegacyMail(db,config.CONFIG_ENCRYPTION_KEY,filename);assert.equal(repeated.duplicate,true);
 const visible=await publicIntegration(db,'mail');assert.equal(visible.enabled,false);assert.equal(visible.config.project_name,'已由后台维护');
});

test('已有后台维护值时跳过旧来源，即使来源不存在也不覆盖',async()=>{
 await saveIntegration(db,config.CONFIG_ENCRYPTION_KEY,'mail',false,{project_name:'已有项目'},{});
 await unlink(filename);
 const result=await importLegacyMail(db,config.CONFIG_ENCRYPTION_KEY,filename);assert.equal(result.result,'managed');
 const visible=await publicIntegration(db,'mail');assert.equal(visible.config.project_name,'已有项目');assert.equal(visible.enabled,false);
});

test('并发导入只落一次；不兼容来源失败时不留下标记或覆盖配置',async()=>{
 await writeFile(filename,JSON.stringify({mail:{endpoint:'https://other.example.test/send',protocol:'launchpad',tokenFile:'mail-token'}}),{mode:0o600});
 await assert.rejects(importLegacyMail(db,config.CONFIG_ENCRYPTION_KEY,filename),/邮件|兼容/);
 const [count]=await rows<{n:number}>(db,'SELECT COUNT(*) n FROM admin_configuration_imports WHERE source_key=?',[sourceKey]);assert.equal(count.n,0);
 assert.equal((await publicIntegration(db,'mail')).enabled,false);
 await writeFile(filename,JSON.stringify({mail:{endpoint:'https://mail.moyuu.ink/v1/send',protocol:'project-mail',tokenFile:'mail-token'}}),{mode:0o600});
 const results=await Promise.all([importLegacyMail(db,config.CONFIG_ENCRYPTION_KEY,filename),importLegacyMail(db,config.CONFIG_ENCRYPTION_KEY,filename)]);
 assert.equal(results.filter(value=>value.duplicate).length,1);assert.equal((await publicIntegration(db,'mail')).enabled,true);
});

test('旧来源未配置邮件时记为absent，重复执行不再依赖来源文件',async()=>{
 await writeFile(filename,'{}',{mode:0o600});
 assert.deepEqual(await importLegacyMail(db,config.CONFIG_ENCRYPTION_KEY,filename),{result:'absent',duplicate:false});
 assert.equal((await publicIntegration(db,'mail')).enabled,false);
 await unlink(filename);
 assert.deepEqual(await importLegacyMail(db,config.CONFIG_ENCRYPTION_KEY,filename),{result:'absent',duplicate:true});
});

test('加密密钥无效时回滚配置、导入标记和成功审计，修正后可重新导入',async()=>{
 const [before]=await rows<{n:number}>(db,"SELECT COUNT(*) n FROM admin_operation_logs WHERE action='导入旧业务邮件配置'");
 await assert.rejects(importLegacyMail(db,'invalid-encryption-key',filename));
 const [marker]=await rows<{n:number}>(db,'SELECT COUNT(*) n FROM admin_configuration_imports WHERE source_key=?',[sourceKey]);assert.equal(marker.n,0);
 const visible=await publicIntegration(db,'mail');assert.equal(visible.enabled,false);assert.equal(visible.secrets_configured.project_token,false);
 const [after]=await rows<{n:number}>(db,"SELECT COUNT(*) n FROM admin_operation_logs WHERE action='导入旧业务邮件配置'");assert.equal(after.n,before.n);
 assert.equal((await importLegacyMail(db,config.CONFIG_ENCRYPTION_KEY,filename)).result,'imported');
});

test('拒绝目录及越出配置目录的凭据路径，失败不标记完成',async()=>{
 for(const tokenFile of ['.','../outside-mail-token']){
  await writeFile(filename,JSON.stringify({mail:{endpoint:'https://mail.moyuu.ink/v1/send',protocol:'project-mail',tokenFile}}),{mode:0o600});
  await assert.rejects(importLegacyMail(db,config.CONFIG_ENCRYPTION_KEY,filename));
  const [count]=await rows<{n:number}>(db,'SELECT COUNT(*) n FROM admin_configuration_imports WHERE source_key=?',[sourceKey]);assert.equal(count.n,0);
  assert.equal((await publicIntegration(db,'mail')).enabled,false);
 }
});
