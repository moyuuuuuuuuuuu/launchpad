import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createLicensingService } from '../service.mjs';
import { backupLicensingDatabase, restoreLicensingDatabase, inspectPaymentNotifications } from '../operations.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { proofBytes } from '../auth-crypto.mjs';

const signing=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),nonce=()=>randomBytes(12).toString('hex'),iso=at=>new Date(at).toISOString();
async function temporary(work) {
  const root=await mkdtemp(path.join(os.tmpdir(),'launchpad-payment-notifications-')),mail=[],events=[];let directory=path.join(root,'data'),service,clock=Date.parse('2027-01-10T00:00:00.000Z');
  const start=async(extra={})=>{
    await service?.close();service=await createLicensingService({dataDir:directory,privateKey:signing.privateKey,keyId:'fixture',authPepper:'isolated-notification-pepper-not-production',issuer:'https://license.example.test',now:()=>clock,
      releases:[{version:'1.0.0',channel:'stable',releasedAt:'2027-01-01T00:00:00.000Z'}],deliverCode:async value=>mail.push(value),paymentWorker:false,onPaymentNotificationEvent:value=>events.push(value),...extra});return service;
  };
  const register=async()=>{const challenge=await service.requestCode({email:nonce()+'@example.test',purpose:'register'});return service.register({challengeId:challenge.challengeId,code:mail.at(-1).code,password:'isolated-notification-password-2027'});};
  const prepare=created=>service.preparePurchaseOrder({accountId:created.account.id,provider:'isolated-notifications',requestId:nonce(),plan:'annual',priceId:'fixture-annual',amountFen:6900,currency:'CNY',expiresAt:iso(clock+15*60000)});
  const paid=(order,extra={})=>({type:'paid',provider:order.provider,eventId:nonce(),merchantOrderId:order.merchantOrderId,transactionId:nonce(),amountFen:order.amountFen,currency:order.currency,paidAt:iso(clock),...extra});
  const refund=(payment,extra={})=>({type:'refunded',provider:payment.provider,eventId:nonce(),merchantOrderId:payment.merchantOrderId,transactionId:payment.transactionId,amountFen:payment.amountFen,currency:payment.currency,refundId:nonce(),refundedAt:iso(clock),full:true,...extra});
  const accept=input=>service.acceptVerifiedPaymentNotification(input).notification;
  const get=notice=>service.getPaymentNotification({id:notice.id});
  const order=value=>service.getPurchaseOrder({provider:value.provider,merchantOrderId:value.merchantOrderId});
  const process=(limit=20)=>service.processPaymentNotifications({limit}).items;
  const sql=operation=>{const db=new DatabaseSync(path.join(directory,'licensing.sqlite'));try{return operation(db);}finally{db.close();}};
  try{await start();await work({root,start,register,prepare,paid,refund,accept,get,order,process,sql,events,clock:()=>clock,advance:delta=>{clock+=delta;},get directory(){return directory;},get service(){return service;},restore:async source=>{await service.close();directory=path.join(root,'restored');await restoreLicensingDatabase(source,directory);return start({paymentWorker:true});}});}
  finally{await service?.close();await rm(root,{recursive:true,force:true});}
}

test('accepting a verified receipt stores immutable facts before any grant and repeated delivery does not reset it',async()=>temporary(async x=>{
  const created=await x.register(),order=x.prepare(created),payload=x.paid(order),notice=x.accept(payload);
  assert.equal(notice.state,'pending');assert.equal(x.order(order).status,'pending');assert.equal(x.service.getAccount(created.session.token).entitlement.access,'free');
  assert.equal(x.accept(Object.fromEntries(Object.entries(payload).reverse())).id,notice.id);
  assert.throws(()=>x.accept({...payload,amountFen:1}),{status:409});assert.equal(x.get(notice).payload.amountFen,6900);
  assert.equal(x.get(notice).recordReadable,true);assert.equal(x.service.paymentNotificationSummary().pending,1);assert.equal(x.service.metadata().paymentsEnabled,false);
}));

