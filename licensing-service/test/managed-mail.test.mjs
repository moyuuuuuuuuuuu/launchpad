import test from 'node:test';
import assert from 'node:assert/strict';
import {createCipheriv,randomBytes} from 'node:crypto';
import {createManagedMailDelivery} from '../managed-mail.mjs';

const key='12'.repeat(32),tokenA='fixture_project_token_A_12345678901234567890',tokenB='fixture_project_token_B_12345678901234567890';
function seal(value){const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',Buffer.from(key,'hex'),iv);const bytes=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);return ['v1',iv.toString('base64'),cipher.getAuthTag().toString('base64'),bytes.toString('base64')].join('.');}
const row=(token=tokenA,name='启动台')=>({enabled:1,config_json:{project_name:name},secrets_json:{project_token:seal(token)}});
const message={messageId:'email_fixture_1',email:'member@example.test',purpose:'register',code:'123456',expiresAt:'2027-01-01T00:10:00.000Z'};

test('验证码发送读取当前加密配置，凭据和项目名修改无需重启',async()=>{
 let current=row();const calls=[];
 const deliver=createManagedMailDelivery({readSettings:async()=>current,key,fetchImpl:async(url,options)=>{calls.push({url:String(url),...options,body:JSON.parse(options.body)});return new Response(JSON.stringify({id:'fixture-mail-accepted'}),{status:202,headers:{'content-type':'application/json'}});}});
 assert.equal(await deliver.configured(),true);await deliver(message);
 assert.equal(calls[0].url,'https://mail.moyuu.ink/v1/send');assert.equal(calls[0].headers.Authorization,'Bearer '+tokenA);assert.equal(calls[0].body.subject,'启动台 · 注册账户验证码');
 current=row(tokenB,'新项目名称');await deliver({...message,messageId:'email_fixture_2'});
 assert.equal(calls[1].headers.Authorization,'Bearer '+tokenB);assert.equal(calls[1].body.subject,'新项目名称 · 注册账户验证码');assert.equal(calls[1].headers['Idempotency-Key'],'email_fixture_2');
});

test('禁用或清空凭据立刻停止发送，不回退到旧配置',async()=>{
 let current=row(),calls=0;const deliver=createManagedMailDelivery({readSettings:async()=>current,key,fetchImpl:async()=>{calls++;throw new Error('must not send');}});
 current={...current,enabled:0};assert.equal(await deliver.configured(),false);await assert.rejects(deliver(message),/邮件/);
 current={...current,enabled:1,secrets_json:{}};assert.equal(await deliver.configured(),false);await assert.rejects(deliver(message),/邮件/);assert.equal(calls,0);
});

test('损坏密文、错误密钥及不合法项目名均拒绝发送且不暴露凭据',async()=>{
 let current=row();const deliver=createManagedMailDelivery({readSettings:async()=>current,key:'34'.repeat(32),fetchImpl:async()=>{throw new Error('must not send');}});
 await assert.rejects(deliver(message),error=>{assert.ok(!error.message.includes(tokenA));return /邮件|凭据/.test(error.message);});
 const invalid=createManagedMailDelivery({readSettings:async()=>row(tokenA,'项目\n伪造标题'),key});await assert.rejects(invalid(message),/邮件|项目/);
 assert.throws(()=>createManagedMailDelivery({readSettings:async()=>row(),key:'bad-key'}),/密钥/);
});
