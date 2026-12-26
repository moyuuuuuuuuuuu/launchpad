import { testDatabase, testSql } from './mysql-fixture.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';

import { createLicensingService } from '../service.mjs';
import { backupLicensingDatabase, restoreLicensingDatabase, inspectPaymentNotifications } from '../operations.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { proofBytes } from '../auth-crypto.mjs';

const signing=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),nonce=()=>randomBytes(12).toString('hex'),iso=at=>new Date(at).toISOString();
async function temporary(work) {
  const root=await mkdtemp(path.join(os.tmpdir(),'launchpad-payment-notifications-')),mail=[],events=[];let directory=path.join(root,'data'),service,clock=Date.parse('2027-01-10T00:00:00.000Z');
  const start=async(extra={})=>{
    await service?.close();service=await createLicensingService({ database: testDatabase(directory),dataDir:directory,privateKey:signing.privateKey,keyId:'fixture',authPepper:'isolated-notification-pepper-not-production',issuer:'https://license.example.test',now:()=>clock,
      releases:[{version:'1.0.0',channel:'stable',releasedAt:'2027-01-01T00:00:00.000Z'}],deliverCode:async value=>mail.push(value),paymentWorker:false,onPaymentNotificationEvent:value=>events.push(value),...extra});return service;
  };
  const register=async()=>{const challenge=await service.requestCode({email:nonce()+'@example.test',purpose:'register'});return (await service.register({challengeId:challenge.challengeId,code:mail.at(-1).code,password:'isolated-notification-password-2027'}));};
  const prepare=async created=>(await service.preparePurchaseOrder({accountId:created.account.id,provider:'isolated-notifications',requestId:nonce(),plan:'annual',priceId:'fixture-annual',amountFen:6900,currency:'CNY',expiresAt:iso(clock+15*60000)}));
  const paid=(order,extra={})=>({type:'paid',provider:order.provider,eventId:nonce(),merchantOrderId:order.merchantOrderId,transactionId:nonce(),amountFen:order.amountFen,currency:order.currency,paidAt:iso(clock),...extra});
  const refund=(payment,extra={})=>({type:'refunded',provider:payment.provider,eventId:nonce(),merchantOrderId:payment.merchantOrderId,transactionId:payment.transactionId,amountFen:payment.amountFen,currency:payment.currency,refundId:nonce(),refundedAt:iso(clock),full:true,...extra});
  const accept=async input=>(await service.acceptVerifiedPaymentNotification(input)).notification;
  const get=async notice=>(await service.getPaymentNotification({id:notice.id}));
  const order=async value=>(await service.getPurchaseOrder({provider:value.provider,merchantOrderId:value.merchantOrderId}));
  const process=async (limit=20)=>(await service.processPaymentNotifications({limit})).items;
  const sql=async operation=>{const db=(await testSql(path.dirname(path.join(directory,'licensing.sqlite'))));try{return await operation(db);}finally{(await db.close());}};
  try{await start();await work({root,start,register,prepare,paid,refund,accept,get,order,process,sql,events,clock:()=>clock,advance:delta=>{clock+=delta;},get directory(){return directory;},get service(){return service;},restore:async source=>{await service.close();directory=path.join(root,'restored');await restoreLicensingDatabase(source,testDatabase(directory));return (await start({paymentWorker:true}));}});}
  finally{await service?.close();await rm(root,{recursive:true,force:true});}
}

test('accepting a verified receipt stores immutable facts before any grant and repeated delivery does not reset it',async()=>(await temporary(async x=>{
  const created=await x.register(),order=(await x.prepare(created)),payload=x.paid(order),notice=(await x.accept(payload));
  assert.equal(notice.state,'pending');assert.equal((await x.order(order)).status,'pending');assert.equal((await x.service.getAccount(created.session.token)).entitlement.access,'free');
  assert.equal((await x.accept(Object.fromEntries(Object.entries(payload).reverse()))).id,notice.id);
  (await assert.rejects(async ()=>(await x.accept({...payload,amountFen:1})),{status:409}));assert.equal((await x.get(notice)).payload.amountFen,6900);
  assert.equal((await x.get(notice)).recordReadable,true);assert.equal((await x.service.paymentNotificationSummary()).pending,1);assert.equal(x.service.metadata().paymentsEnabled,false);
})));