test('processing a receipt and a second event for the same transaction adds exactly one paid period',async()=>temporary(async x=>{
  const created=await x.register(),order=x.prepare(created),payload=x.paid(order),notice=x.accept(payload);
  assert.equal(x.process()[0].state,'applied');assert.equal(x.get(notice).attempts,1);assert.equal(x.order(order).status,'paid');
  x.accept({...payload,eventId:nonce()});assert.equal(x.process()[0].state,'applied');
  assert.equal(x.service.getAccount(created.session.token).entitlement.access,'subscription');
  x.sql(db=>{assert.equal(db.prepare('SELECT COUNT(*) n FROM periods').get().n,1);assert.equal(db.prepare('SELECT COUNT(*) n FROM billing_events').get().n,2);});
  assert.equal(x.service.retryPaymentNotification({id:notice.id}).state,'applied');assert.equal(x.get(notice).attempts,1);
}));

test('failure while marking applied rolls back the order, paid period and billing event, keeping a retryable receipt',async()=>temporary(async x=>{
  const created=await x.register(),order=x.prepare(created),notice=x.accept(x.paid(order));
  x.sql(db=>db.exec("CREATE TRIGGER stop_applied BEFORE UPDATE ON payment_notifications WHEN NEW.state='applied' BEGIN SELECT RAISE(ABORT,'isolated receipt failure'); END;"));
  const failed=x.process()[0];assert.equal(failed.state,'pending');assert.equal(failed.reason,'storage-unavailable');assert.equal(failed.attempts,1);assert.equal(failed.retryAt,iso(x.clock()+60000));
  assert.equal(x.order(order).status,'pending');x.sql(db=>{assert.equal(db.prepare('SELECT COUNT(*) n FROM periods').get().n,0);assert.equal(db.prepare('SELECT COUNT(*) n FROM billing_events').get().n,0);db.exec('DROP TRIGGER stop_applied');});
  assert.equal(x.process().length,0);x.advance(60000);assert.equal(x.process()[0].state,'applied');assert.equal(x.get(notice).attempts,2);
}));

test('a failure updating retry metadata leaves the previously accepted receipt and original financial state intact',async()=>temporary(async x=>{
  const created=await x.register(),order=x.prepare(created),notice=x.accept(x.paid(order));
  x.sql(db=>db.exec("CREATE TRIGGER stop_all_receipt_updates BEFORE UPDATE ON payment_notifications BEGIN SELECT RAISE(ABORT,'isolated storage unavailable'); END;"));
  assert.throws(()=>x.process(),/isolated storage unavailable/);assert.equal(x.get(notice).state,'pending');assert.equal(x.get(notice).attempts,0);assert.equal(x.order(order).status,'pending');
  x.sql(db=>{assert.equal(db.prepare('SELECT COUNT(*) n FROM periods').get().n,0);db.exec('DROP TRIGGER stop_all_receipt_updates');});
  assert.equal(x.process()[0].state,'applied');
}));

test('a saved refund runs before its paid receipt, binds the transaction and prevents temporary Pro access',async()=>temporary(async x=>{
  const created=await x.register(),order=x.prepare(created),payment=x.paid(order),paid=x.accept(payment),refund=x.accept(x.refund(payment));
  const first=x.process(1)[0];assert.equal(first.id,refund.id);assert.equal(first.state,'applied');assert.equal(x.get(paid).state,'pending');
  assert.equal(x.service.getAccount(created.session.token).entitlement.access,'free');assert.equal(x.order(order).transactionId,payment.transactionId);
  assert.throws(()=>x.service.closeVerifiedPurchaseOrder({provider:order.provider,merchantOrderId:order.merchantOrderId,eventId:nonce(),closedAt:iso(x.clock())}),{status:409});
  const {type,...other}=x.paid(order);assert.throws(()=>x.service.settleVerifiedPurchaseOrder(other),{status:409});
  assert.equal(x.process()[0].state,'applied');assert.equal(x.order(order).status,'refunded');assert.equal(x.service.getAccount(created.session.token).entitlement.access,'free');
}));

