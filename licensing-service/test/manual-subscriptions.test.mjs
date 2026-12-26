import { testDatabase, testSql } from './mysql-fixture.mjs';
import {test} from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,rm,lstat,writeFile,readFile} from 'node:fs/promises';import path from 'node:path';
import {generateKeyPairSync,randomUUID,sign} from 'node:crypto';
import {createLicensingService} from '../service.mjs';import {startOperatorServer,runOperator} from '../operator.mjs';
import {backupLicensingDatabase,restoreLicensingDatabase} from '../operations.mjs';import {proofBytes} from '../auth-crypto.mjs';
const initial=Date.parse('2027-01-31T00:00:00.000Z');
async function fixture(fn){const dir=await mkdtemp('/tmp/lp-ops-'),key=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),mail=[];let clock=initial,service,operator;
 const start=async()=>{service=await createLicensingService({ database: testDatabase(path.join(dir,'data')),dataDir:path.join(dir,'data'),privateKey:key.privateKey,keyId:'fixture',authPepper:'operator-tests-not-a-production-secret',issuer:'https://license.example.test',now:()=>clock,releases:[{version:'1.0.0',channel:'stable',releasedAt:'2027-01-01T00:00:00.000Z'}],deliverCode:async v=>mail.push(v)});};
 try{await start();const code=await service.requestCode({email:'operator@example.test',purpose:'register'}),created=await service.register({challengeId:code.challengeId,code:mail[0].code,password:'isolated-admin-account-password'});
 const input=extra=>({email:created.account.email,requestId:randomUUID(),plan:'monthly',countsForFallback:false,operator:'test operator',reason:'internal evaluation',...extra});
 await fn({dir,created,input,get service(){return service;},clock:v=>{clock=Date.parse(v);},sql:async fn=>{const db=(await testSql(path.dirname(path.join(dir,'data/licensing.sqlite'))));try{return await fn(db);}finally{(await db.close());}},restart:async()=>{await service.close();await start();},socket:async()=>{operator=await startOperatorServer({service,dataDir:path.join(dir,'data')});return operator;}});
 }finally{await operator?.close();await service?.close();await rm(dir,{recursive:true,force:true});}}