test('processing a receipt and a second event for the same transaction adds exactly one paid period',async()=>(await temporary(async x=>{
  const created=await x.register(),order=(await x.prepare(created)),payload=x.paid(order),notice=(await x.accept(payload));
  assert.equal((await x.process())[0].state,'applied');assert.equal((await x.get(notice)).attempts,1);assert.equal((await x.order(order)).status,'paid');
  (await x.accept({...payload,eventId:nonce()}));assert.equal((await x.process())[0].state,'applied');
  assert.equal((await x.service.getAccount(created.session.token)).entitlement.access,'subscription');
  (await x.sql(async db=>{assert.equal((await (await db.prepare('SELECT COUNT(*) n FROM periods')).get()).n,1);assert.equal((await (await db.prepare('SELECT COUNT(*) n FROM billing_events')).get()).n,2);}));
  assert.equal((await x.service.retryPaymentNotification({id:notice.id})).state,'applied');assert.equal((await x.get(notice)).attempts,1);
})));

test('failure while marking applied rolls back the order, paid period and billing event, keeping a retryable receipt',async()=>(await temporary(async x=>{
  const created=await x.register(),order=(await x.prepare(created)),notice=(await x.accept(x.paid(order)));
  (await x.sql(async db=>(await db.exec("ALTER TABLE payment_notifications ADD CONSTRAINT stop_applied CHECK(state<>'applied')"))));
  const failed=(await x.process())[0];assert.equal(failed.state,'pending');assert.equal(failed.reason,'storage-unavailable');assert.equal(failed.attempts,1);assert.equal(failed.retryAt,iso(x.clock()+60000));
  assert.equal((await x.order(order)).status,'pending');(await x.sql(async db=>{assert.equal((await (await db.prepare('SELECT COUNT(*) n FROM periods')).get()).n,0);assert.equal((await (await db.prepare('SELECT COUNT(*) n FROM billing_events')).get()).n,0);(await db.exec('ALTER TABLE payment_notifications DROP CHECK stop_applied'));}));
  assert.equal((await x.process()).length,0);x.advance(60000);assert.equal((await x.process())[0].state,'applied');assert.equal((await x.get(notice)).attempts,2);
})));

test('a failure updating retry metadata leaves the previously accepted receipt and original financial state intact',async()=>(await temporary(async x=>{
  const created=await x.register(),order=(await x.prepare(created)),notice=(await x.accept(x.paid(order)));
  (await x.sql(async db=>(await db.exec("ALTER TABLE payment_notifications ADD CONSTRAINT stop_all_receipt_updates CHECK(attempts=0 AND state='pending')"))));
  (await assert.rejects(async ()=>(await x.process()),/stop_all_receipt_updates/));assert.equal((await x.get(notice)).state,'pending');assert.equal((await x.get(notice)).attempts,0);assert.equal((await x.order(order)).status,'pending');
  (await x.sql(async db=>{assert.equal((await (await db.prepare('SELECT COUNT(*) n FROM periods')).get()).n,0);(await db.exec('ALTER TABLE payment_notifications DROP CHECK stop_all_receipt_updates'));}));
  assert.equal((await x.process())[0].state,'applied');
})));

test('a saved refund runs before its paid receipt, binds the transaction and prevents temporary Pro access',async()=>(await temporary(async x=>{
  const created=await x.register(),order=(await x.prepare(created)),payment=x.paid(order),paid=(await x.accept(payment)),refund=(await x.accept(x.refund(payment)));
  const first=(await x.process(1))[0];assert.equal(first.id,refund.id);assert.equal(first.state,'applied');assert.equal((await x.get(paid)).state,'pending');
  assert.equal((await x.service.getAccount(created.session.token)).entitlement.access,'free');assert.equal((await x.order(order)).transactionId,payment.transactionId);
  (await assert.rejects(async ()=>(await x.service.closeVerifiedPurchaseOrder({provider:order.provider,merchantOrderId:order.merchantOrderId,eventId:nonce(),closedAt:iso(x.clock())})),{status:409}));
  const {type,...other}=x.paid(order);(await assert.rejects(async ()=>(await x.service.settleVerifiedPurchaseOrder(other)),{status:409}));
  assert.equal((await x.process())[0].state,'applied');assert.equal((await x.order(order)).status,'refunded');assert.equal((await x.service.getAccount(created.session.token)).entitlement.access,'free');
})));