test('a refund deferred by storage failure also defers the matching payment until the refund can be applied',async()=>temporary(async x=>{
  const created=await x.register(),order=x.prepare(created),payment=x.paid(order),paid=x.accept(payment),refund=x.accept(x.refund(payment));
  x.sql(db=>db.exec("CREATE TRIGGER stop_refund BEFORE INSERT ON refunds BEGIN SELECT RAISE(ABORT,'isolated refund write failure'); END;"));
  x.process();assert.equal(x.get(refund).state,'pending');assert.equal(x.get(paid).state,'pending');assert.equal(x.get(paid).reason,'refund-waiting');
  assert.equal(x.service.getAccount(created.session.token).entitlement.access,'free');
  x.sql(db=>db.exec('DROP TRIGGER stop_refund'));x.advance(60000);x.process();
  assert.equal(x.get(refund).state,'applied');assert.equal(x.get(paid).state,'applied');assert.equal(x.order(order).status,'refunded');
}));

test('partial refunds are retained for reconciliation and a waiting payment cannot bypass them',async()=>temporary(async x=>{
  const created=await x.register(),order=x.prepare(created),payment=x.paid(order),paid=x.accept(payment),refund=x.accept(x.refund(payment,{amountFen:1000,full:false}));
  x.process();assert.equal(x.get(refund).state,'review');assert.equal(x.get(refund).reason,'partial-refund');assert.equal(x.get(paid).state,'review');assert.equal(x.get(paid).reason,'refund-reconciliation');
  const {type,...receipt}=payment;assert.throws(()=>x.service.settleVerifiedPurchaseOrder(receipt),{status:409});
  assert.equal(x.service.getAccount(created.session.token).entitlement.access,'free');assert.equal(x.service.paymentNotificationSummary().review,2);
}));

test('wrong amounts and currencies remain visible for reconciliation without issuing rights',async()=>temporary(async x=>{
  const created=await x.register(),order=x.prepare(created),notices=[x.accept(x.paid(order,{amountFen:0})),x.accept(x.paid(order,{amountFen:7000})),x.accept(x.paid(order,{currency:'USD'}))];
  x.process();for(const notice of notices){assert.equal(x.get(notice).state,'review');assert.equal(x.get(notice).reason,'amount-mismatch');}
  assert.equal(x.service.getAccount(created.session.token).entitlement.access,'free');
  assert.throws(()=>x.service.closeVerifiedPurchaseOrder({provider:order.provider,merchantOrderId:order.merchantOrderId,eventId:nonce(),closedAt:iso(x.clock())}),{status:409});
}));

test('unknown orders are preserved and operator pagination can inspect every review item without changing facts',async()=>temporary(async x=>{
  const example={provider:'isolated-notifications',merchantOrderId:'a'.repeat(32),amountFen:6900,currency:'CNY'},notices=[];
  for(let i=0;i<5;i++)notices.push(x.accept(x.paid(example)));x.process();
  for(const notice of notices){assert.equal(x.get(notice).reason,'order-not-found');assert.equal(x.get(notice).orderId,null);}
  const found=[];let afterId=null;
  do{const page=x.service.listPaymentNotifications({state:'review',limit:2,afterId});found.push(...page.items.map(item=>item.id));afterId=page.nextAfterId;}while(afterId);
  assert.deepEqual([...new Set(found)].sort(),notices.map(item=>item.id).sort());
  const original=x.get(notices[0]).payload;x.service.retryPaymentNotification({id:notices[0].id});x.process();
  assert.deepEqual(x.get(notices[0]).payload,original);assert.equal(x.get(notices[0]).attempts,2);assert.equal(x.get(notices[0]).state,'review');
}));

test('default startup processing resumes an accepted receipt and close releases its directory',async()=>temporary(async x=>{
  const created=await x.register(),order=x.prepare(created),notice=x.accept(x.paid(order));await x.start({paymentWorker:true});
  assert.equal(x.get(notice).state,'applied');assert.equal(x.order(order).status,'paid');
  await x.service.close();await x.start();assert.equal(x.get(notice).attempts,1);assert.equal(x.service.getAccount(created.session.token).entitlement.access,'subscription');
}));

