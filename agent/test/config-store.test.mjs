import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,readdir,rm,symlink,stat} from 'node:fs/promises';
import {generateKeyPairSync,createHash} from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import {openAgentConfig,validateAgentConfig} from '../config-store.mjs';
import {createAgent} from '../server.mjs';
import {lockDataDirectory} from '../data-directory-lock.mjs';
const keys=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),identityKey=keys.privateKey.export({type:'pkcs8',format:'pem'}),token='a'.repeat(64),tokenHash=createHash('sha256').update(token).digest('hex');
const value=()=>({id:'b'.repeat(24),identityKey,devices:[{id:'c'.repeat(16),name:'Existing tablet',tokenHash,created:'2026-12-01T00:00:00.000Z'}],apps:[{id:'editor',name:'Editor',target:'/fixture/editor',kind:'app'}],futureOptionalField:{retain:true}});
const platform={system:{os:'test',name:'Config fixture'},actions:[],getAudio:async()=>({available:false}),listInstalledApps:async()=>[]};
async function temporary(fn){const dataDir=await mkdtemp(path.join(os.tmpdir(),'launchpad-config-')),agents=[];const start=async extra=>{const agent=await createAgent({dataDir,platform,discovery:false,...extra});agents.push(agent);return agent;};try{await fn({dataDir,filename:path.join(dataDir,'config.json'),start});}finally{await Promise.all(agents.map(agent=>agent.close()));await rm(dataDir,{recursive:true,force:true});}}
test('legacy current-generation data migrates with its exact original checkpoint, identity, pairing and optional fields retained',()=>temporary(async({dataDir,filename,start})=>{
 const original=JSON.stringify(value());await writeFile(filename,original);const agent=await start();assert.equal(agent.info().id,value().id);assert.equal(agent.listDevices()[0].id,value().devices[0].id);assert.equal(agent.info().publicKey.x,keys.publicKey.export({format:'jwk'}).x);
 const saved=JSON.parse(await readFile(filename,'utf8'));assert.equal(saved.identityKey,identityKey);assert.equal(saved.configurationSchema,1);assert.deepEqual(saved.futureOptionalField,{retain:true});
 const directory=path.join(dataDir,'.configuration-checkpoints'),files=await readdir(directory);assert.equal(files.length,1);const backup=JSON.parse(await readFile(path.join(directory,files[0]),'utf8'));assert.equal(backup.configuration,original);assert.equal(backup.sha256,createHash('sha256').update(original).digest('hex'));
 if(process.platform!=='win32'){assert.equal((await stat(directory)).mode&0o777,0o700);assert.equal((await stat(path.join(directory,files[0]))).mode&0o777,0o600);}
 assert(!JSON.stringify(agent.info()).includes('PRIVATE KEY'));await new Promise(done=>agent.server.listen(0,'127.0.0.1',done));const response=await fetch('http://127.0.0.1:'+agent.server.address().port+'/api/status',{headers:{Authorization:'Bearer '+token}});assert.equal(response.status,200);
}));
test('native Windows and Mac launch kinds survive service startup, registration and restart with existing pairings',async()=>{
 for(const [os,kind,target] of [['windows','path',String.raw`C:\Program Files\Editor\Editor.exe`],['windows','aumid','Microsoft.WindowsCalculator_8wekyb3d8bbwe!App'],['mac','path','/Applications/Editor.app']])await temporary(async({filename,start})=>{
  const original={...value(),apps:[{id:'existing-native',name:'Existing native app',kind,target}]};await writeFile(filename,JSON.stringify(original));
  const testPlatform={...platform,system:{os,name:'Native config fixture'},validateCustomApp:async(name,target)=>({id:'registered-native',name,target,kind:'path'})};
  let agent=await start({platform:testPlatform});await new Promise(done=>agent.server.listen(0,'127.0.0.1',done));
  const base='http://127.0.0.1:'+agent.server.address().port+'/api/',headers={Authorization:'Bearer '+token,'Content-Type':'application/json'};
  assert.equal((await fetch(base+'status',{headers})).status,200,'Existing paired token remains valid');
  const catalog=await(await fetch(base+'apps?refresh=1',{headers})).json();assert.equal(catalog.apps[0].kind,kind);assert.equal(catalog.apps[0].path,target);
  const response=await fetch(base+'apps',{method:'POST',headers,body:JSON.stringify({name:'New native app',path:target})});assert.equal(response.status,200,'Native app registration can persist');
  await agent.close();agent=await start({platform:testPlatform});await new Promise(done=>agent.server.listen(0,'127.0.0.1',done));
  assert.equal((await fetch('http://127.0.0.1:'+agent.server.address().port+'/api/status',{headers})).status,200,'Original pairing still works after restart');
  const saved=JSON.parse(await readFile(filename,'utf8'));assert.equal(saved.id,original.id);assert.equal(saved.identityKey,identityKey);assert.deepEqual(saved.devices,original.devices);assert.deepEqual(saved.apps[0],original.apps[0]);assert.equal(saved.apps[1].kind,'path');
 });
});
test('configuration app kinds still reject unknown command types before any write',()=>temporary(async({dataDir,filename})=>{
 for(const kind of ['script','command','',null,false]){
  const original=JSON.stringify({...value(),apps:[{...value().apps[0],kind}]});await writeFile(filename,original);
  await assert.rejects(openAgentConfig({dataDir}),/应用入口记录无效/);assert.equal(await readFile(filename,'utf8'),original);
 }
}));
test('invalid structure, missing/foreign identity and unknown schema stop before modifying original bytes',()=>temporary(async({dataDir,filename})=>{
 const rsa=generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({type:'pkcs8',format:'pem'});
 for(const entry of [null,[],{}, {...value(),id:'bad'},{...value(),identityKey:null},{...value(),identityKey:rsa},{...value(),configurationSchema:2},{...value(),devices:[{id:'x',tokenHash:'bad'}]},{...value(),apps:[{id:'bad',name:'Broken'}]}]){const text=JSON.stringify(entry);await writeFile(filename,text);await assert.rejects(openAgentConfig({dataDir}),/原配置已保留/);assert.equal(await readFile(filename,'utf8'),text);}
 await writeFile(filename,Buffer.from([0x7b,0x22,0x78,0x22,0x3a,0x22,0xff,0x22,0x7d]));const original=await readFile(filename);await assert.rejects(openAgentConfig({dataDir}),SyntaxError);assert.deepEqual(await readFile(filename),original);assert.deepEqual(await readdir(dataDir),['config.json']);
}));
test('a lost main configuration alongside retained state cannot generate a replacement computer identity',()=>temporary(async({dataDir})=>{
 await writeFile(path.join(dataDir,'licenses.json'),'retained-private-data');await assert.rejects(openAgentConfig({dataDir}),/主配置缺失/);assert.deepEqual(await readdir(dataDir),['licenses.json']);
}));
test('random exclusive temporary files never follow an old fixed temporary symlink or replace a configuration symlink',()=>temporary(async({dataDir,filename})=>{
 const outside=path.join(dataDir,'retained.txt');await writeFile(outside,'keep');await symlink(outside,filename+'.tmp');await writeFile(filename,JSON.stringify(value()));const store=await openAgentConfig({dataDir});store.config.configurationSchema=1;await store.save();assert.equal(await readFile(outside,'utf8'),'keep');await rm(filename);await symlink(outside,filename);await assert.rejects(openAgentConfig({dataDir}),/文件类型/);assert.equal(await readFile(outside,'utf8'),'keep');
}));
test('unconfirmed writes stop the queue instead of silently retrying with later in-memory changes',()=>temporary(async({dataDir,filename})=>{
 const original=JSON.stringify(value());await writeFile(filename,original);let attempts=0;const store=await openAgentConfig({dataDir,writeState:async()=>{attempts++;throw new Error('isolated disk-full');}});await assert.rejects(store.save(),/disk-full/);store.config.displayName='Changed later';await assert.rejects(store.save(),/尚未确认/);assert.equal(attempts,1);assert.equal(await readFile(filename,'utf8'),original);
}));
test('an unavailable checkpoint blocks startup and releases directory ownership without modifying the main configuration',()=>temporary(async({dataDir,filename,start})=>{
 const original=JSON.stringify(value());await writeFile(filename,original);await writeFile(path.join(dataDir,'.configuration-checkpoints'),'retained-invalid-path');await assert.rejects(start());assert.equal(await readFile(filename,'utf8'),original);const lock=await lockDataDirectory(dataDir);await lock.release();
}));
test('checkpoint content is deduplicated and corrupt matching records are retained and rejected',()=>temporary(async({dataDir,filename})=>{
 const text=JSON.stringify(value());await writeFile(filename,text);let store=await openAgentConfig({dataDir});await store.checkpoint('1.0.0');await store.checkpoint('1.0.0');const directory=path.join(dataDir,'.configuration-checkpoints'),files=await readdir(directory);assert.equal(files.length,1);await writeFile(path.join(directory,files[0]),'{preserve damaged checkpoint');store=await openAgentConfig({dataDir});await assert.rejects(store.checkpoint('1.1.0'));assert.equal(await readFile(filename,'utf8'),text);assert.equal(await readFile(path.join(directory,files[0]),'utf8'),'{preserve damaged checkpoint');
}));
test('five valid checkpoints are retained without deleting unrelated or damaged records; clock rollback keeps the new checkpoint',()=>temporary(async({dataDir,filename})=>{
 const directory=path.join(dataDir,'.configuration-checkpoints');for(let i=0;i<6;i++){await writeFile(filename,JSON.stringify({...value(),displayName:'Version '+i}));const store=await openAgentConfig({dataDir});await store.checkpoint('1.0.'+i);}
 let files=await readdir(directory);assert.equal(files.length,5);const future=path.join(directory,files[0]),entry=JSON.parse(await readFile(future,'utf8'));entry.createdAt=Date.now()+86400000;await writeFile(future,JSON.stringify(entry));await writeFile(path.join(directory,'keep.txt'),'keep');await writeFile(path.join(directory,'d'.repeat(64)+'.json'),'{damaged');
 await writeFile(filename,JSON.stringify({...value(),displayName:'Latest'}));const store=await openAgentConfig({dataDir});const key=await store.checkpoint('1.1.0');files=await readdir(directory);assert(files.includes(key+'.json'));assert.equal(files.length,7);assert.equal(await readFile(path.join(directory,'keep.txt'),'utf8'),'keep');assert.equal(await readFile(path.join(directory,'d'.repeat(64)+'.json'),'utf8'),'{damaged');
}));
test('future configuration schema fails before TLS policy or identity creation and leaves its lock reusable',()=>temporary(async({dataDir,filename,start})=>{
 const text=JSON.stringify({...value(),configurationSchema:2});await writeFile(filename,text);await assert.rejects(start({version:'1.0.0'}),/格式不兼容/);assert.equal(await readFile(filename,'utf8'),text);assert(!((await readdir(dataDir)).includes('transport-policy.json')));const lock=await lockDataDirectory(dataDir);await lock.release();
}));
test('runtime invalid configuration cannot be persisted and existing trust records are never regenerated',()=>temporary(async({dataDir,filename})=>{
 const text=JSON.stringify(value());await writeFile(filename,text);const store=await openAgentConfig({dataDir});store.config.identityKey='damaged';await assert.rejects(store.save(),/密钥/);assert.equal(await readFile(filename,'utf8'),text);
 const peer=keys.publicKey.export({format:'jwk'});assert.equal(validateAgentConfig({...value(),filePeers:[{id:'other',publicKey:peer,owners:['known']}]}).id,value().id);assert.throws(()=>validateAgentConfig({...value(),filePeers:[{id:'other',publicKey:{...peer,d:'private'},owners:['known']}]}),/互信/);
}));