test('a refund deferred by storage failure also defers the matching payment until the refund can be applied',async()=>(await temporary(async x=>{
  const created=await x.register(),order=(await x.prepare(created)),payment=x.paid(order),paid=(await x.accept(payment)),refund=(await x.accept(x.refund(payment)));
  (await x.sql(async db=>(await db.exec("ALTER TABLE refunds ADD CONSTRAINT stop_refund CHECK(amount_fen<0)"))));
  (await x.process());assert.equal((await x.get(refund)).state,'pending');assert.equal((await x.get(paid)).state,'pending');assert.equal((await x.get(paid)).reason,'refund-waiting');
  assert.equal((await x.service.getAccount(created.session.token)).entitlement.access,'free');
  (await x.sql(async db=>(await db.exec('ALTER TABLE refunds DROP CHECK stop_refund'))));x.advance(60000);(await x.process());
  assert.equal((await x.get(refund)).state,'applied');assert.equal((await x.get(paid)).state,'applied');assert.equal((await x.order(order)).status,'refunded');
})));

test('partial refunds are retained for reconciliation and a waiting payment cannot bypass them',async()=>(await temporary(async x=>{
  const created=await x.register(),order=(await x.prepare(created)),payment=x.paid(order),paid=(await x.accept(payment)),refund=(await x.accept(x.refund(payment,{amountFen:1000,full:false})));
  (await x.process());assert.equal((await x.get(refund)).state,'review');assert.equal((await x.get(refund)).reason,'partial-refund');assert.equal((await x.get(paid)).state,'review');assert.equal((await x.get(paid)).reason,'refund-reconciliation');
  const {type,...receipt}=payment;(await assert.rejects(async ()=>(await x.service.settleVerifiedPurchaseOrder(receipt)),{status:409}));
  assert.equal((await x.service.getAccount(created.session.token)).entitlement.access,'free');assert.equal((await x.service.paymentNotificationSummary()).review,2);
})));

test('wrong amounts and currencies remain visible for reconciliation without issuing rights',async()=>(await temporary(async x=>{
  const created=await x.register(),order=(await x.prepare(created)),notices=[(await x.accept(x.paid(order,{amountFen:0}))),(await x.accept(x.paid(order,{amountFen:7000}))),(await x.accept(x.paid(order,{currency:'USD'})))];
  (await x.process());for(const notice of notices){assert.equal((await x.get(notice)).state,'review');assert.equal((await x.get(notice)).reason,'amount-mismatch');}
  assert.equal((await x.service.getAccount(created.session.token)).entitlement.access,'free');
  (await assert.rejects(async ()=>(await x.service.closeVerifiedPurchaseOrder({provider:order.provider,merchantOrderId:order.merchantOrderId,eventId:nonce(),closedAt:iso(x.clock())})),{status:409}));
})));

test('unknown orders are preserved and operator pagination can inspect every review item without changing facts',async()=>(await temporary(async x=>{
  const example={provider:'isolated-notifications',merchantOrderId:'a'.repeat(32),amountFen:6900,currency:'CNY'},notices=[];
  for(let i=0;i<5;i++)notices.push((await x.accept(x.paid(example))));(await x.process());
  for(const notice of notices){assert.equal((await x.get(notice)).reason,'order-not-found');assert.equal((await x.get(notice)).orderId,null);}
  const found=[];let afterId=null;
  do{const page=(await x.service.listPaymentNotifications({state:'review',limit:2,afterId}));found.push(...page.items.map(item=>item.id));afterId=page.nextAfterId;}while(afterId);
  assert.deepEqual([...new Set(found)].sort(),notices.map(item=>item.id).sort());
  const original=(await x.get(notices[0])).payload;(await x.service.retryPaymentNotification({id:notices[0].id}));(await x.process());
  assert.deepEqual((await x.get(notices[0])).payload,original);assert.equal((await x.get(notices[0])).attempts,2);assert.equal((await x.get(notices[0])).state,'review');
})));

test('default startup processing resumes an accepted receipt and close releases its directory',async()=>(await temporary(async x=>{
  const created=await x.register(),order=(await x.prepare(created)),notice=(await x.accept(x.paid(order)));await x.start({paymentWorker:true});
  assert.equal((await x.get(notice)).state,'applied');assert.equal((await x.order(order)).status,'paid');
  await x.service.close();await x.start();assert.equal((await x.get(notice)).attempts,1);assert.equal((await x.service.getAccount(created.session.token)).entitlement.access,'subscription');
})));

test('worker reports only a reconciliation count, without logging receipts, account or merchant identities',async()=>(await temporary(async x=>{
  const created=await x.register(),order=(await x.prepare(created));(await x.accept(x.paid(order,{amountFen:1})));await x.start({paymentWorker:true});
  assert.deepEqual(x.events,[{event:'payment-notifications-review',count:1}]);
  const text=JSON.stringify(x.events);for(const privateValue of [order.merchantOrderId,created.account.id,created.account.email])assert(!text.includes(privateValue));
})));

