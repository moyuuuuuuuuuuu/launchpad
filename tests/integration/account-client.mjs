import { testDatabase } from '../../licensing-service/test/mysql-fixture.mjs';
// Node 24 + tests/ui dev dependencies. Isolated HTTP/TLS endpoints; no real email, payment or device storage.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile,mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import https from 'node:https';
import {fileURLToPath} from 'node:url';
import {generateKeyPairSync,sign,verify,createHash,createPublicKey,randomBytes} from 'node:crypto';
import {createLicensingService} from '../../licensing-service/service.mjs';
import {createLicensingHttpServer} from '../../licensing-service/http.mjs';
import {createAgent} from '../../agent/server.mjs';
import {deviceId,proofBytes} from '../../agent/device-proof.mjs';
import {createPinnedHttpsAgent} from '../../agent/tls-identity.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..'),require=createRequire(path.join(root,'tests/ui/package.json')),{JSDOM}=require('jsdom');
const SecureConnection=require('../../web/secure-connection.js');
const sources=await Promise.all(['license-core.js','account-client.js'].map(name=>readFile(path.join(root,'web',name),'utf8')));
async function temporary(fn,options={}){
 const dir=await mkdtemp(path.join(os.tmpdir(),'launchpad-account-integration-')),issuer=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),device=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),publicKey=device.publicKey.export({format:'jwk'}),id=deviceId(publicKey),mail=[],windows=[],agents=[],tlsClients=[];
 let clock=Date.parse('2027-01-10T00:00:00.000Z'),storage=null,etag='empty',offline=false,writeFailure=false,legacyProof=false,http,service,client,connectedPC;
 const settings={schema:1,configured:true,serviceOrigin:'https://license.example.test',version:'1.0.0',publicKeys:{fixture:issuer.publicKey.export({format:'pem',type:'spki'})}},signature=payload=>sign('sha256',legacyProof?Buffer.from(proofBytes(payload).toString().replaceAll('/','\\/')):proofBytes(payload),{key:device.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
 function start(){
  client?.suspend();const dom=new JSDOM('',{url:'https://launchpad.local',runScripts:'outside-only'});windows.push(dom);dom.window.TextDecoder=TextDecoder;sources.forEach(source=>dom.window.eval(source));
  client=dom.window.createLaunchpadAccountClient({isDemo:()=>false,isSuspended:()=>false,now:()=>clock,
   ensureConnected:async()=>{assert(connectedPC,'trial requires a connected PC');await connectedPC.verify();},
   identity:async(operation,input)=>operation==='public'?{deviceId:id,publicKey}:{signature:signature(input)},
   bridge:async(operation,input)=>bridge(operation,input)});
 }

 let bridge;
 // Separate the persistent simulated native adapter from individual JS windows.
 bridge=async(operation,input)=>{
  if(operation==='config')return structuredClone(settings);
  if(operation==='read')return {record:structuredClone(storage),etag};
  if(operation==='write'){if(input.expectedTag!==etag)throw new Error('vault conflict');if(writeFailure&&input.record.license)throw new Error('vault write failed');storage=structuredClone(input.record);etag=createHash('sha256').update(JSON.stringify(storage)).digest('hex');return {ok:true,etag};}
  if(operation==='verify'){const parts=input.credential.split('.');return {valid:parts[1]==='fixture'&&verify('sha256',Buffer.from(parts.slice(0,3).join('.')),{key:issuer.publicKey,dsaEncoding:'ieee-p1363'},Buffer.from(parts[3],'base64url'))};}
  if(operation==='request'){if(offline)throw new Error('isolated network unavailable');const response=await fetch('http://127.0.0.1:'+http.server.address().port+input.route,{method:input.method,headers:{'Content-Type':'application/json',...(input.token?{Authorization:'Bearer '+input.token}:{})},body:input.body||undefined});return {status:response.status,body:await response.json()};}
  throw new Error('unexpected bridge operation');
 };
 const register=async email=>{const code=await client.run('code',{email,purpose:'register'});const status=await client.run('register',{challengeId:code.challengeId,code:mail.at(-1).code,password:'isolated-integration-password-2027'});await client.run('ackRecovery');return status.account;};
 const pay=async account=>(await service.applyVerifiedPayment({provider:'isolated',eventId:account.id,transactionId:account.id,accountId:account.id,plan:'annual',startsAt:new Date(clock).toISOString(),paidAt:new Date(clock).toISOString(),endsAt:'2028-01-10T00:00:00.000Z',amountFen:6900,currency:'CNY'}));
 const pc=async(transport='http')=>{let tlsOffset=-340*86400000;const agent=await createAgent({transport,tlsNow:()=>Date.now()+tlsOffset,dataDir:path.join(dir,'pc-'+agents.length),discovery:false,pairCode:'123456',licensePublicKeys:{fixture:issuer.publicKey},licenseVersion:options.version??'1.0.0',licenseNow:()=>new Date(clock).toISOString(),licenseProofNow:()=>clock,
  platform:{system:{name:'Mock PC',os:'test'},actions:[],getAudio:async()=>({available:false}),listInstalledApps:async()=>[]}});agents.push(agent);await new Promise(resolve=>agent.server.listen(0,'127.0.0.1',resolve));
  const pinned=transport==='https'?createPinnedHttpsAgent({certificate:agent.transport.certificate,publicKey:agent.info().publicKey,hostId:agent.info().id}):null;if(pinned)tlsClients.push(pinned);
  const wireRequest=async(route,method='GET',input,token)=>{
   const address=transport+'://127.0.0.1:'+agent.server.address().port+'/api/'+route,options={method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:input===undefined?undefined:JSON.stringify(input)};
   if(pinned)return new Promise((resolve,reject)=>{const out=https.request(address,{...options,agent:pinned},res=>{const chunks=[];res.on('data',chunk=>chunks.push(chunk));res.on('end',()=>{try{const value=JSON.parse(Buffer.concat(chunks));assert.equal(res.statusCode,200,JSON.stringify(value));resolve(value);}catch(error){reject(error);}});});out.on('error',reject);out.end(options.body);});
   const response=await fetch(address,options),value=await response.json();assert.equal(response.status,200,JSON.stringify(value));return value;
  };
  let request=wireRequest,paired;
  if(transport==='https'){
   const peers=[],address='https://127.0.0.1:'+agent.server.address().port;
   const secure=SecureConnection.create({devices:()=>peers,deviceById:id=>peers.find(peer=>peer.id===id),canPin:()=>true,isSuspended:()=>false,
    persist:async(peer,address)=>{peer.httpsRequired=true;peer.address=address;},
    send:input=>{assert.equal(input.binding.id,agent.info().id);assert.deepEqual(input.binding.publicKey,agent.info().publicKey);return wireRequest(input.endpoint,input.method,input.payload,input.token);}});
   paired=await secure.request({address,endpoint:'pair',method:'POST',payload:{code:'123456'},trust:agent.info()});
   const peer={...paired,address,apps:[]};peers.push(peer);
   request=(endpoint,method='GET',payload,token)=>secure.request({address,endpoint,method,payload,token,peer});
  }else paired=await request('pair','POST',{code:'123456'});
  const result={async renewTransport(){tlsOffset=0;await agent.refreshTls();for(const sockets of Object.values(pinned?.freeSockets||{}))for(const socket of sockets)socket.destroy();},async readLicense(){return request('license','GET',undefined,paired.token);},async verify(){const nonce=randomBytes(32).toString('hex'),info=await request('info?challenge='+nonce);assert.equal(info.version,options.version??'1.0.0');assert(verify('sha256',Buffer.from('launchpad:'+paired.id+':'+nonce),{key:createPublicKey({key:paired.publicKey,format:'jwk'}),dsaEncoding:'ieee-p1363'},Buffer.from(info.proof,'base64')));},async sync(){const bundle=await client.run('bundle'),old=await request('license','GET',undefined,paired.token),decode=token=>JSON.parse(Buffer.from(token.split('.')[2],'base64url'));const previous=(bundle.revocations||[]).find(token=>decode(token).subjectId===old.subjectId);
   const input={publicKey,credential:bundle.credential,...(previous?{priorAccountRevocation:previous}:{})},challenge=await request('license/challenge','POST',input,paired.token);
   return request('license','POST',{...input,controllerId:id,challengeId:challenge.id,signature:signature(challenge)},paired.token);
  }};connectedPC=result;return result;
 };
 try{
  service=await createLicensingService({database:testDatabase(path.join(dir,'issuer')),dataDir:path.join(dir,'issuer'),privateKey:issuer.privateKey,keyId:'fixture',authPepper:'isolated-account-test-pepper-no-production',issuer:settings.serviceOrigin,now:()=>clock,deliverCode:async value=>mail.push(value),
   releases:options.releases??[{version:'1.0.0',channel:'stable',releasedAt:'2027-01-01T00:00:00.000Z'},{version:'1.1.0',channel:'stable',releasedAt:'2027-02-01T00:00:00.000Z'}]});
  http=createLicensingHttpServer({service});await http.listen();start();await fn({get client(){return client;},register,pay,pc,settings,restart:start,advance:ms=>{clock+=ms;},offline:value=>{offline=value;},legacyProof:value=>{legacyProof=value;},clearVault:()=>{storage=null;etag='empty';},writeFailure:value=>{writeFailure=value;},get storage(){return structuredClone(storage);},mail,service});
 }finally{tlsClients.forEach(client=>client.destroy());await Promise.all(agents.map(agent=>agent.close()));await http?.close();windows.forEach(dom=>dom.window.close());await rm(dir,{recursive:true,force:true});}
}

test('real issuer and account client register, explicitly trial, sync a PC, renew offline rights and retain permanent fallback after logout',async()=>temporary(async x=>{
 const account=await x.register('first@example.test');assert.equal((await x.service.getAccount(x.storage.session.token)).entitlement.trial.active,false);
 const pc=await x.pc();assert.equal((await x.client.run('trial',{name:'隔离平板'})).localLicense.access,'trial');assert.equal((await pc.sync()).canUsePro,true);
 await x.pay(account);assert.equal((await x.client.run('refresh')).localLicense.access,'subscription');assert.equal((await x.client.run('account')).account.seatsUsed,1);
 x.advance(35*86400000);x.offline(true);x.settings.version='1.1.0';x.restart();const old=await x.client.run('status');assert.equal(old.localLicense.access,'fallback');assert.equal(old.localLicense.canUsePro,false);assert.equal(old.localLicense.fallbackFeatureVersion,'1.0');await assert.rejects(x.client.run('refresh'),/network unavailable/);
 x.offline(false);assert.equal((await x.client.run('refresh')).localLicense.canUsePro,true);await x.client.run('logout');assert(x.storage.license);assert.equal((await x.client.run('status')).authenticated,false);
}));
test('unconfirmed native write after a real trial is repaired by device proof without starting another trial',async()=>temporary(async x=>{
 await x.register('trial@example.test');await x.pc();x.writeFailure(true);await assert.rejects(x.client.run('trial'),/vault write failed/);const originalEnd=(await x.service.getAccount(x.storage.session.token)).entitlement.trial.endsAt;assert(originalEnd);assert.equal(x.storage.license,null);
 x.writeFailure(false);const restored=await x.client.run('refresh');assert.equal(restored.localLicense.access,'trial');assert.equal(restored.localLicense.trialUntil,originalEnd);assert.equal((await x.service.getAccount(x.storage.session.token)).seatsUsed,1);
}));
test('account revocation history survives later refreshes and migrates a PC that missed intermediate accounts',async()=>temporary(async x=>{
 let account=await x.register('a@example.test');await x.pay(account);await x.client.run('activate');const missedPC=await x.pc();await missedPC.sync();
 for(const email of ['b@example.test','c@example.test']){await x.client.run('release',{deviceId:(await x.client.run('status')).deviceId});await x.client.run('logout');account=await x.register(email);await x.pay(account);await x.client.run('activate');await x.client.run('refresh');}
 const bundle=await x.client.run('bundle');assert.equal(bundle.revocations.length,2);const backup=await x.client.run('backup');x.clearVault();x.offline(true);x.restart();await x.client.run('import',{text:backup.text});assert.equal((await x.client.run('bundle')).revocations.length,2);const synchronized=await missedPC.sync();assert.equal(synchronized.subjectId,account.id);assert.equal(synchronized.canUsePro,true);
}));

test('failed account-transfer persistence is repaired after restart from the server revocation history',async()=>temporary(async x=>{
 let account=await x.register('old-owner@example.test');await x.pay(account);await x.client.run('activate');
 // Another signed-in device releases this seat while this tablet retains its old active credential.
 (await x.service.releaseDevice((await x.client.run('status')).deviceId,x.storage.session.token));await x.client.run('logout');
 account=await x.register('new-owner@example.test');await x.pay(account);x.writeFailure(true);await assert.rejects(x.client.run('activate'),/vault write failed/);
 x.writeFailure(false);x.restart();const restored=await x.client.run('refresh');assert.equal(restored.localLicense.subjectId,account.id);assert.equal(restored.localLicense.canUsePro,true);assert.equal((await x.client.run('bundle')).revocations.length,1);
}));

test('a real issued backup restores the same device offline without login and synchronizes an offline-earned fallback to a PC',async()=>temporary(async x=>{
 const account=await x.register('offline-recovery@example.test');await x.pay(account);await x.client.run('activate');const backup=await x.client.run('backup'),pc=await x.pc();
 await x.client.run('logout');x.clearVault();x.advance(400*86400000);x.offline(true);x.restart();
 const restored=await x.client.run('import',{text:backup.text});assert.equal(restored.authenticated,false);assert.equal(restored.localLicense.access,'fallback');assert.equal(restored.localLicense.canUsePro,true);
 assert.equal((await pc.sync()).canUsePro,true);assert.equal((await x.client.run('backup')).deviceId,restored.deviceId);
}));


test('pinned HTTPS preserves private-device license proof, entitlement sync and signed seat revocation',async()=>temporary(async x=>{
 const account=await x.register('tls-device@example.test');await x.pay(account);await x.client.run('activate');
 const pc=await x.pc('https');await pc.verify();assert.equal((await pc.sync()).canUsePro,true);
 const raw=await pc.readLicense();assert.equal(raw.canUsePro,false);assert.equal(raw.deviceSessionRequired,true);
 await pc.renewTransport();assert.equal((await pc.sync()).canUsePro,true);assert.equal((await pc.readLicense()).canUsePro,false);
 await x.client.run('release',{deviceId:(await x.client.run('status')).deviceId});assert.equal((await pc.sync()).access,'revoked');assert.equal((await pc.readLicense()).canUsePro,false);
}));

test('account-only client completes registration, restart login and email recovery against the real isolated HTTP service without licensing roots',async()=>temporary(async x=>{
 x.settings.configured=false;x.settings.accountConfigured=true;x.settings.publicKeys={};x.settings.version='0.4.6-beta.1';x.restart();
 assert.equal((await x.client.run('metadata')).emailConfigured,true);const created=await x.register('account-only@example.test');
 assert.equal((await x.client.run('status')).licenseConfigured,false);await x.client.run('logout');x.restart();
 assert.equal((await x.client.run('login',{email:created.email,password:'isolated-integration-password-2027'})).authenticated,true);
 x.advance(60001);const challenge=await x.client.run('code',{email:created.email,purpose:'recover'});const recovered=await x.client.run('recover',{challengeId:challenge.challengeId,code:x.mail.at(-1).code,password:'recovered-isolated-password-2027'});
 assert.equal(recovered.account.id,created.id);assert.equal(recovered.localLicense.canUsePro,false);await x.client.run('ackRecovery');await x.client.run('logout');
 await assert.rejects(x.client.run('login',{email:created.email,password:'isolated-integration-password-2027'}));
 assert.equal((await x.client.run('login',{email:created.email,password:'recovered-isolated-password-2027'})).authenticated,true);assert.equal(x.storage.license,null);assert.equal(x.service.metadata().paymentsEnabled,false);
}));

test('account export traverses the real service and client without storing the file or altering subscription rights',async()=>temporary(async x=>{
 const account=await x.register('export-integration@example.test');(await x.service.grantManualSubscription({email:account.email,requestId:'account-export-integration-01',plan:'monthly',countsForFallback:false,operator:'private operator',reason:'private staff note'}));
 const before=x.storage,file=await x.client.run('export'),data=JSON.parse(file.text);assert.equal(data.account.id,account.id);assert.equal(data.manualSubscriptions.length,1);assert.equal(data.paidPeriods.length,0);assert.equal(data.entitlement.subscription.active,true);assert(!file.text.includes('private staff note'));assert(!file.text.includes(before.session.token));assert.deepEqual(x.storage,before);assert.equal(x.service.metadata().paymentsEnabled,false);
}));

test('Android slash-escaped activation reproduces the real 403 without logging out; corrected bytes activate the same subscription',async()=>temporary(async x=>{
 const account=await x.register('android-canonical@example.test');
 (await x.service.grantManualSubscription({email:account.email,requestId:'android-canonical-regression-01',plan:'monthly',countsForFallback:false,operator:'isolated test',reason:'canonical proof regression'}));
 await x.client.run('logout');assert.equal((await x.client.run('login',{email:account.email,password:'isolated-integration-password-2027'})).authenticated,true);
 x.legacyProof(true);await assert.rejects(x.client.run('activate'),/设备身份签名无效/);assert.equal((await x.client.run('status')).authenticated,true);assert.equal((await x.client.run('account')).account.seatsUsed,0);
 x.restart();assert.equal((await x.client.run('status')).authenticated,true);x.legacyProof(false);assert.equal((await x.client.run('activate')).localLicense.canUsePro,true);assert.equal((await x.client.run('account')).account.seatsUsed,1);assert.equal(x.service.metadata().paymentsEnabled,false);
},{version:'0.4.6-beta.1',releases:[]}));

test('a manually granted Beta subscription activates through real account HTTP and pinned PC proof, expires and revokes without payment',async()=>temporary(async x=>{
 x.settings.version='0.4.6-beta.1';x.restart();const account=await x.register('manual-beta@example.test');
 assert.equal(x.service.metadata().paymentsEnabled,false);await assert.rejects(x.client.run('trial'),/正式版/);
 const input={email:account.email,requestId:'manual-beta-integration-01',plan:'monthly',countsForFallback:false,operator:'isolated operator',reason:'test Beta activation'};
 const grant=(await x.service.grantManualSubscription(input));assert.equal(grant.account.entitlement.fallback.featureVersion,null);
 const activated=await x.client.run('activate');assert.equal(activated.localLicense.canUsePro,true);assert.equal(activated.localLicense.access,'subscription');
 const pc=await x.pc('https');assert.equal((await pc.sync()).canUsePro,true);x.restart();assert.equal((await x.client.run('status')).localLicense.canUsePro,true);
 (await x.service.revokeManualSubscription({email:account.email,grantId:grant.grant.id,operator:'isolated operator',reason:'test revocation'}));
 const revoked=await x.client.run('refresh');assert.equal(revoked.localLicense.canUsePro,false);assert.equal((await pc.sync()).canUsePro,false);
 const next=(await x.service.grantManualSubscription({...input,requestId:'manual-beta-integration-02'}));assert.equal((await x.client.run('activate')).localLicense.canUsePro,true);await pc.sync();
 x.advance(Date.parse(next.grant.endsAt)-Date.parse(next.grant.startsAt)+1);x.offline(true);x.restart();assert.equal((await x.client.run('status')).localLicense.canUsePro,false);assert.equal((await pc.sync()).canUsePro,false);assert.equal(x.service.metadata().paymentsEnabled,false);
},{version:'0.4.6-beta.1',releases:[]}));