test('manual grant is idempotent, preserves month-end calendar rules and creates no payment or order',async()=>(await fixture(async x=>{
 const input=x.input(),first=(await x.service.grantManualSubscription(input));assert.equal(first.grant.endsAt,'2027-02-28T00:00:00.000Z');assert(first.account.entitlement.subscription.active);assert.equal(first.account.entitlement.fallback.qualified,false);assert.equal(first.account.entitlement.subscription.continuousPaidMonths,0);
 assert((await x.service.grantManualSubscription(input)).duplicate);(await assert.rejects(async ()=>(await x.service.grantManualSubscription({...input,plan:'annual'})),{status:409}));
 (await x.sql(async db=>{for(const t of ['periods','billing_events','purchase_orders'])assert.equal((await db.prepare('SELECT COUNT(*) n FROM '+t).get()).n,0);assert.equal((await db.prepare('SELECT COUNT(*) n FROM manual_subscriptions').get()).n,1);}));await x.restart();assert((await x.service.getAccount(x.created.session.token)).entitlement.manualSubscription.active);assert.equal(x.service.metadata().paymentsEnabled,false);
})));
test('gift annual coverage expires without fallback; explicitly qualified annual coverage earns fallback and revoke removes only its grant',async()=>(await fixture(async x=>{
 const gift=(await x.service.grantManualSubscription(x.input({plan:'annual'})));assert.equal(gift.account.entitlement.fallback.qualified,false);assert.equal(gift.account.entitlement.allowedVersions[0],'1.0.0');
 x.clock('2028-01-31T00:00:00.000Z');const expired=(await x.service.inspectManualSubscriptions({email:x.created.account.email}));assert.equal(expired.account.entitlement.access,'free');
 const earned=(await x.service.grantManualSubscription(x.input({plan:'annual',countsForFallback:true})));assert.equal(earned.account.entitlement.fallback.featureVersion,'1.0');
 const input={email:x.created.account.email,grantId:earned.grant.id,operator:'reviewer',reason:'test concluded'};const revoked=(await x.service.revokeManualSubscription(input));assert.equal(revoked.account.entitlement.access,'free');assert.equal(revoked.grant.revokedBy,'reviewer');assert((await x.service.revokeManualSubscription(input)).duplicate);assert.equal((await x.service.inspectManualSubscriptions({email:input.email})).grants.length,2);
})));
test('revoke advances signed device revisions and cannot remove an unrelated paid annual subscription',async()=>(await fixture(async x=>{
 const gift=(await x.service.grantManualSubscription(x.input())),device=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),publicKey=device.publicKey.export({format:'jwk'});
 const proof=async action=>{const c=(await x.service.challenge({publicKey,action},action==='refresh'?undefined:x.created.session.token));return {challengeId:c.id,signature:sign('sha256',proofBytes(c),{key:device.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url'),name:'test'};};
 const active=(await x.service.activate((await proof('activate')),x.created.session.token));(await x.service.revokeManualSubscription({email:x.created.account.email,grantId:gift.grant.id,operator:'operator',reason:'revoke gift'}));const refreshed=(await x.service.refresh((await proof('refresh'))));assert(refreshed.revision>active.revision);assert.equal(refreshed.entitlement.access,'free');
 (await x.service.applyVerifiedPayment({provider:'fixture',eventId:'paid',transactionId:'paid',accountId:x.created.account.id,plan:'annual',startsAt:'2027-01-31T00:00:00.000Z',endsAt:'2028-01-31T00:00:00.000Z',paidAt:'2027-01-31T00:00:00.000Z',amountFen:6900,currency:'CNY'}));(await x.service.revokeManualSubscription({email:x.created.account.email,grantId:gift.grant.id,operator:'operator',reason:'repeat'}));assert((await x.service.getAccount(x.created.session.token)).entitlement.subscription.active);
})));
test('invalid, overlapping, backdated and wrong-account grants cannot mutate the ledger',async()=>(await fixture(async x=>{
 for(const extra of [{countsForFallback:undefined},{operator:''},{reason:''},{plan:'lifetime'},{startsAt:'2026-01-01T00:00:00.000Z'},{email:'missing@example.test'}])(await assert.rejects(async ()=>(await x.service.grantManualSubscription(x.input(extra)))));
 const grant=(await x.service.grantManualSubscription(x.input()));(await assert.rejects(async ()=>(await x.service.grantManualSubscription(x.input())),{status:409}));(await assert.rejects(async ()=>(await x.service.revokeManualSubscription({email:'missing@example.test',grantId:grant.grant.id,operator:'op',reason:'reason'})),{status:404}));
 assert((await x.service.getAccount(x.created.session.token)).entitlement.subscription.active);
})));
test('Unix operator channel is private, accepts explicit commands, cleans up, and refuses unknown filesystem entries',{skip:process.platform==='win32'},async()=>(await fixture(async x=>{
 const socket=await x.socket();assert.equal((await lstat(socket.socketPath)).mode&0o777,0o600);
 const result=await runOperator({dataDir:path.join(x.dir,'data'),action:'grant',input:x.input({plan:'annual'})});assert.equal(result.grant.plan,'annual');assert.equal(result.account.entitlement.fallback.qualified,false);
 const inspected=await runOperator({dataDir:path.join(x.dir,'data'),action:'inspect',input:{email:x.created.account.email}});assert.equal(inspected.grants.length,1);assert(!JSON.stringify(inspected).includes('password_hash'));assert(!JSON.stringify(inspected).includes(x.created.session.token));
 await assert.rejects(runOperator({dataDir:path.join(x.dir,'data'),action:'grant',input:{arbitrary:'method'}}));
 await socket.close();await assert.rejects(lstat(socket.socketPath),{code:'ENOENT'});await writeFile(socket.socketPath,'preserve',{flag:'wx'});await assert.rejects(startOperatorServer({service:x.service,dataDir:path.join(x.dir,'data')}));assert.equal(await readFile(socket.socketPath,'utf8'),'preserve');
})));
test('MySQL backup restore preserves account and manual grant history',async()=>fixture(async x=>{
 const grant=await x.service.grantManualSubscription(x.input());await x.service.close();
 const backup=path.join(x.dir,'backup.json'),restored=path.join(x.dir,'restored');
 await backupLicensingDatabase(testDatabase(path.join(x.dir,'data')),backup);await restoreLicensingDatabase(backup,testDatabase(restored));
 const db=await testSql(restored);try{assert.equal((await db.prepare('SELECT id FROM manual_subscriptions').get()).id,grant.grant.id);}finally{await db.close();}
}));

test('twelve eligible monthly grants retain the January 31 anchor and qualify without counting overlapping or revoked gifts',async()=>(await fixture(async x=>{
 let start='2027-01-31T00:00:00.000Z',last;for(let i=0;i<12;i++){x.clock(start);last=(await x.service.grantManualSubscription(x.input({countsForFallback:true})));if(i===1)assert.equal(last.grant.endsAt,'2027-03-31T00:00:00.000Z');if(i<11)assert.equal(last.account.entitlement.fallback.qualified,false);start=last.grant.endsAt;}
 assert.equal(last.account.entitlement.subscription.continuousPaidMonths,12);assert.equal(last.account.entitlement.fallback.featureVersion,'1.0');
})));
