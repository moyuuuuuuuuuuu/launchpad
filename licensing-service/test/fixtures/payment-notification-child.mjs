import { testDatabase, testSql } from '../mysql-fixture.mjs';
// Disposable crash fixture: no provider calls or production identities.
import { readFile } from 'node:fs/promises';
import { createLicensingService } from '../../service.mjs';
const [dataDir,keyFile]=process.argv.slice(2),mail=[];
const at='2027-01-10T00:00:00.000Z';
const service=await createLicensingService({ database: testDatabase(dataDir),dataDir,privateKey:await readFile(keyFile,'utf8'),keyId:'fixture',authPepper:'isolated-notification-pepper-not-production',issuer:'https://license.example.test',now:()=>Date.parse(at),paymentWorker:false,
  releases:[{version:'1.0.0',channel:'stable',releasedAt:'2027-01-01T00:00:00.000Z'}],deliverCode:async value=>mail.push(value)});
const code=await service.requestCode({email:'crash-fixture@example.test',purpose:'register'}),created=await service.register({challengeId:code.challengeId,code:mail.at(-1).code,password:'isolated-crash-fixture-password-2027'});
const order=(await service.preparePurchaseOrder({accountId:created.account.id,provider:'crash-fixture',requestId:'request',plan:'annual',priceId:'fixture-annual',amountFen:6900,currency:'CNY',expiresAt:'2027-01-10T00:15:00.000Z'}));
const accepted=(await service.acceptVerifiedPaymentNotification({type:'paid',provider:order.provider,eventId:'paid',merchantOrderId:order.merchantOrderId,transactionId:'transaction',amountFen:6900,currency:'CNY',paidAt:at}));
setInterval(()=>{},1000);
process.stdout.write(JSON.stringify({id:accepted.notification.id,provider:order.provider,merchantOrderId:order.merchantOrderId})+'\n');
