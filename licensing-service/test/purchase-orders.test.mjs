import { testDatabase, testSql } from './mysql-fixture.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';

import { createLicensingService } from '../service.mjs';
import { proofBytes } from '../auth-crypto.mjs';
import { backupLicensingDatabase, restoreLicensingDatabase } from '../operations.mjs';
import { verifyLicense, licenseAllowsVersion } from '../../agent/license-credentials.mjs';
import { createPurchasePricing } from '../purchase-pricing.mjs';

const signing=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),password='isolated-order-password-2027';
const nonce=()=>randomBytes(12).toString('hex'),iso=value=>new Date(value).toISOString();
async function temporary(work,initial='2027-01-31T00:00:00.000Z') {
  const root=await mkdtemp(path.join(os.tmpdir(),'launchpad-purchase-orders-')),mail=[];let service,clock=Date.parse(initial),directory=path.join(root,'data');
  const start=async extra=>{
    await service?.close();
    service=await createLicensingService({ database: testDatabase(directory),dataDir:directory,privateKey:signing.privateKey,keyId:'fixture',authPepper:'isolated-order-pepper-not-production',issuer:'https://license.example.test',now:()=>clock,
      releases:[{version:'1.0.0',channel:'stable',releasedAt:'2027-01-01T00:00:00.000Z'},{version:'1.1.0',channel:'stable',releasedAt:'2027-02-01T00:00:00.000Z'}],deliverCode:async value=>mail.push(value),...extra});
    return service;
  };
  const register=async()=>{const challenge=await service.requestCode({email:nonce()+'@example.test',purpose:'register'});return (await service.register({challengeId:challenge.challengeId,code:mail.at(-1).code,password}));};
  const quote=(account,extra={})=>({accountId:account.id,provider:'isolated-provider',requestId:nonce(),plan:'annual',priceId:extra.plan==='monthly'?'fixture-monthly-only':'fixture-annual',amountFen:6900,currency:'CNY',expiresAt:iso(clock+15*60000),...extra});
  const paid=(order,extra={})=>({provider:order.provider,merchantOrderId:order.merchantOrderId,eventId:nonce(),transactionId:nonce(),amountFen:order.amountFen,currency:order.currency,paidAt:iso(clock),...extra});
  const lookup=async order=>(await service.getPurchaseOrder({provider:order.provider,merchantOrderId:order.merchantOrderId}));
  const rights=async created=>(await service.getAccount((await service.login({email:created.account.email,password})).session.token)).entitlement;
  try{await start();await work({root,start,register,quote,paid,lookup,rights,clock:()=>clock,setClock:value=>{clock=typeof value==='number'?value:Date.parse(value);},get service(){return service;},restore:async source=>{await service.close();directory=path.join(root,'restored');await restoreLicensingDatabase(source,testDatabase(directory));return (await start());}});}
  finally{await service?.close();await rm(root,{recursive:true,force:true});}
}

test('orders freeze trusted quotes, reuse the same merchant reference and do not enable payments',async()=>(await temporary(async x=>{
  const created=await x.register(),input=(await x.quote(created.account)),order=(await x.service.preparePurchaseOrder(input));
  assert.match(order.merchantOrderId,/^[a-f0-9]{32}$/);assert.equal(order.status,'pending');assert.equal(order.startsOnPayment,true);assert.equal(order.endsAt,null);
  assert.equal((await x.service.preparePurchaseOrder(input)).merchantOrderId,order.merchantOrderId);
  (await assert.rejects(async ()=>(await x.service.preparePurchaseOrder({...input,amountFen:4900})),{status:409}));
  (await assert.rejects(async ()=>(await x.service.preparePurchaseOrder((await x.quote(created.account)))),{status:409}));
  assert.equal((await x.service.getAccount(created.session.token)).entitlement.access,'free');assert.equal(x.service.metadata().paymentsEnabled,false);
  assert(!JSON.stringify(order).includes('password'));assert(!Object.hasOwn(order,'paymentUrl'));
})));