test('worker reports only a reconciliation count, without logging receipts, account or merchant identities',async()=>temporary(async x=>{
  const created=await x.register(),order=x.prepare(created);x.accept(x.paid(order,{amountFen:1}));await x.start({paymentWorker:true});
  assert.deepEqual(x.events,[{event:'payment-notifications-review',count:1}]);
  const text=JSON.stringify(x.events);for(const privateValue of [order.merchantOrderId,created.account.id,created.account.email])assert(!text.includes(privateValue));
}));

test('offline backup preserves accepted receipts and restoration processes them once',async()=>temporary(async x=>{
  const created=await x.register(),order=x.prepare(created),notice=x.accept(x.paid(order));await x.service.close();
  const file=path.join(x.directory,'licensing.sqlite'),original=await readFile(file),backup=path.join(x.root,'notifications.sqlite');
  await backupLicensingDatabase(x.directory,backup);assert.deepEqual(await readFile(file),original);
  await x.restore(backup);assert.equal(x.get(notice).state,'applied');assert.equal(x.order(order).status,'paid');
  await x.start({paymentWorker:true});assert.equal(x.get(notice).attempts,1);
}));

test('schema-3 migration retains existing pending orders and adds an empty notification inbox',async()=>temporary(async x=>{
  const created=await x.register(),order=x.prepare(created);await x.service.close();
  x.sql(db=>db.exec('DROP TABLE manual_subscriptions; DROP TABLE payment_notifications; PRAGMA user_version=3; PRAGMA wal_checkpoint(TRUNCATE)'));
  await x.start();assert.equal(x.order(order).id,order.id);assert.equal(x.order(order).status,'pending');assert.equal(x.service.paymentNotificationSummary().pending,0);
  x.sql(db=>assert.equal(db.prepare('PRAGMA user_version').get().user_version,5));
}));

test('corrupt saved facts are preserved and quarantined instead of becoming a payment',async()=>temporary(async x=>{
  const created=await x.register(),order=x.prepare(created),notice=x.accept(x.paid(order));
  x.sql(db=>db.prepare('UPDATE payment_notifications SET payload=? WHERE id=?').run('{broken-original',notice.id));
  x.process();const checked=x.get(notice);assert.equal(checked.state,'review');assert.equal(checked.reason,'invalid-record');assert.equal(checked.recordReadable,false);assert.equal(checked.payload,null);
  x.sql(db=>assert.equal(db.prepare('SELECT payload FROM payment_notifications WHERE id=?').get(notice.id).payload,'{broken-original'));
  assert.equal(x.service.getAccount(created.session.token).entitlement.access,'free');
}));

test('unsupported input fields and malformed receipts are rejected before acknowledgment',async()=>temporary(async x=>{
  const created=await x.register(),order=x.prepare(created),payload=x.paid(order);
  for(const value of [null,[],{...payload,type:'pending'},{...payload,accountId:created.account.id},{...payload,paidAt:'bad'},{...payload,amountFen:1.5},{...payload,currency:'cny'},{...payload,eventId:'../path'}])assert.throws(()=>x.accept(value));
  assert.equal(x.service.paymentNotificationSummary().pending,0);
}));

test('a refund carrying another account’s order reference cannot revoke the paid account',async()=>temporary(async x=>{
  const first=await x.register(),second=await x.register(),a=x.prepare(first),b=x.prepare(second),payment=x.paid(a);
  x.accept(payment);x.process();const refund=x.accept(x.refund(payment,{merchantOrderId:b.merchantOrderId}));x.process();
  assert.equal(x.get(refund).state,'review');assert.equal(x.get(refund).reason,'transaction-conflict');
  assert.equal(x.service.getAccount(first.session.token).entitlement.access,'subscription');assert.equal(x.service.getAccount(second.session.token).entitlement.access,'free');
  assert.equal(x.order(a).status,'paid');assert.equal(x.order(b).status,'pending');
}));

