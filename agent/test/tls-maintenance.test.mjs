import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { generateKeyPairSync } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { createTlsIdentity } from '../tls-identity.mjs';
import { createTlsMaintenance, TLS_CHECK_INTERVAL, TLS_RETRY_INTERVAL } from '../tls-maintenance.mjs';

const DAY=86400000;
const deferred=()=>{let resolve;const promise=new Promise(done=>resolve=done);return {promise,resolve};};
function clock(){
 let wall=Date.now(),mono=0,next=0;const tasks=new Map();
 return {now:()=>wall,elapsed:()=>mono,tasks,advance(ms){wall+=ms;mono+=Math.max(0,ms);},wall(value){wall=value;},schedule(fn,delay){const id=++next,timer={id,unref(){timer.unreferenced=true;}};tasks.set(id,{fn,delay,timer});return timer;},cancel(timer){tasks.delete(timer?.id);},async fire(){assert.equal(tasks.size,1);const [id,task]=[...tasks][0];tasks.delete(id);await task.fn();}};
}
async function fixture(fn){
 const dataDir=await mkdtemp(path.join(os.tmpdir(),'launchpad-tls-maintenance-')),keys=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),hostId='a'.repeat(24),c=clock(),installs=[];let loads=0,changes=0;
 const args={dataDir,hostId,identityKey:keys.privateKey.export({type:'pkcs8',format:'pem'}),now:c.now},load=()=>{loads++;return createTlsIdentity(args);},initial=await createTlsIdentity(args);
 const manager=createTlsMaintenance({initial,hostId,load,install:options=>installs.push(options),changed:()=>changes++,now:c.now,elapsed:c.elapsed,schedule:c.schedule,cancel:c.cancel});
 try{await fn({dataDir,args,c,initial,manager,installs,load,get loads(){return loads;},get changes(){return changes;}});}finally{await manager.close();await rm(dataDir,{recursive:true,force:true});}
}
test('maintenance starts only with a listener, uses one unref timer and closes idempotently',async()=>fixture(async x=>{
 assert.equal(x.c.tasks.size,0);await x.manager.check();assert.equal(x.loads,0);x.manager.start();x.manager.start();assert.equal(x.c.tasks.size,1);const task=[...x.c.tasks.values()][0];assert.equal(task.delay,TLS_CHECK_INTERVAL);assert.equal(task.timer.unreferenced,true);
 x.c.advance(TLS_CHECK_INTERVAL);await x.manager.check();assert.equal(x.loads,1);assert.equal(x.installs.length,0);assert.equal(x.c.tasks.size,1);task.fn();await Promise.resolve();assert.equal(x.loads,1);assert.equal(x.c.tasks.size,1);await x.manager.close();await x.manager.close();assert.equal(x.c.tasks.size,0);x.manager.observe();assert.equal(x.loads,1);await assert.rejects(x.manager.check(),/关闭/);
}));
test('a delayed timer after sleep renews once, keeps the identity pin and rearms exactly one timer',async()=>fixture(async x=>{
 x.manager.start();x.c.advance(340*DAY);await x.c.fire();await x.manager.check();assert.equal(x.installs.length,1);assert.equal(x.changes,1);assert.equal(x.manager.current.public.identityPin,x.initial.public.identityPin);assert.notEqual(x.manager.current.public.certificate,x.initial.public.certificate);assert.equal(x.c.tasks.size,1);assert.equal(x.manager.status().certificateValid,true);
}));
test('lazy reads repair expiry without a timer firing, and connection churn cannot bypass retry backoff',async()=>fixture(async x=>{
 const filename=path.join(x.dataDir,'tls-certificate.json');x.manager.start();await writeFile(filename,'{retain-broken');x.c.advance(400*DAY);
 for(let i=0;i<50;i++)x.manager.observe();await assert.rejects(x.manager.check());const failedLoads=x.loads;
 assert.equal(x.manager.status().certificateValid,false);assert.match(x.manager.status().renewalError,/更新失败/);assert.equal([...x.c.tasks.values()][0].delay,TLS_RETRY_INTERVAL);for(let i=0;i<50;i++)x.manager.observe();await Promise.resolve();assert.equal(x.loads,failedLoads);assert.equal(await readFile(filename,'utf8'),'{retain-broken');assert.equal(x.installs.length,0);
 await writeFile(filename,JSON.stringify({schema:1,hostId:x.args.hostId,certificate:x.initial.public.certificate}));x.c.advance(TLS_RETRY_INTERVAL);x.manager.observe();await x.manager.check();assert.equal(x.installs.length,1);assert.equal(x.manager.status().renewalError,'');assert.equal(x.manager.status().certificateValid,true);
}));
test('renewal failures retain a usable certificate and clock rollback does not rewrite it',async()=>fixture(async x=>{
 x.manager.start();const filename=path.join(x.dataDir,'tls-certificate.json'),original=await readFile(filename,'utf8');x.c.advance(-DAY);await assert.rejects(x.manager.check(),/系统时间/);assert.equal(await readFile(filename,'utf8'),original);assert.equal(x.installs.length,0);assert.equal(x.manager.status().certificateValid,false);
 x.c.advance(DAY);await x.manager.check();assert.equal(x.manager.status().certificateValid,true);assert.equal(x.manager.status().renewalError,'');
 await writeFile(filename,'{retain');await assert.rejects(x.manager.check());assert.equal(x.manager.status().certificateValid,true);assert.equal(x.manager.current.public.certificate,x.initial.public.certificate);
}));
test('parallel manual checks and reads share one in-flight update',async()=>fixture(async x=>{
 const gate=deferred();let loads=0,installed=0;
 const manager=createTlsMaintenance({initial:x.initial,hostId:x.args.hostId,load:async()=>{loads++;await gate.promise;return x.initial;},install:()=>installed++,now:x.c.now,elapsed:x.c.elapsed,schedule:x.c.schedule,cancel:x.c.cancel});manager.start();
 try{const a=manager.check(),b=manager.check();manager.observe();assert.equal(a,b);await Promise.resolve();assert.equal(loads,1);gate.resolve();await a;assert.equal(installed,0);assert.equal(manager.status().checking,false);}finally{await manager.close();}
}));
test('close waits for in-flight storage work, never installs afterwards and leaves no timer',async()=>fixture(async x=>{
 const entered=deferred(),gate=deferred();let installed=0;
 const manager=createTlsMaintenance({initial:x.initial,hostId:x.args.hostId,load:async()=>{entered.resolve();await gate.promise;return x.load();},install:()=>installed++,now:x.c.now,elapsed:x.c.elapsed,schedule:x.c.schedule,cancel:x.c.cancel});manager.start();x.c.advance(340*DAY);
 const operation=manager.check();await entered.promise;let ended=false;const closing=manager.close().then(()=>ended=true);await Promise.resolve();assert.equal(ended,false);gate.resolve();await Promise.all([operation,closing]);assert.equal(installed,0);assert.equal(x.c.tasks.size,0);assert.equal(manager.current.public.certificate,x.initial.public.certificate);
}));
test('a failed install preserves active metadata; retry installs the already saved certificate',async()=>fixture(async x=>{
 let fail=true,installs=0;const manager=createTlsMaintenance({initial:x.initial,hostId:x.args.hostId,load:x.load,install:()=>{if(fail)throw new Error('context unavailable');installs++;},now:x.c.now,elapsed:x.c.elapsed,schedule:x.c.schedule,cancel:x.c.cancel});manager.start();
 try{x.c.advance(340*DAY);await assert.rejects(manager.check(),/context/);assert.equal(manager.current.public.certificate,x.initial.public.certificate);const saved=JSON.parse(await readFile(path.join(x.dataDir,'tls-certificate.json'),'utf8'));assert.notEqual(saved.certificate,x.initial.public.certificate);fail=false;await manager.check();assert.equal(installs,1);assert.equal(manager.current.public.certificate,saved.certificate);assert.equal(manager.status().renewalError,'');}finally{await manager.close();}
}));
test('a loader cannot replace the active computer identity',async()=>fixture(async x=>{
 const dataDir=path.join(x.dataDir,'foreign');await mkdir(dataDir);const foreign=await createTlsIdentity({...x.args,dataDir,identityKey:generateKeyPairSync('ec',{namedCurve:'prime256v1'}).privateKey.export({type:'pkcs8',format:'pem'})});let installs=0;
 const manager=createTlsMaintenance({initial:x.initial,hostId:x.args.hostId,load:async()=>foreign,install:()=>installs++,now:x.c.now,elapsed:x.c.elapsed,schedule:x.c.schedule,cancel:x.c.cancel});manager.start();try{await assert.rejects(manager.check(),/身份/);assert.equal(installs,0);assert.equal(manager.current.public.identityPin,x.initial.public.identityPin);}finally{await manager.close();}
}));