test('offline backup preserves accepted receipts and restoration processes them once',async()=>(await temporary(async x=>{
  const created=await x.register(),order=(await x.prepare(created)),notice=(await x.accept(x.paid(order)));await x.service.close();
  const backup=path.join(x.root,'notifications.json');
  await backupLicensingDatabase(testDatabase(x.directory),backup);
  await x.restore(backup);assert.equal((await x.get(notice)).state,'applied');assert.equal((await x.order(order)).status,'paid');
  await x.start({paymentWorker:true});assert.equal((await x.get(notice)).attempts,1);
})));

test('MySQL schema initialization retains pending orders and its notification inbox',async()=>temporary(async x=>{
  const created=await x.register(),order=await x.prepare(created),notice=await x.accept(x.paid(order));
  await x.start();assert.equal((await x.order(order)).id,order.id);assert.equal((await x.get(notice)).state,'pending');
}));

test('corrupt saved facts are preserved and quarantined instead of becoming a payment',async()=>(await temporary(async x=>{
  const created=await x.register(),order=(await x.prepare(created)),notice=(await x.accept(x.paid(order)));
  (await x.sql(async db=>(await (await db.prepare('UPDATE payment_notifications SET payload=? WHERE id=?')).run('{broken-original',notice.id))));
  (await x.process());const checked=(await x.get(notice));assert.equal(checked.state,'review');assert.equal(checked.reason,'invalid-record');assert.equal(checked.recordReadable,false);assert.equal(checked.payload,null);
  (await x.sql(async db=>assert.equal((await (await db.prepare('SELECT payload FROM payment_notifications WHERE id=?')).get(notice.id)).payload,'{broken-original')));
  assert.equal((await x.service.getAccount(created.session.token)).entitlement.access,'free');
})));

test('unsupported input fields and malformed receipts are rejected before acknowledgment',async()=>(await temporary(async x=>{
  const created=await x.register(),order=(await x.prepare(created)),payload=x.paid(order);
  for(const value of [null,[],{...payload,type:'pending'},{...payload,accountId:created.account.id},{...payload,paidAt:'bad'},{...payload,amountFen:1.5},{...payload,currency:'cny'},{...payload,eventId:'../path'}])(await assert.rejects(async ()=>(await x.accept(value))));
  assert.equal((await x.service.paymentNotificationSummary()).pending,0);
})));

test('a refund carrying another account’s order reference cannot revoke the paid account',async()=>(await temporary(async x=>{
  const first=await x.register(),second=await x.register(),a=(await x.prepare(first)),b=(await x.prepare(second)),payment=x.paid(a);
  (await x.accept(payment));(await x.process());const refund=(await x.accept(x.refund(payment,{merchantOrderId:b.merchantOrderId})));(await x.process());
  assert.equal((await x.get(refund)).state,'review');assert.equal((await x.get(refund)).reason,'transaction-conflict');
  assert.equal((await x.service.getAccount(first.session.token)).entitlement.access,'subscription');assert.equal((await x.service.getAccount(second.session.token)).entitlement.access,'free');
  assert.equal((await x.order(a)).status,'paid');assert.equal((await x.order(b)).status,'pending');
})));