test('an unresolved full refund cannot mint a fresh lease while signed seat release remains available',async()=>temporary(async x=>{
  const created=await x.register(),order=x.prepare(created),payment=x.paid(order);x.accept(payment);x.process();
  const device=()=>{const keys=generateKeyPairSync('ec',{namedCurve:'prime256v1'});return(action,token)=>{const challenge=x.service.challenge({publicKey:keys.publicKey.export({format:'jwk'}),action},token);return{challengeId:challenge.id,signature:sign('sha256',proofBytes(challenge),{key:keys.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url'),name:'隔离通知设备'};};};
  const first=device(),second=device(),active=x.service.activate(first('activate',created.session.token),created.session.token),other=x.service.activate(second('activate',created.session.token),created.session.token);
  x.accept(x.refund(payment));assert.throws(()=>x.service.refresh(first('refresh')),{status:503});
  const third=device();assert.throws(()=>x.service.activate(third('activate',created.session.token),created.session.token),{status:503});assert.equal(x.service.getAccount(created.session.token).seatsUsed,2);
  assert.equal(x.service.releaseDevice(other.deviceId,created.session.token).status,'revoked');
  x.process();const refreshed=x.service.refresh(first('refresh'));assert.equal(refreshed.entitlement.access,'free');assert(refreshed.revision>active.revision);
}));

test('idle processing does not rewrite the financial clock or database every second',async()=>temporary(async x=>{
  await x.start({paymentWorker:true});const before=x.sql(db=>db.prepare("SELECT value FROM meta WHERE key='clock'").get().value);
  x.advance(60000);await new Promise(resolve=>setTimeout(resolve,1100));
  assert.equal(x.sql(db=>db.prepare("SELECT value FROM meta WHERE key='clock'").get().value),before);assert.deepEqual(x.events,[]);
}));

test('live read-only triage needs no signing key and omits financial and account identities',async()=>temporary(async x=>{
  const created=await x.register(),order=x.prepare(created),notice=x.accept(x.paid(order,{amountFen:1}));x.process();
  const filename=path.join(x.directory,'licensing.sqlite'),original=await readFile(filename),report=await inspectPaymentNotifications(x.directory,{state:'review',limit:1});
  assert.equal(report.counts.review,1);assert.equal(report.items[0].id,notice.id);assert.equal(report.items[0].reason,'amount-mismatch');
  const text=JSON.stringify(report);for(const sensitive of [order.merchantOrderId,created.account.id,created.account.email,x.get(notice).transactionId])assert(!text.includes(sensitive));
  const cli=spawnSync(process.execPath,[fileURLToPath(new URL('../operations.mjs',import.meta.url)),'notifications',x.directory,'--state','review','--limit','1'],{encoding:'utf8'});
  assert.equal(cli.status,0,cli.stderr);assert.deepEqual(JSON.parse(cli.stdout),report);assert.deepEqual(await readFile(filename),original);
  await assert.rejects(inspectPaymentNotifications(x.directory,{limit:101}));await assert.rejects(inspectPaymentNotifications(x.directory,{state:'paid'}));
}));

test('the live worker processes notifications accepted after startup without an explicit drain',async()=>temporary(async x=>{
  const created=await x.register(),order=x.prepare(created);await x.start({paymentWorker:true});const notice=x.accept(x.paid(order));
  const deadline=Date.now()+5000;while(x.get(notice).state==='pending'&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,50));
  assert.equal(x.get(notice).state,'applied');assert.equal(x.order(order).status,'paid');
}));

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
    service=await createLicensingService({dataDir,privateKey:signing.privateKey,keyId:'fixture',authPepper:'isolated-notification-pepper-not-production',issuer:'https://license.example.test',now:()=>Date.parse('2027-01-10T00:00:00.000Z'),releases:[{version:'1.0.0',channel:'stable',releasedAt:'2027-01-01T00:00:00.000Z'}]});
    assert.equal(service.getPaymentNotification({id:accepted.id}).state,'applied');assert.equal(service.getPurchaseOrder({provider:accepted.provider,merchantOrderId:accepted.merchantOrderId}).status,'paid');
    assert.equal(service.paymentNotificationSummary().applied,1);assert.equal(service.processPaymentNotifications({limit:10}).items.length,0);
  }finally{if(child?.exitCode===null&&child?.signalCode===null)child.kill('SIGKILL');await service?.close();await rm(root,{recursive:true,force:true});}
});