test('annual settlement starts at real payment time and issues the existing signed fallback entitlement',async()=>(await temporary(async x=>{
  const created=await x.register(),order=(await x.service.preparePurchaseOrder((await x.quote(created.account))));x.setClock(x.clock()+120000);
  const receipt=x.paid(order),settled=(await x.service.settleVerifiedPurchaseOrder(receipt));
  assert.equal(settled.order.startsAt,receipt.paidAt);assert.equal(settled.order.endsAt,'2028-01-31T00:02:00.000Z');
  const device=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),challenge=(await x.service.challenge({action:'activate',publicKey:device.publicKey.export({format:'jwk'})},created.session.token));
  const active=(await x.service.activate({challengeId:challenge.id,signature:sign('sha256',proofBytes(challenge),{key:device.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url'),name:'隔离订单设备'},created.session.token));
  const checked=verifyLicense({token:active.credential,publicKeys:{fixture:signing.publicKey},deviceId:active.deviceId,at:settled.order.endsAt});
  assert.equal(active.entitlement.access,'subscription');assert.equal(active.entitlement.fallback.featureVersion,'1.0');
  assert.equal(checked.access,'fallback');assert.equal(licenseAllowsVersion(checked,'1.0.0'),true);
})));

test('same or different callback IDs cannot duplicate a period; another transaction cannot replace the paid order',async()=>(await temporary(async x=>{
  const created=await x.register(),order=(await x.service.preparePurchaseOrder((await x.quote(created.account)))),receipt=x.paid(order);
  (await x.service.settleVerifiedPurchaseOrder(receipt));
  assert.equal((await x.service.settleVerifiedPurchaseOrder(receipt)).duplicate,true);
  assert.equal((await x.service.settleVerifiedPurchaseOrder({...receipt,eventId:nonce()})).duplicate,true);
  for(const change of [{transactionId:nonce()},{amountFen:4900},{paidAt:iso(x.clock()+1000)}])(await assert.rejects(async ()=>(await x.service.settleVerifiedPurchaseOrder({...receipt,eventId:nonce(),...change})),{status:409}));
  const db=(await testSql(path.dirname(path.join(x.root,'data/licensing.sqlite'))));try{assert.equal((await db.prepare('SELECT COUNT(*) n FROM periods').get()).n,1);assert.equal((await db.prepare('SELECT COUNT(*) n FROM purchase_orders').get()).n,1);}finally{(await db.close());}
})));

test('merchant reference, amount, currency, account and term fields cannot be substituted at settlement',async()=>(await temporary(async x=>{
  const created=await x.register(),order=(await x.service.preparePurchaseOrder((await x.quote(created.account)))),receipt=x.paid(order);
  for(const change of [{provider:'other-provider'},{merchantOrderId:'0'.repeat(32)},{amountFen:1},{currency:'USD'},{accountId:created.account.id},{plan:'monthly'},{startsAt:receipt.paidAt}])(await assert.rejects(async ()=>(await x.service.settleVerifiedPurchaseOrder({...receipt,...change}))));
  assert.equal((await x.lookup(order)).status,'pending');assert.equal((await x.service.getAccount(created.session.token)).entitlement.access,'free');
})));

test('unanswered expired orders block replacement; a late notification within the paid window still settles',async()=>(await temporary(async x=>{
  const created=await x.register(),input=(await x.quote(created.account)),order=(await x.service.preparePurchaseOrder(input)),receipt=x.paid(order);
  x.setClock(x.clock()+16*60000);
  assert.equal((await x.lookup(order)).paymentWindowElapsed,true);assert.equal((await x.lookup(order)).status,'pending');
  assert.equal((await x.service.preparePurchaseOrder(input)).id,order.id);
  (await assert.rejects(async ()=>(await x.service.preparePurchaseOrder((await x.quote(created.account)))),{status:409}));
  assert.equal((await x.service.settleVerifiedPurchaseOrder(receipt)).order.status,'paid');
})));

test('only a verified unpaid close frees the slot, and contradictory later payment is never silently credited',async()=>(await temporary(async x=>{
  const created=await x.register(),order=(await x.service.preparePurchaseOrder((await x.quote(created.account)))),close={provider:order.provider,merchantOrderId:order.merchantOrderId,eventId:nonce(),closedAt:iso(x.clock())};
  assert.equal((await x.service.closeVerifiedPurchaseOrder(close)).order.status,'closed');assert.equal((await x.service.closeVerifiedPurchaseOrder(close)).duplicate,true);
  (await assert.rejects(async ()=>(await x.service.closeVerifiedPurchaseOrder({...close,eventId:nonce()})),{status:409}));
  const next=(await x.service.preparePurchaseOrder((await x.quote(created.account))));assert.notEqual(next.merchantOrderId,order.merchantOrderId);
  (await assert.rejects(async ()=>(await x.service.settleVerifiedPurchaseOrder(x.paid(order))),{status:409}));
  (await x.service.settleVerifiedPurchaseOrder(x.paid(next)));(await assert.rejects(async ()=>(await x.service.closeVerifiedPurchaseOrder({...close,merchantOrderId:next.merchantOrderId})),{status:409}));
})));

test('one provider transaction cannot be assigned to two orders or accounts',async()=>(await temporary(async x=>{
  const first=await x.register(),second=await x.register(),a=(await x.service.preparePurchaseOrder((await x.quote(first.account)))),b=(await x.service.preparePurchaseOrder((await x.quote(second.account))));
  const receipt=x.paid(a);(await x.service.settleVerifiedPurchaseOrder(receipt));
  (await assert.rejects(async ()=>(await x.service.settleVerifiedPurchaseOrder({...x.paid(b),transactionId:receipt.transactionId})),{status:409}));
  assert.equal((await x.lookup(b)).status,'pending');assert.equal((await x.service.getAccount(second.session.token)).entitlement.access,'free');
})));

test('calendar month-end anchor survives immediate renewals and twelve paid monthly orders earn fallback',async()=>(await temporary(async x=>{
  const created=await x.register();let end;
  // The one-fen monthly quote is a test fixture, not a proposed or configured product price.
  for(let month=0;month<13;month++){
    if(end)x.setClock(end);
    const order=(await x.service.preparePurchaseOrder((await x.quote(created.account,{plan:'monthly',priceId:'fixture-monthly-only',amountFen:1}))));
    end=(await x.service.settleVerifiedPurchaseOrder(x.paid(order))).order.endsAt;
    if(month===0)assert.equal(end,'2027-02-28T00:00:00.000Z');
    if(month===1)assert.equal(end,'2027-03-31T00:00:00.000Z');
    if(month===10)assert.equal((await x.rights(created)).fallback.featureVersion,null);
    if(month===11)assert.equal((await x.rights(created)).fallback.featureVersion,'1.0');
  }
  assert.equal(end,'2028-02-29T00:00:00.000Z');assert.equal((await x.rights(created)).fallback.featureVersion,'1.1');
})));

test('prepaid annual-to-monthly change extends from paid-through date without advancing fallback early',async()=>(await temporary(async x=>{
  const created=await x.register(),first=(await x.service.preparePurchaseOrder((await x.quote(created.account))));const annual=(await x.service.settleVerifiedPurchaseOrder(x.paid(first))).order;
  const next=(await x.service.preparePurchaseOrder((await x.quote(created.account,{plan:'monthly',amountFen:1}))));assert.equal(next.startsAt,annual.endsAt);
  const monthly=(await x.service.settleVerifiedPurchaseOrder(x.paid(next))).order;assert.equal(monthly.endsAt,'2028-02-29T00:00:00.000Z');
  assert.equal((await x.rights(created)).fallback.featureVersion,'1.0');x.setClock(annual.endsAt);assert.equal((await x.rights(created)).fallback.featureVersion,'1.1');
})));

test('a renewal paid after expiry preserves the earned fallback and begins a new coverage segment',async()=>(await temporary(async x=>{
  const created=await x.register(),order=(await x.service.preparePurchaseOrder((await x.quote(created.account))));const annual=(await x.service.settleVerifiedPurchaseOrder(x.paid(order))).order;
  x.setClock(Date.parse(annual.endsAt)-60000);
  const next=(await x.service.preparePurchaseOrder((await x.quote(created.account,{plan:'monthly',amountFen:1}))));x.setClock(Date.parse(annual.endsAt)+60000);
  const receipt=x.paid(next),settled=(await x.service.settleVerifiedPurchaseOrder(receipt)).order;
  assert.equal(settled.startsAt,receipt.paidAt);assert.equal(settled.endsAt,'2028-02-29T00:01:00.000Z');assert.equal(settled.startsOnPayment,true);
  const rights=await x.rights(created);assert.equal(rights.subscription.continuousSince,receipt.paidAt);assert.equal(rights.fallback.featureVersion,'1.0');
})));

test('refund-first and refund-after-payment keep order history without granting refunded rights',async()=>(await temporary(async x=>{
  const created=await x.register(),order=(await x.service.preparePurchaseOrder((await x.quote(created.account)))),receipt=x.paid(order);
  (await x.service.applyVerifiedRefund({provider:receipt.provider,eventId:nonce(),transactionId:receipt.transactionId,amountFen:receipt.amountFen,currency:'CNY',refundedAt:receipt.paidAt,full:true}));
  assert.equal((await x.service.settleVerifiedPurchaseOrder(receipt)).order.status,'refunded');assert.equal((await x.service.getAccount(created.session.token)).entitlement.access,'free');
  const next=(await x.service.preparePurchaseOrder((await x.quote(created.account)))),paid=x.paid(next);(await x.service.settleVerifiedPurchaseOrder(paid));
  (await x.service.applyVerifiedRefund({provider:paid.provider,eventId:nonce(),transactionId:paid.transactionId,amountFen:paid.amountFen,currency:'CNY',refundedAt:paid.paidAt,full:true}));
  assert.equal((await x.lookup(next)).status,'refunded');assert.equal((await x.service.getAccount(created.session.token)).entitlement.access,'free');
})));

test('intervening ledger changes stop stale checkout settlement and preserve its pending record for reconciliation',async()=>(await temporary(async x=>{
  const created=await x.register(),order=(await x.service.preparePurchaseOrder((await x.quote(created.account))));
  (await x.service.applyVerifiedPayment({provider:'manual-fixture',eventId:nonce(),transactionId:nonce(),accountId:created.account.id,plan:'annual',amountFen:6900,currency:'CNY',startsAt:iso(x.clock()),endsAt:'2028-01-31T00:00:00.000Z',paidAt:iso(x.clock())}));
  (await assert.rejects(async ()=>(await x.service.settleVerifiedPurchaseOrder(x.paid(order))),{status:409}));assert.equal((await x.lookup(order)).status,'pending');
})));

test('invalid quotes and invalid payment times never create or credit an order',async()=>(await temporary(async x=>{
  const created=await x.register(),input=(await x.quote(created.account));
  for(const change of [{amountFen:0},{amountFen:1.5},{currency:'USD'},{plan:'trial'},{expiresAt:iso(x.clock())},{expiresAt:iso(x.clock()+16*60000)},{priceId:'../path'},{paid:true}])(await assert.rejects(async ()=>(await x.service.preparePurchaseOrder({...input,...change}))));
  const order=(await x.service.preparePurchaseOrder(input));
  for(const time of [x.clock()-1000,x.clock()+16*60000])(await assert.rejects(async ()=>(await x.service.settleVerifiedPurchaseOrder(x.paid(order,{paidAt:iso(time)}))),{status:409}));
  assert.equal((await x.lookup(order)).status,'pending');assert.equal((await x.service.getAccount(created.session.token)).entitlement.access,'free');
})));

test('orders and immutable payment mappings survive service restart and offline backup restoration',async()=>(await temporary(async x=>{
  const created=await x.register(),input=(await x.quote(created.account)),order=(await x.service.preparePurchaseOrder(input)),receipt=x.paid(order);
  await x.start();assert.equal((await x.service.preparePurchaseOrder(input)).id,order.id);(await x.service.settleVerifiedPurchaseOrder(receipt));
  await x.service.close();const backup=path.join(x.root,'orders.json');await backupLicensingDatabase(testDatabase(path.join(x.root,'data')),backup);
  await x.restore(backup);assert.equal((await x.lookup(order)).status,'paid');assert.equal((await x.service.settleVerifiedPurchaseOrder(receipt)).duplicate,true);
  assert.equal((await x.rights(created)).fallback.featureVersion,'1.0');
})));

test('a write failure after ledger insertion rolls back payment, event and order together',async()=>(await temporary(async x=>{
  const created=await x.register(),order=(await x.service.preparePurchaseOrder((await x.quote(created.account)))),receipt=x.paid(order);
  const db=(await testSql(path.dirname(path.join(x.root,'data/licensing.sqlite'))));
  try{
    (await db.exec("ALTER TABLE purchase_orders ADD CONSTRAINT fail_order_receipt CHECK(state<>'paid')"));
    (await assert.rejects(async ()=>(await x.service.settleVerifiedPurchaseOrder(receipt)),/fail_order_receipt/));
    assert.equal((await db.prepare('SELECT COUNT(*) n FROM periods').get()).n,0);assert.equal((await db.prepare('SELECT COUNT(*) n FROM billing_events').get()).n,0);
    assert.equal((await x.lookup(order)).status,'pending');assert.equal((await x.service.getAccount(created.session.token)).entitlement.access,'free');
    (await db.exec('ALTER TABLE purchase_orders DROP CHECK fail_order_receipt'));assert.equal((await x.service.settleVerifiedPurchaseOrder(receipt)).order.status,'paid');
    assert.equal((await db.prepare('SELECT COUNT(*) n FROM periods').get()).n,1);
  }finally{(await db.close());}
})));

test('provider timestamps rounded to seconds still match an order created within that second',async()=>(await temporary(async x=>{
  const created=await x.register(),order=(await x.service.preparePurchaseOrder((await x.quote(created.account))));
  const paid=x.paid(order,{paidAt:iso(Math.floor(x.clock()/1000)*1000)});assert.equal((await x.service.settleVerifiedPurchaseOrder(paid)).order.status,'paid');
},'2027-01-31T00:00:00.789Z')));

test('MySQL schema initialization is idempotent and retains paid coverage and orders',async()=>temporary(async x=>{
  const created=await x.register(),order=await x.service.preparePurchaseOrder(await x.quote(created.account));
  await x.service.settleVerifiedPurchaseOrder(x.paid(order));await x.start();
  assert.equal((await x.rights(created)).fallback.featureVersion,'1.0');assert.equal((await x.lookup(order)).status,'paid');
}));

test('the configured price policy uses the confirmed annual amounts and exact 30-day offer boundary',async ()=>{
  const pricing=createPurchasePricing({launchedAt:'2027-01-01T00:00:00.000Z'}),quote=async (at,hasPaidHistory=false)=>(await pricing.quote({at,hasPaidHistory,plan:'annual'}));
  (await assert.rejects(async ()=>(await quote('2026-12-31T23:59:59.999Z')),{status:503}));
  assert.equal((await quote('2027-01-01T00:00:00.000Z')).amountFen,4900);
  assert.equal((await quote('2027-01-01T00:00:00.000Z',true)).amountFen,6900);
  const last=(await quote('2027-01-30T23:50:00.000Z'));assert.equal(last.expiresAt,'2027-01-30T23:59:59.999Z');
  (await assert.rejects(async ()=>(await quote('2027-01-30T23:59:59.999Z')),{status:409}));
  const after=(await quote('2027-01-31T00:00:00.000Z'));assert.equal(after.amountFen,6900);assert.equal(after.expiresAt,'2027-01-31T00:15:00.000Z');
});

test('an unconfirmed monthly amount cannot become an order and explicit fixture prices are captured immutably',async ()=>{
  const settings={launchedAt:'2027-01-01T00:00:00.000Z'},input={plan:'monthly',hasPaidHistory:false,at:'2027-01-10T00:00:00.000Z'};
  (await assert.rejects(async ()=>(await createPurchasePricing(settings).quote(input)),{status:503}));
  // One fen is an isolated fixture, never the proposed product price.
  settings.monthlyAmountFen=1;const pricing=createPurchasePricing(settings);settings.monthlyAmountFen=9900;settings.launchedAt='2099-01-01T00:00:00.000Z';
  assert.deepEqual((await pricing.quote(input)),{plan:'monthly',priceId:'launchpad-monthly-v1',amountFen:1,currency:'CNY',expiresAt:'2027-01-10T00:15:00.000Z'});
});

test('price configuration rejects custom annual amounts, fractional money, invalid launch dates and untrusted eligibility',async ()=>{
  for(const bad of [null,[],{}, {launchedAt:'2027-02-30T00:00:00.000Z'}, {launchedAt:'2027-01-01'}, {launchedAt:'2027-01-01T00:00:00.000Z',annualAmountFen:1}])assert.throws(()=>createPurchasePricing(bad));
  for(const monthlyAmountFen of [null,0,-1,0.01,'6900',NaN,Infinity,100000001])assert.throws(()=>createPurchasePricing({launchedAt:'2027-01-01T00:00:00.000Z',monthlyAmountFen}));
  const pricing=createPurchasePricing({launchedAt:'2027-01-01T00:00:00.000Z'});
  for(const changes of [{hasPaidHistory:'false'},{plan:'lifetime'},{at:'2027-01-10T00:00:00Z'}])(await assert.rejects(async ()=>(await pricing.quote({plan:'annual',hasPaidHistory:false,at:'2027-01-10T00:00:00.000Z',...changes}))));
});

test('priced checkout remains explicitly unconfigured by default and rejects caller supplied amounts',async()=>(await temporary(async x=>{
  const created=await x.register(),input={accountId:created.account.id,provider:'isolated-provider',requestId:nonce(),plan:'annual'};
  (await assert.rejects(async ()=>(await x.service.preparePricedPurchaseOrder(input)),{status:503}));
  await x.start({pricing:{launchedAt:'2027-01-01T00:00:00.000Z'}});
  for(const changes of [{amountFen:1},{priceId:'fake-promo'},{hasPaidHistory:false},{expiresAt:'2099-01-01T00:00:00.000Z'}])(await assert.rejects(async ()=>(await x.service.preparePricedPurchaseOrder({...input,...changes})),{status:400}));
  (await assert.rejects(async ()=>(await x.service.preparePricedPurchaseOrder({...input,plan:'monthly'})),{status:503}));
  assert.equal((await x.service.preparePricedPurchaseOrder(input)).amountFen,6900);assert.equal(x.service.metadata().paymentsEnabled,false);
})));

test('first paid annual orders receive the offer while renewals and refunded purchases retain normal pricing',async()=>(await temporary(async x=>{
  await x.start({pricing:{launchedAt:'2027-01-01T00:00:00.000Z'}});const created=await x.register();
  const device=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),challenge=(await x.service.challenge({action:'trial',publicKey:device.publicKey.export({format:'jwk'})},created.session.token));
  (await x.service.startTrial({challengeId:challenge.id,signature:sign('sha256',proofBytes(challenge),{key:device.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url'),name:'隔离试用报价设备'},created.session.token));
  const input={accountId:created.account.id,provider:'isolated-provider',requestId:nonce(),plan:'annual'},order=(await x.service.preparePricedPurchaseOrder(input));
  assert.equal(order.amountFen,4900);assert.equal(order.priceId,'launchpad-annual-launch-v1');
  const receipt=x.paid(order);(await x.service.settleVerifiedPurchaseOrder(receipt));
  assert.equal((await x.rights(created)).fallback.featureVersion,'1.0');
  const renewal=(await x.service.preparePricedPurchaseOrder({...input,requestId:nonce()}));assert.equal(renewal.amountFen,6900);assert.equal(renewal.startsAt,'2028-01-10T00:00:00.000Z');
  (await x.service.closeVerifiedPurchaseOrder({provider:renewal.provider,merchantOrderId:renewal.merchantOrderId,eventId:nonce(),closedAt:iso(x.clock())}));
  (await x.service.applyVerifiedRefund({provider:receipt.provider,eventId:nonce(),transactionId:receipt.transactionId,amountFen:4900,currency:'CNY',refundedAt:receipt.paidAt,full:true}));
  assert.equal((await x.service.preparePricedPurchaseOrder({...input,requestId:nonce()})).amountFen,6900);
},'2027-01-10T00:00:00.000Z')));

test('priced order retries preserve the original quote after clock, configuration and service restart changes',async()=>(await temporary(async x=>{
  const pricing={launchedAt:'2027-01-01T00:00:00.000Z'};await x.start({pricing});const created=await x.register();
  const input={accountId:created.account.id,provider:'isolated-provider',requestId:nonce(),plan:'annual'},order=(await x.service.preparePricedPurchaseOrder(input));
  x.setClock('2027-02-02T00:00:00.000Z');await x.start(); // Existing order is still retrievable with pricing disabled.
  const retry=(await x.service.preparePricedPurchaseOrder(input));assert.equal(retry.merchantOrderId,order.merchantOrderId);assert.equal(retry.amountFen,4900);assert.equal(retry.expiresAt,order.expiresAt);assert.equal(retry.paymentWindowElapsed,true);
  for(const changes of [{plan:'monthly'},{provider:'different-provider'}])(await assert.rejects(async ()=>(await x.service.preparePricedPurchaseOrder({...input,...changes})),{status:409}));
  await x.start({pricing});(await assert.rejects(async ()=>(await x.service.preparePricedPurchaseOrder({...input,requestId:nonce()})),{status:409}));
},'2027-01-10T00:00:00.000Z')));

test('offer expiry caps payment acceptance and a confirmed unpaid closure allows a fresh standard quote',async()=>(await temporary(async x=>{
  await x.start({pricing:{launchedAt:'2027-01-01T00:00:00.000Z'}});const created=await x.register();
  const input={accountId:created.account.id,provider:'isolated-provider',requestId:nonce(),plan:'annual'},order=(await x.service.preparePricedPurchaseOrder(input));
  assert.equal(order.expiresAt,'2027-01-30T23:59:59.999Z');x.setClock('2027-01-31T00:00:00.000Z');
  (await assert.rejects(async ()=>(await x.service.settleVerifiedPurchaseOrder(x.paid(order))),{status:409}));
  (await x.service.closeVerifiedPurchaseOrder({provider:order.provider,merchantOrderId:order.merchantOrderId,eventId:nonce(),closedAt:iso(x.clock())}));
  assert.equal((await x.service.preparePricedPurchaseOrder({...input,requestId:nonce()})).amountFen,6900);
},'2027-01-30T23:50:00.000Z')));

test('prior monthly paid coverage counts as purchase history for the first-year annual offer',async()=>(await temporary(async x=>{
  await x.start({pricing:{launchedAt:'2027-01-01T00:00:00.000Z',monthlyAmountFen:1}});const created=await x.register();
  const input={accountId:created.account.id,provider:'isolated-provider',requestId:nonce(),plan:'monthly'},monthly=(await x.service.preparePricedPurchaseOrder(input));
  (await x.service.settleVerifiedPurchaseOrder(x.paid(monthly)));assert.equal((await x.service.preparePricedPurchaseOrder({...input,requestId:nonce(),plan:'annual'})).amountFen,6900);
},'2027-01-10T00:00:00.000Z')));
