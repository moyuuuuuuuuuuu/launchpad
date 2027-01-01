// Uses temporary issuer/device keys, app/data directories and explicit verified Electron archives.
// Builds are unsigned development evidence, never installers offered to users.
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,readdir,copyFile,symlink,rm,stat} from 'node:fs/promises';
import {spawn,spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {createHash,generateKeyPairSync,sign,randomBytes} from 'node:crypto';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import { signLicense } from '../../agent/test/fixtures/test-issuer.mjs';
import {deviceId,proofBytes} from '../../agent/device-proof.mjs';
import {createPinnedHttpsAgent} from '../../agent/tls-identity.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..'),builderRequire=createRequire(process.env.LAUNCHPAD_BUILDER_PACKAGE||path.join(root,'desktop/package.json')),uiRequire=createRequire(path.join(root,'tests/ui/package.json'));
const {JSDOM}=uiRequire('jsdom'),temporary=await mkdtemp(path.join(os.tmpdir(),'launchpad-packaged-desktop-'));let child,ended,tls,dom;
const run=(command,args,cwd=root)=>{const result=spawnSync(command,args,{cwd,encoding:'utf8',timeout:120000,maxBuffer:16384});if(result.error)throw result.error;assert.equal(result.status,0,result.stderr);return result.stdout;};
const hash=value=>createHash('sha256').update(value).digest('hex');
async function files(directory,relative=''){const result=[];for(const entry of await readdir(directory,{withFileTypes:true})){const name=path.join(relative,entry.name);if(entry.isDirectory())result.push(...await files(path.join(directory,entry.name),name));else result.push(name);}return result;}
async function copyTree(from,to){for(const name of await files(from)){await mkdir(path.dirname(path.join(to,name)),{recursive:true});await copyFile(path.join(from,name),path.join(to,name));}}
async function stop(){tls?.destroy();tls=null;if(!child)return;const target=child,wait=ended;child=null;if(target.exitCode===null&&target.signalCode===null)target.kill('SIGTERM');let timer;try{await Promise.race([wait,new Promise((_,reject)=>{timer=setTimeout(()=>{target.kill('SIGKILL');reject(new Error('Packaged test app failed to stop'));},5000);})]);}finally{clearTimeout(timer);}}
try{
 assert.equal(process.platform,'darwin','This runner uses a Mac-native packaged smoke test');
 const manifest=JSON.parse(await readFile(path.join(root,'desktop/package.json'),'utf8')),version=manifest.devDependencies.electron;
 assert.equal(builderRequire('app-builder-lib/package.json').version,manifest.devDependencies['electron-builder']);
 const checksums=await readFile(process.env.LAUNCHPAD_ELECTRON_CHECKSUMS,'utf8'),archives={mac:process.env.LAUNCHPAD_ELECTRON_MAC_ARCHIVE,win:process.env.LAUNCHPAD_ELECTRON_WINDOWS_ARCHIVE};
 for(const [name,file] of Object.entries(archives)){assert(file,'Explicit Electron archive required: '+name);assert.equal(path.basename(file),`electron-v${version}-${name==='mac'?'darwin-arm64':'win32-x64'}.zip`);const expected=checksums.split('\n').find(line=>line.trim().endsWith(path.basename(file)))?.trim().split(/\s+/)[0];assert.match(expected||'',/^[a-f0-9]{64}$/);assert.equal(hash(await readFile(file)),expected,'Vendor Electron archive checksum: '+name);}
 const project=path.join(temporary,'project'),desktop=path.join(project,'desktop'),agent=path.join(project,'agent'),output=path.join(temporary,'output');await mkdir(desktop,{recursive:true});await mkdir(agent);
 for(const file of manifest.build.files)await copyFile(path.join(root,'desktop',file),path.join(desktop,file));
 await copyTree(path.join(root,'desktop/windows-service'),path.join(desktop,'windows-service'));
 for(const file of (await readdir(path.join(root,'agent'))).filter(name=>name.endsWith('.mjs')||name.endsWith('.ps1')||['focus-mac.js','package.json','license-public-keys.json'].includes(name)))await copyFile(path.join(root,'agent',file),path.join(agent,file));
 await symlink(path.join(root,'agent/node_modules'),path.join(agent,'node_modules'),'dir');await copyTree(path.join(root,'agent/native'),path.join(agent,'native'));await copyTree(path.join(root,'web'),path.join(project,'web'));
 const issuer=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),device=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),computer=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),publicKey=device.publicKey.export({format:'jwk'}),controllerId=deviceId(publicKey),pairedId=randomBytes(8).toString('hex'),token=randomBytes(32).toString('hex'),hostId=randomBytes(12).toString('hex');
 await writeFile(path.join(agent,'license-public-keys.json'),JSON.stringify({'packaged-fixture':issuer.publicKey.export({type:'spki',format:'pem'})}));
 await writeFile(path.join(agent,'config.json'),'TEST-PRIVATE-MUST-NOT-SHIP');await mkdir(path.join(agent,'.configuration-checkpoints'));await writeFile(path.join(agent,'.configuration-checkpoints','private.json'),'TEST-PRIVATE-MUST-NOT-SHIP');
 run('sh',['native/build.sh'],agent);assert.match(run('lipo',['-info',path.join(agent,'native/mac-control')]),/arm64/);
 // Only the disposable package declares a formal version. Source versions and signing stay unchanged.
 manifest.version='1.0.0';manifest.description='Disposable packaged verification; do not distribute';manifest.build.directories.output=output;manifest.build.mac.identity=null;delete manifest.build.mac.sign;
 manifest.build.electronVersion=version;manifest.build.npmRebuild=false;manifest.build.nodeGypRebuild=false;
 await writeFile(path.join(desktop,'package.json'),JSON.stringify(manifest,null,2));
 const {build,Platform,Arch}=builderRequire('app-builder-lib'),asar=builderRequire('@electron/asar');
 console.log('Building isolated unsigned Mac app directory.');await build({projectDir:desktop,publish:'never',targets:Platform.MAC.createTarget(['dir'],Arch.arm64),config:{electronDist:archives.mac}});
 const app=path.join(output,'mac-arm64',manifest.productName+'.app'),resources=path.join(app,'Contents/Resources');
 async function inspect(base){
  const packed=JSON.parse(asar.extractFile(path.join(base,'app.asar'),'package.json').toString());assert.equal(packed.version,'1.0.0');assert.equal(packed.build,undefined);
  for(const file of ['agent/config.json','agent/.configuration-checkpoints/private.json'])await assert.rejects(stat(path.join(base,file)),{code:'ENOENT'});
  for(const file of ['server.mjs','config-store.mjs','tls-identity.mjs','scene-jobs.mjs','focus-mac.js','focus-windows.ps1','audio-windows.ps1','switcher-windows.ps1','tasks-windows.ps1'])assert.equal(await readFile(path.join(base,'agent',file),'utf8'),await readFile(path.join(root,'agent',file),'utf8'));
  for(const file of ['app.js','templates.js','control-layout.css'])assert.equal(await readFile(path.join(base,'web',file),'utf8'),await readFile(path.join(root,'web',file),'utf8'));
 }
 await inspect(resources);
 const profile=path.join(temporary,'profile'),dataDir=path.join(temporary,'data');await mkdir(profile);await mkdir(dataDir);await writeFile(path.join(profile,'desktop-settings.json'),JSON.stringify({keepAvailable:false,autoStart:false}));
 const config={id:hostId,identityKey:computer.privateKey.export({format:'pem',type:'pkcs8'}),devices:[{id:pairedId,name:'Disposable controller',tokenHash:hash(token),controllerId,created:new Date().toISOString()}],apps:[]},original=JSON.stringify(config);await writeFile(path.join(dataDir,'config.json'),original,{mode:0o600});
 const issuedAt=new Date(Date.now()-1000).toISOString(),until=new Date(Date.now()+7*86400000).toISOString(),credential=signLicense({keyId:'packaged-fixture',privateKey:issuer.privateKey,claims:{schema:2,product:'launchpad-pro',licenseId:'packaged-test',subjectId:'packaged-test',deviceId:controllerId,issuedAt,subscriptionUntil:null,trialUntil:until,fallbackFeatureVersion:null,leaseUntil:until,revision:1,deviceStatus:'active',changeReason:'issued'}});
 await writeFile(path.join(dataDir,'licenses.json'),JSON.stringify({schema:1,lastSeenAt:issuedAt,devices:[{deviceId:controllerId,token:credential}]}),{mode:0o600});
 const portServer=net.createServer();await new Promise(done=>portServer.listen(0,'127.0.0.1',done));const port=portServer.address().port;await new Promise(done=>portServer.close(done));
 async function wire(route,method='GET',body,authorization=token){return new Promise((resolve,reject)=>{const request=https.request('https://127.0.0.1:'+port+'/api/'+route,{agent:tls,method,headers:{'Content-Type':'application/json',...(authorization?{Authorization:'Bearer '+authorization}:{})}},response=>{const data=[];response.on('data',chunk=>data.push(chunk));response.on('end',()=>{try{const value=JSON.parse(Buffer.concat(data));if(response.statusCode!==200)throw new Error(value.error||'HTTP '+response.statusCode);resolve(value);}catch(error){reject(error);}});});request.setTimeout(1500,()=>request.destroy(new Error('Packaged API timeout')));request.on('error',reject);request.end(body===undefined?undefined:JSON.stringify(body));});}
 async function start(){
  const env={...process.env,LAUNCHPAD_DATA_DIR:dataDir,LAUNCHPAD_DESKTOP_DATA:profile,LAUNCHPAD_PORT:String(port),LAUNCHPAD_HOST:'127.0.0.1'};delete env.ELECTRON_RUN_AS_NODE;delete env.LAUNCHPAD_TRANSPORT;delete env.LAUNCHPAD_TLS_REPAIR_CLOCK;
  let diagnostics='',spawnError;child=spawn(path.join(app,'Contents/MacOS',manifest.productName),['--hidden'],{env,stdio:['ignore','pipe','pipe']});ended=new Promise(resolve=>{child.once('exit',resolve);child.once('error',error=>{spawnError=error;resolve();});});for(const stream of [child.stdout,child.stderr])stream.on('data',part=>{diagnostics=(diagnostics+part).slice(-4096);});
  tls=createPinnedHttpsAgent({publicKey:computer.publicKey.export({format:'jwk'}),hostId});const deadline=Date.now()+20000;
  while(Date.now()<deadline){if(spawnError)throw spawnError;if(child.exitCode!==null||child.signalCode!==null)throw new Error('Packaged test app exited: '+diagnostics);try{return await wire('info','GET',undefined,'');}catch{await new Promise(done=>setTimeout(done,100));}}
  throw new Error('Packaged test service was not ready: '+diagnostics);
 }
 const first=await start();assert.equal(first.version,'1.0.0');assert.equal(first.id,hostId);assert.equal(first.transport.scheme,'https');assert.equal(first.transport.policy,'formal');assert.equal((await wire('license')).canUsePro,false);
 dom=new JSDOM('',{url:'https://launchpad.local',runScripts:'outside-only'});dom.window.TextEncoder=TextEncoder;for(const file of ['transfer-core.js','license-transport.js'])dom.window.eval(await readFile(path.join(resources,'web',file),'utf8'));
 const target={id:hostId,address:'https://127.0.0.1:'+port,token,deviceId:pairedId,publicKey:computer.publicKey.export({format:'jwk'})},signature=value=>sign('sha256',proofBytes(value),{key:device.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
 const transport=dom.window.createLaunchpadProTransport({rawApi:(route,method,body)=>wire(route,method,body),licenseIdentity:async(operation,input)=>operation==='public'?{deviceId:controllerId,publicKey}:{signature:signature(input)},isDemo:()=>false,isSuspended:()=>false,connectionFor:()=>target});
 const api=(route,method='GET',body)=>transport.request(route,method,body,target);assert.equal((await api('license')).canUsePro,true);
 const {job}=await api('scene-jobs','POST',{jobId:randomBytes(16).toString('hex'),requestId:randomBytes(16).toString('hex'),scene:{id:'wait-only',name:'No OS action',steps:[{hostId,type:'wait',value:60}]}});assert.equal((await api('scene-jobs/'+job.id,'POST',{action:'stop'})).job.status,'stopped');
 await stop();const second=await start();assert.equal(second.id,hostId);assert.deepEqual(second.publicKey,first.publicKey);assert.equal((await wire('scene-jobs')).jobs[0].status,'stopped');await stop();
 const checkpointNames=await readdir(path.join(dataDir,'.configuration-checkpoints')),checkpoints=await Promise.all(checkpointNames.map(name=>readFile(path.join(dataDir,'.configuration-checkpoints',name),'utf8').then(JSON.parse)));assert(checkpoints.some(record=>record.configuration===original));assert.equal(JSON.parse(await readFile(path.join(dataDir,'config.json'),'utf8')).identityKey,config.identityKey);
 console.log('Packaged Mac HTTPS, signed Pro request, wait-only task stop, restart identity and original configuration checkpoint passed.');
 console.log('Building isolated unsigned Windows x64 NSIS installer.');await build({projectDir:desktop,publish:'never',targets:Platform.WINDOWS.createTarget(['nsis'],Arch.x64),config:{electronDist:archives.win}});
 await inspect(path.join(output,'win-unpacked/resources'));const installers=(await readdir(output)).filter(file=>file.endsWith('.exe'));assert.equal(installers.length,1);assert((await stat(path.join(output,installers[0]))).size>1000000);
 console.log('Windows x64 NSIS build and packaged-resource inspection passed. Windows execution, signing and actual upgrade remain unverified.');
}finally{try{await stop();}finally{dom?.window.close();await rm(temporary,{recursive:true,force:true});}}