test('an unresolved full refund cannot mint a fresh lease while signed seat release remains available',async()=>(await temporary(async x=>{
  const created=await x.register(),order=(await x.prepare(created)),payment=x.paid(order);(await x.accept(payment));(await x.process());
  const device=()=>{const keys=generateKeyPairSync('ec',{namedCurve:'prime256v1'});return async (action,token)=>{const challenge=(await x.service.challenge({publicKey:keys.publicKey.export({format:'jwk'}),action},token));return{challengeId:challenge.id,signature:sign('sha256',proofBytes(challenge),{key:keys.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url'),name:'隔离通知设备'};};};
  const first=device(),second=device(),active=(await x.service.activate((await first('activate',created.session.token)),created.session.token)),other=(await x.service.activate((await second('activate',created.session.token)),created.session.token));
  (await x.accept(x.refund(payment)));(await assert.rejects(async ()=>(await x.service.refresh((await first('refresh')))),{status:503}));
  const third=device();(await assert.rejects(async ()=>(await x.service.activate((await third('activate',created.session.token)),created.session.token)),{status:503}));assert.equal((await x.service.getAccount(created.session.token)).seatsUsed,2);
  assert.equal((await x.service.releaseDevice(other.deviceId,created.session.token)).status,'revoked');
  (await x.process());const refreshed=(await x.service.refresh((await first('refresh'))));assert.equal(refreshed.entitlement.access,'free');assert(refreshed.revision>active.revision);
})));

test('idle processing does not rewrite the financial clock or database every second',async()=>(await temporary(async x=>{
  await x.start({paymentWorker:true});const before=(await x.sql(async db=>(await (await db.prepare("SELECT value FROM meta WHERE key='clock'")).get()).value));
  x.advance(60000);await new Promise(resolve=>setTimeout(resolve,1100));
  assert.equal((await x.sql(async db=>(await (await db.prepare("SELECT value FROM meta WHERE key='clock'")).get()).value)),before);assert.deepEqual(x.events,[]);
})));

test('live read-only triage omits identities and leaves the ledger clock unchanged',async()=>temporary(async x=>{
 const created=await x.register(),order=await x.prepare(created),notice=await x.accept(x.paid(order,{amountFen:1}));await x.process();
 const before=await x.sql(async db=>(await db.prepare("SELECT value FROM meta WHERE key='clock'").get()).value);
 const report=await inspectPaymentNotifications(testDatabase(x.directory),{state:'review',limit:1});
 assert.equal(report.counts.review,1);assert.equal(report.items[0].id,notice.id);assert.equal(report.items[0].reason,'amount-mismatch');
 for(const secret of [order.merchantOrderId,created.account.id,created.account.email])assert(!JSON.stringify(report).includes(secret));
 assert.equal(await x.sql(async db=>(await db.prepare("SELECT value FROM meta WHERE key='clock'").get()).value),before);
 await assert.rejects(inspectPaymentNotifications(testDatabase(x.directory),{limit:101}));
}));

test('the live worker processes notifications accepted after startup without an explicit drain',async()=>(await temporary(async x=>{
  const created=await x.register(),order=(await x.prepare(created));await x.start({paymentWorker:true});const notice=(await x.accept(x.paid(order)));
  const deadline=Date.now()+5000;while((await x.get(notice)).state==='pending'&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,50));
  assert.equal((await x.get(notice)).state,'applied');assert.equal((await x.order(order)).status,'paid');
})));

test('a killed process retains its accepted receipt and a new process owner applies it once',async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'launchpad-notification-crash-')),key=path.join(root,'fixture.pem'),dataDir=path.join(root,'data');let child,service;
  try{
    await writeFile(key,signing.privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});
    child=spawn(process.execPath,[fileURLToPath(new URL('./fixtures/payment-notification-child.mjs',import.meta.url)),dataDir,key],{stdio:['ignore','pipe','pipe']});
    const exited=new Promise(resolve=>child.once('exit',(code,signal)=>resolve({code,signal})));
    const accepted=await new Promise((resolve,reject)=>{
      let text='';const timer=setTimeout(()=>reject(new Error('Crash fixture did not reach durable acceptance')),15000);
      child.once('error',error=>{clearTimeout(timer);reject(error);});child.once('exit',()=>{clearTimeout(timer);reject(new Error('Crash fixture exited before acceptance'));});
      child.stdout.on('data',chunk=>{text+=chunk.toString();if(text.length>4096){clearTimeout(timer);reject(new Error('Invalid crash fixture output'));}else if(text.includes('\n')){clearTimeout(timer);try{resolve(JSON.parse(text.slice(0,text.indexOf('\n'))));}catch{reject(new Error('Invalid crash fixture receipt'));}}});
    });
    child.kill('SIGKILL');assert.equal((await exited).signal,'SIGKILL');
    service=await createLicensingService({ database: testDatabase(dataDir),dataDir,privateKey:signing.privateKey,keyId:'fixture',authPepper:'isolated-notification-pepper-not-production',issuer:'https://license.example.test',now:()=>Date.parse('2027-01-10T00:00:00.000Z'),releases:[{version:'1.0.0',channel:'stable',releasedAt:'2027-01-01T00:00:00.000Z'}]});
    assert.equal((await service.getPaymentNotification({id:accepted.id})).state,'applied');assert.equal((await service.getPurchaseOrder({provider:accepted.provider,merchantOrderId:accepted.merchantOrderId})).status,'paid');
    assert.equal((await service.paymentNotificationSummary()).applied,1);assert.equal((await service.processPaymentNotifications({limit:10})).items.length,0);
  }finally{if(child?.exitCode===null&&child?.signalCode===null)child.kill('SIGKILL');await service?.close();await rm(root,{recursive:true,force:true});}
});
