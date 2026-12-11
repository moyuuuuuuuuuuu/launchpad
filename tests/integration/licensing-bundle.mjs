import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,copyFile,rm,symlink,chmod} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {generateKeyPairSync,randomBytes,createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {gunzipSync} from 'node:zlib';
import {createServer} from 'node:net';
import {spawn,spawnSync} from 'node:child_process';
import {packageLicensingService} from '../../tools/package-licensing-service.mjs';
import {LICENSING_SOURCE_FILES,bundleFiles,verifyLicensingBundle} from '../../licensing-service/bundle-integrity.mjs';
import {inspectServiceDeployment} from '../../licensing-service/preflight.mjs';
import {initialiseDevelopmentProfile} from '../../deploy/licensing/init-development.mjs';
import {prepareNasDeployment,nasProbeSource} from '../../tools/prepare-nas-deployment.mjs';
import {createServer as createHttpServer} from 'node:http';

const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
async function temporary(work){const root=await mkdtemp(path.join(os.tmpdir(),'launchpad-licensing-bundle-'));try{await work(root);}finally{await rm(root,{recursive:true,force:true});}}
async function fixtureSource(directory){await mkdir(directory);for(const name of [...LICENSING_SOURCE_FILES,'licensing-service/package.json']){await mkdir(path.dirname(path.join(directory,name)),{recursive:true});await copyFile(path.join(repo,name),path.join(directory,name));}}
async function freePort(){const server=createServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port;await new Promise(resolve=>server.close(resolve));return port;}
async function profile(root,extra={}){
 const signing=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),pepper=randomBytes(32).toString('base64url'),port=await freePort();
 await writeFile(path.join(root,'issuer.pem'),signing.privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o400});await writeFile(path.join(root,'pepper'),pepper,{mode:0o400});
 await writeFile(path.join(root,'releases.json'),JSON.stringify([{version:'1.0.0',channel:'stable',releasedAt:'2020-01-01T00:00:00.000Z'}]));
 const config={mode:'development',issuer:'https://stage.example.test',host:'127.0.0.1',port,trustProxy:true,dataDir:'./data',keyId:'bundle-fixture',privateKeyFile:'./issuer.pem',authPepperFile:'./pepper',releasesFile:'./releases.json',...extra},filename=path.join(root,'service.json');
 await writeFile(filename,JSON.stringify(config),{mode:0o600});return {signing,pepper,port,config,filename};
}
async function start(bundle,filename){
 const child=spawn(process.execPath,[path.join(bundle,'start.mjs')],{env:{...process.env,LAUNCHPAD_LICENSE_CONFIG:filename},stdio:['ignore','pipe','pipe']});
 const exited=new Promise(resolve=>child.once('exit',(code,signal)=>resolve({code,signal})));let output='';child.stderr.on('data',()=>{});
 try{await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Packaged service did not start')),10000);child.once('error',error=>{clearTimeout(timer);reject(error);});child.once('exit',()=>{clearTimeout(timer);reject(new Error('Packaged service exited before readiness'));});child.stdout.on('data',chunk=>{output+=chunk.toString();if(output.includes('授权服务已启动')){clearTimeout(timer);resolve();}});});}
 catch(error){child.kill('SIGKILL');await exited;throw error;}
 return {child,async stop(){if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM');const status=await Promise.race([exited,new Promise((_,reject)=>{const timer=setTimeout(()=>{child.kill('SIGKILL');reject(new Error('Packaged service did not stop'));},5000);timer.unref();})]);assert.equal(status.code,0);}};
}

test('packaging uses an exact file set and excludes private, runtime and unreviewed source files',async()=>temporary(async root=>{
 const source=path.join(root,'source');await fixtureSource(source);
 for(const name of ['.env','licensing-service/config.json','licensing-service/private/key.pem','licensing-service/extra-private.mjs','agent/config.json','web/private.json']){await mkdir(path.dirname(path.join(source,name)),{recursive:true});await writeFile(path.join(source,name),'NEVER_PACKAGE_PRIVATE_FIXTURE');}
 const output=path.join(root,'bundle'),report=await packageLicensingService({sourceRoot:source,output});assert.equal(report.product,'launchpad-licensing-service');
 for(const name of await bundleFiles(output))assert(!(await readFile(path.join(output,name),'utf8')).includes('NEVER_PACKAGE_PRIVATE_FIXTURE'));
 assert.equal(JSON.parse(await readFile(path.join(output,'package.json'),'utf8')).type,'commonjs');assert(!(await bundleFiles(output)).some(name=>name.includes('node_modules')||name.includes('/test/')));
 await assert.rejects(packageLicensingService({sourceRoot:source,output}),{code:'EEXIST'});assert.deepEqual(await verifyLicensingBundle(output),report);
}));

test('changed files, extra files and symbolic source inputs are rejected',async()=>temporary(async root=>{
 const source=path.join(root,'source');await fixtureSource(source);const output=path.join(root,'bundle');await packageLicensingService({sourceRoot:source,output});
 const target=path.join(output,'web/license-core.js'),original=await readFile(target);await writeFile(target,Buffer.concat([original,Buffer.from('\nchanged')]));await assert.rejects(verifyLicensingBundle(output));await writeFile(target,original);
 await writeFile(path.join(output,'config-private.json'),'private fixture');await assert.rejects(verifyLicensingBundle(output));await rm(path.join(output,'config-private.json'));await verifyLicensingBundle(output);
 await rm(path.join(source,'agent/device-proof.mjs'));await symlink(path.join(repo,'agent/device-proof.mjs'),path.join(source,'agent/device-proof.mjs'));
 await assert.rejects(packageLicensingService({sourceRoot:source,output:path.join(root,'rejected')}));
}));

test('deployment inspection is read-only, redacts secrets and rejects incomplete production settings',async()=>temporary(async root=>{
 const data=await profile(root),checked=await inspectServiceDeployment(data.filename);assert.equal(checked.ok,true);assert.equal(checked.database.exists,false);assert.equal(checked.commercialReady,false);assert.equal(checked.paymentsEnabled,false);
 const forced=await inspectServiceDeployment(data.filename,{requireProduction:true});assert.equal(forced.ok,false);assert(forced.issues.some(issue=>issue.code==='PRODUCTION_MODE'));
 const text=JSON.stringify(forced);assert(!text.includes(data.pepper));assert(!text.includes('BEGIN PRIVATE KEY'));assert(!text.includes(root));
 await chmod(path.join(root,'pepper'),0o644);assert.equal((await inspectServiceDeployment(data.filename)).ok,false);await chmod(path.join(root,'pepper'),0o400);
 await writeFile(data.filename,JSON.stringify({...data.config,mode:'production',issuer:'https://license.example.invalid'}));const production=await inspectServiceDeployment(data.filename);assert.equal(production.ok,false);assert(production.issues.some(issue=>issue.code==='ISSUER_PLACEHOLDER'));
}));

test('a standalone bundle resumes a receipt, serves the bound API, stops cleanly and restores its original account',async()=>temporary(async root=>{
 const bundle=path.join(root,'bundle');await packageLicensingService({output:bundle});const data=await profile(root),mail=[];
 const {createLicensingService}=await import(pathToFileURL(path.join(bundle,'licensing-service/service.mjs')));
 const service=await createLicensingService({dataDir:path.join(root,'data'),privateKey:data.signing.privateKey,keyId:'bundle-fixture',authPepper:data.pepper,issuer:data.config.issuer,releases:JSON.parse(await readFile(path.join(root,'releases.json'),'utf8')),deliverCode:async value=>mail.push(value),paymentWorker:false});
 const code=await service.requestCode({email:'bundle-fixture@example.test',purpose:'register'}),created=await service.register({challengeId:code.challengeId,code:mail[0].code,password:'isolated-bundle-password-2026'});
 const now=new Date().toISOString(),order=service.preparePurchaseOrder({accountId:created.account.id,provider:'bundle-fixture',requestId:'order',plan:'annual',priceId:'fixture-annual',amountFen:6900,currency:'CNY',expiresAt:new Date(Date.now()+600000).toISOString()});
 const notice=service.acceptVerifiedPaymentNotification({type:'paid',provider:order.provider,merchantOrderId:order.merchantOrderId,eventId:'paid',transactionId:'transaction',amountFen:6900,currency:'CNY',paidAt:now});await service.close();
 let app=await start(bundle,data.filename);
 const request=async(route,token)=>{const response=await fetch('http://127.0.0.1:'+data.port+route,{headers:{Host:'stage.example.test','X-Forwarded-For':'203.0.113.8',...(token?{Authorization:'Bearer '+token}:{})}});const value=await response.json();assert.equal(response.status,200,JSON.stringify(value));return value;};
 try{assert.equal((await request('/healthz')).ok,true);assert.equal((await request('/v1/metadata')).paymentsEnabled,false);const account=await request('/v1/account',created.session.token);assert.equal(account.id,created.account.id);assert.equal(account.entitlement.access,'subscription');}
 finally{await app.stop();}
 const operations=path.join(bundle,'licensing-service/operations.mjs'),backup=path.join(root,'snapshot.sqlite'),restored=path.join(root,'restored');
 for(const args of [['backup',path.join(root,'data'),backup],['restore',backup,restored]]){const result=spawnSync(process.execPath,[operations,...args],{encoding:'utf8'});assert.equal(result.status,0,result.stderr);}
 for(const filename of [path.join(root,'data/licensing.sqlite'),backup,path.join(restored,'licensing.sqlite')]){const db=new DatabaseSync(filename,{readOnly:true});try{assert.equal(db.prepare('SELECT COUNT(*) n FROM sessions WHERE hash=?').get(createHash('sha256').update(created.session.token).digest('hex')).n,1,'Session survives backup and restore');}finally{db.close();}}
 const second=path.join(root,'restored-service.json');await writeFile(second,JSON.stringify({...data.config,dataDir:restored}),{mode:0o600});app=await start(bundle,second);
 try{assert.equal((await request('/v1/account',created.session.token)).id,created.account.id);const report=spawnSync(process.execPath,[operations,'notifications',restored,'--state','applied'],{encoding:'utf8'});assert.equal(report.status,0,report.stderr);const item=JSON.parse(report.stdout).items.find(value=>value.id===notice.notification.id);assert.equal(item.attempts,1);}
 finally{await app.stop();}
}));

test('development bootstrap is explicit, preserves credentials and refuses partial or production profiles',async()=>temporary(async root=>{
 const directory=path.join(root,'development');await mkdir(directory,{mode:0o700});const issuer='https://stage.example.test';
 assert.equal((await initialiseDevelopmentProfile(directory,issuer)).created,true);const original=await readFile(path.join(directory,'issuer.pem'));
 assert.equal((await initialiseDevelopmentProfile(directory,issuer)).created,false);assert.deepEqual(await readFile(path.join(directory,'issuer.pem')),original);
 const rawConfig=await readFile(path.join(directory,'service.json'));await writeFile(path.join(directory,'service.before-mail-1b694a3f.json'),rawConfig,{mode:0o400});await writeFile(path.join(directory,'mail-token'),'A'.repeat(43),{mode:0o400});await chmod(path.join(directory,'service.json'),0o600);await writeFile(path.join(directory,'service.json'),JSON.stringify({...JSON.parse(rawConfig),mail:{protocol:'project-mail',endpoint:'https://mail.example.test/v1/send',tokenFile:'./mail-token'}}));await chmod(path.join(directory,'service.json'),0o400);assert.equal((await initialiseDevelopmentProfile(directory,issuer)).created,false);assert.deepEqual(await readFile(path.join(directory,'issuer.pem')),original);
 const prelaunchConfig={...JSON.parse(await readFile(path.join(directory,'service.json'),'utf8')),keyId:'launchpad-prelaunch-20261206',privateKeyFile:'./prelaunch-issuer.pem'};await writeFile(path.join(directory,'prelaunch-issuer.pem'),original,{mode:0o400});await chmod(path.join(directory,'service.json'),0o600);await writeFile(path.join(directory,'service.json'),JSON.stringify(prelaunchConfig));await chmod(path.join(directory,'service.json'),0o400);await assert.rejects(initialiseDevelopmentProfile(directory,issuer),/differ/);await chmod(path.join(directory,'prelaunch-issuer.pem'),0o600);await writeFile(path.join(directory,'prelaunch-issuer.pem'),generateKeyPairSync('ec',{namedCurve:'prime256v1'}).privateKey.export({type:'pkcs8',format:'pem'}));await chmod(path.join(directory,'prelaunch-issuer.pem'),0o400);assert.equal((await initialiseDevelopmentProfile(directory,issuer)).created,false);assert.deepEqual(await readFile(path.join(directory,'issuer.pem')),original);
 await assert.rejects(initialiseDevelopmentProfile(directory,'https://other.example.test'));assert.deepEqual(await readFile(path.join(directory,'issuer.pem')),original);
 await chmod(path.join(directory,'service.json'),0o600);const config=JSON.parse(await readFile(path.join(directory,'service.json'),'utf8'));await writeFile(path.join(directory,'service.json'),JSON.stringify({...config,mode:'production'}));await assert.rejects(initialiseDevelopmentProfile(directory,issuer));
 await rm(path.join(directory,'auth-pepper'));await assert.rejects(initialiseDevelopmentProfile(directory,issuer));assert.deepEqual(await readFile(path.join(directory,'issuer.pem')),original);
}));

test('NAS handoff transfers the exact verified archive and keeps the service private',async()=>temporary(async root=>{
 const output=path.join(root,'kit'),report=await prepareNasDeployment(output),script=await readFile(path.join(output,'komodo-predeploy.sh'),'utf8');
 const encoded=script.match(/printf '%s' '([A-Za-z0-9+/=]+)' \| base64 -d/);assert(encoded,'Archive is explicitly embedded');const bytes=Buffer.from(encoded[1],'base64');assert.equal(createHash('sha256').update(bytes).digest('hex'),report.archiveSha256);
 assert.deepEqual(await readFile(path.join(output,'bundle.tar.gz')),bytes);
 const listed=spawnSync('/usr/bin/tar',['-tzf','-'],{input:bytes,encoding:'utf8'});assert.equal(listed.status,0,listed.stderr);assert.deepEqual(listed.stdout.trim().split('\n').filter(name=>!name.endsWith('/')).map(name=>name.replace(/^\.\//,'')).sort(),await bundleFiles(path.join(output,'bundle')));
 // macOS tar can hide AppleDouble entries when listing; check raw headers as Linux extraction will see them.
 const raw=gunzipSync(bytes),names=[];for(let offset=0;offset+512<=raw.length;){const header=raw.subarray(offset,offset+512),name=header.subarray(0,100).toString().split('\0')[0];if(!name)break;const size=parseInt(header.subarray(124,136).toString().replace(/\0/g,'').trim()||'0',8),type=String.fromCharCode(header[156]);assert(!name.split('/').some(part=>part.startsWith('._')),'AppleDouble metadata must not enter a Linux bundle');if(type==='0'||type==='\0')names.push(name.replace(/^\.\//,''));offset+=512+Math.ceil(size/512)*512;}
 assert.deepEqual(names.sort(),await bundleFiles(path.join(output,'bundle')));
 for(const name of ['komodo-predeploy.sh','komodo-postdeploy.sh'])assert.equal(spawnSync('/bin/sh',['-n',path.join(output,name)]).status,0);
 const compose=await readFile(path.join(output,'compose.yaml'),'utf8');assert(compose.includes('"127.0.0.1:18096:8080"'));assert(compose.includes(report.image));assert(!compose.includes('${'));assert(!compose.includes('/var/run/docker.sock'));assert(!compose.includes('network_mode: host'));
 await assert.rejects(prepareNasDeployment(output),{code:'EEXIST'});
 await assert.rejects(prepareNasDeployment(path.join(root,'unsafe'),{registryMirror:'example.test/$(unsafe)'}));
 const mirrored=await prepareNasDeployment(path.join(root,'mirror'),{registryMirror:'public.ecr.aws/docker',emailConfigured:true});assert(mirrored.bases.node.startsWith('public.ecr.aws/docker/library/node@sha256:'));assert.equal(mirrored.manifestSha256,report.manifestSha256);assert.match(await readFile(path.join(root,'mirror/komodo-postdeploy.sh'),'utf8'),/assert.equal\(metadata.emailConfigured,true\)/);assert.match(await readFile(path.join(root,'mirror/komodo-staging-recovery.sh'),'utf8'),/assert.equal\(metadata.emailConfigured,true\)/);
 const downloaded=await prepareNasDeployment(path.join(root,'download'),{archiveUrl:'https://artifacts.example.test/commit/bundle.tar.gz'}),downloadScript=await readFile(path.join(root,'download/komodo-predeploy.sh'),'utf8');
 assert.equal(downloaded.manifestSha256,report.manifestSha256);assert(downloadScript.length<32768);assert(!downloadScript.includes('base64 -d'));assert(downloadScript.includes(downloaded.archiveSha256));
 assert.equal(createHash('sha256').update(await readFile(path.join(root,'download/bundle.tar.gz'))).digest('hex'),downloaded.archiveSha256);assert.equal(spawnSync('/bin/sh',['-n',path.join(root,'download/komodo-predeploy.sh')]).status,0);
 for(const archiveUrl of ['http://artifacts.example.test/bundle.tar.gz','https://user:password@artifacts.example.test/bundle.tar.gz',"https://artifacts.example.test/';touch /tmp/no",'https://artifacts.example.test/bundle.tar.gz?token=secret','https://artifacts.example.test/bundle.tar.gz#fragment'])await assert.rejects(prepareNasDeployment(path.join(root,'unsafe-url'),{archiveUrl}));
}));

test('the real deployment probe checks public Host and refuses unintended email, payment or release enablement',async()=>{
 const hosts=[];let enabled='none';const server=createHttpServer((request,response)=>{
  hosts.push(request.headers.host);response.setHeader('Content-Type','application/json');
  if(request.headers.host!=='launchpad-api.moyuu.ink'){response.writeHead(421).end('{}');return;}
  if(request.headers.origin){response.writeHead(403).end('{}');return;}
  if(request.url==='/healthz'){response.end('{"ok":true}');return;}
  if(request.url==='/v1/metadata'){response.end(JSON.stringify({issuer:'https://launchpad-api.moyuu.ink',seatLimit:3,trialDays:7,emailConfigured:enabled==='email',paymentsEnabled:enabled==='payment',accountExportSupported:enabled!=='export'}));return;}
  if(request.url==='/v1/releases'){response.end(JSON.stringify(enabled==='release'?{configured:true,catalog:'fixture'}:{configured:false,catalog:null}));return;}
  response.writeHead(['/v1/account','/v1/account/export'].includes(request.url)?401:404).end('{}');
 });await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{
  const probe=async(emailConfigured=false)=>{const child=spawn(process.execPath,['--input-type=module','-e',nasProbeSource(server.address().port,{emailConfigured})],{env:{...process.env,LAUNCHPAD_PROBE_BINDINGS:JSON.stringify({'8080/tcp':[{HostIp:'127.0.0.1',HostPort:'18096'}]})},stdio:['ignore','pipe','pipe']});let stdout='',stderr='';child.stdout.on('data',chunk=>stdout+=chunk);child.stderr.on('data',chunk=>stderr+=chunk);const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});return {code,stdout,stderr};};
  const good=await probe();assert.equal(good.code,0,good.stderr);assert.equal(JSON.parse(good.stdout).proxy,true);assert.equal(hosts.length,7);assert(hosts.every(value=>value==='launchpad-api.moyuu.ink'));
  for(enabled of ['email','payment','release','export']){const rejected=await probe();assert.equal(rejected.code,1);assert.equal(rejected.stdout,'');assert.match(rejected.stderr,enabled==='release'?/release-catalog/:/metadata/);}
  enabled='email';const mail=await probe(true);assert.equal(mail.code,0,mail.stderr);assert.equal(JSON.parse(mail.stdout).emailConfigured,true);
  enabled='none';assert.equal((await probe(true)).code,1);assert.throws(()=>nasProbeSource(8080,{emailConfigured:'true'}));
 }finally{await new Promise(resolve=>server.close(resolve));}
});
