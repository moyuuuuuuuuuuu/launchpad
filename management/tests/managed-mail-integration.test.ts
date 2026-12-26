import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {generateKeyPairSync,randomBytes} from 'node:crypto';
import {createDb,migrate,rows,exec} from '../apps/server/src/db.js';
import {initialize} from '../apps/server/src/foundation.js';
import {createApp} from '../apps/server/src/app.js';
import {hashPassword} from '../apps/server/src/password.js';
import {testConfig} from './helpers.js';
import {isolatedBusinessDatabase,cleanupBusinessDatabase} from './isolated-business-database.mjs';
import {createLicensingService} from '../../licensing-service/service.mjs';
import {createLicensingHttpServer} from '../../licensing-service/http.mjs';

test('后台邮件API改动即时作用于真实客户metadata和验证码/注册链路',async()=>{
 const config=testConfig(),db=createDb(config),directory=await mkdtemp(path.join(tmpdir(),'launchpad-managed-mail-http-')),database=isolatedBusinessDatabase(directory);
 const username='managed_mail_fixture',password='Fixture-Mail-Operator-Password-2026',tokenA='fixture_live_mail_token_A_12345678901234567890',tokenB='fixture_live_mail_token_B_12345678901234567890';
 let app:Awaited<ReturnType<typeof createApp>>|undefined,server:ReturnType<typeof createLicensingHttpServer>|undefined,service:Awaited<ReturnType<typeof createLicensingService>>|undefined,actorId:number|undefined;
 let original:{enabled:number;config_json:unknown;secrets_json:unknown}|undefined;
 try{
  await migrate(db);await initialize(db,config);
  [original]=await rows(db,"SELECT enabled,config_json,secrets_json FROM admin_integrations WHERE kind='mail'");
  const actor=await exec(db,'INSERT INTO admin_users (username,display_name,password_hash,is_super_admin) VALUES (?,?,?,1)',[username,'邮件链路隔离测试',await hashPassword(password)]);actorId=actor.insertId;
  app=await createApp(db,config,{logger:false,serveWeb:false,exceptionWorker:false,bridgeCall:async()=>{throw new Error('unused business bridge');}});await app.ready();
  const login=await app.inject({method:'POST',url:'/api/auth/login',headers:{'content-type':'application/json','x-admin-request':'1'},payload:JSON.stringify({username,password})});assert.equal(login.statusCode,200,login.body);
  const headers={'content-type':'application/json','x-admin-request':'1',cookie:String(login.headers['set-cookie']).split(';')[0]};
  const configure=async(enabled:boolean,name:string,token?:string)=>{
   const result=await app!.inject({method:'PUT',url:'/api/integrations/mail',headers,payload:JSON.stringify({enabled,config:{project_name:name},secrets:token?{project_token:token}:{}})});assert.equal(result.statusCode,200,result.body);
  };
  await configure(true,'启动台',tokenA);
  const sent:{authorization:string;subject:string;text:string}[]=[];
  service=await createLicensingService({database,dataDir:directory,privateKey:generateKeyPairSync('ec',{namedCurve:'prime256v1'}).privateKey,keyId:'fixture',authPepper:randomBytes(32).toString('hex'),issuer:'https://license.example.test',paymentWorker:false,
   managedMail:{key:config.CONFIG_ENCRYPTION_KEY,fetchImpl:async(_url:unknown,options:{headers:Record<string,string>;body:string})=>{const body=JSON.parse(options.body);sent.push({authorization:options.headers.Authorization,...body});return Response.json({id:'fixture-accepted-'+sent.length},{status:202});}}});
  server=createLicensingHttpServer({service,development:true});const address=await server.listen({host:'127.0.0.1',port:0}),base='http://127.0.0.1:'+address.port;
  const metadata=async()=>{const response=await fetch(base+'/v1/metadata');assert.equal(response.status,200);return response.json();};
  const code=async(email:string)=>fetch(base+'/v1/auth/code',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email,purpose:'register'})});
  assert.equal((await metadata()).emailConfigured,true);
  const first=await code('first@example.test');assert.equal(first.status,200);const challenge=await first.json();assert.equal(sent[0].authorization,'Bearer '+tokenA);assert.equal(sent[0].subject,'启动台 · 注册账户验证码');
  const verification=/验证码：(\d{6})/.exec(sent[0].text)?.[1];assert.ok(verification);
  const registered=await fetch(base+'/v1/auth/register',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({challengeId:challenge.challengeId,code:verification,password:'Fixture-Account-Password-2026'})});assert.equal(registered.status,200);
  await configure(true,'后台修改后的项目',tokenB);assert.equal((await code('second@example.test')).status,200);assert.equal(sent[1].authorization,'Bearer '+tokenB);assert.equal(sent[1].subject,'后台修改后的项目 · 注册账户验证码');
  await configure(false,'后台修改后的项目');assert.equal((await metadata()).emailConfigured,false);assert.equal((await code('disabled@example.test')).status,503);assert.equal(sent.length,2);
  await app.inject({method:'POST',url:'/api/auth/logout',headers,payload:'{}'});
 }finally{
  if(server)await server.close();else await service?.close();await cleanupBusinessDatabase(database);await app?.close();
  if(actorId){await exec(db,'DELETE FROM admin_sessions WHERE user_id=?',[actorId]);await exec(db,'DELETE FROM admin_operation_logs WHERE user_id=?',[actorId]);await exec(db,'DELETE FROM admin_users WHERE id=?',[actorId]);}
  await exec(db,'DELETE FROM admin_login_logs WHERE username=?',[username]);
  if(original)await exec(db,"UPDATE admin_integrations SET enabled=?,config_json=?,secrets_json=? WHERE kind='mail'",[original.enabled,typeof original.config_json==='string'?original.config_json:JSON.stringify(original.config_json),typeof original.secrets_json==='string'?original.secrets_json:JSON.stringify(original.secrets_json)]);
  await db.end();await rm(directory,{recursive:true,force:true});
 }
});
