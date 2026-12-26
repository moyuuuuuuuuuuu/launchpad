import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {generateKeyPairSync,randomBytes} from 'node:crypto';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {loadServiceConfig} from '../config.mjs';

test('后台邮件模式只依赖部署加密密钥，不读取旧邮件令牌文件',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'managed-mail-config-'));
 try{
  const keys=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  await writeFile(path.join(dir,'issuer.pem'),keys.privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});
  await writeFile(path.join(dir,'pepper'),randomBytes(32).toString('base64url'),{mode:0o600});await writeFile(path.join(dir,'releases.json'),'[]');
  const filename=path.join(dir,'service.json');await writeFile(filename,JSON.stringify({mode:'development',issuer:'https://license.example.test',dataDir:'data',keyId:'fixture',privateKeyFile:'issuer.pem',authPepperFile:'pepper',releasesFile:'releases.json',mail:{endpoint:'https://mail.moyuu.ink/v1/send',protocol:'project-mail',tokenFile:'old-token-not-read'}}));
  const env={LAUNCHPAD_MAIL_SOURCE:'management',CONFIG_ENCRYPTION_KEY:'56'.repeat(32)};
  const config=await loadServiceConfig(filename,{requireDatabase:false,env});assert.equal(config.service.managedMail.key,env.CONFIG_ENCRYPTION_KEY);assert.equal(config.service.deliverCode,undefined);
  await assert.rejects(loadServiceConfig(filename,{requireDatabase:false,env:{...env,CONFIG_ENCRYPTION_KEY:''}}),/密钥/);
  await assert.rejects(loadServiceConfig(filename,{requireDatabase:false,env:{...env,LAUNCHPAD_MAIL_SOURCE:'unknown'}}),/邮件/);
 }finally{await rm(dir,{recursive:true,force:true});}
});
