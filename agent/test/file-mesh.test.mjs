import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,readdir,rm,open} from 'node:fs/promises';
import {createHash,randomBytes,sign} from 'node:crypto';
import {createRequire} from 'node:module';
import os from 'node:os';import path from 'node:path';
import {createAgent} from '../server.mjs';
import {createTransfers,CHUNK_SIZE} from '../transfers.mjs';
const require=createRequire(import.meta.url),{Hash}=require('../../web/transfer-core.js');
const sha=b=>createHash('sha256').update(b).digest('hex');
const platform={system:{name:'Test computer',os:'mac'},actions:[],listInstalledApps:async()=>[],getAudio:async()=>({available:false})};
async function eventually(check){for(let i=0;i<300;i++){if(await check())return;await new Promise(r=>setTimeout(r,20));}throw Error('Transfer did not reach expected state');}
async function fleet(fn,options={}){
 const dir=await mkdtemp(path.join(os.tmpdir(),'launchpad-mesh-')),agents=[];
 try{
  for(let i=0;i<3;i++){
   const a=await createAgent({dataDir:path.join(dir,String(i)),receiveDir:path.join(dir,'received-'+i),discovery:false,platform,...(i===0?options:{})});await new Promise(r=>a.server.listen(0,'127.0.0.1',r));a.base='http://127.0.0.1:'+a.server.address().port;
   a.pair=await (await fetch(a.base+'/api/pair',{method:'POST',body:JSON.stringify({code:a.pairCode,name:'Tablet'})})).json();
   a.call=async(route,input)=>{const r=await fetch(a.base+'/api/'+route,{method:input===undefined?'GET':'POST',headers:{Authorization:'Bearer '+a.pair.token,'Content-Type':'application/json'},body:input===undefined?undefined:JSON.stringify(input)});const value=await r.json();if(!r.ok)throw new Error(value.error);return value;};agents.push(a);
  }
  for(const a of agents)await a.call('file-mesh/peers',{peers:agents.filter(b=>b!==a).map(b=>({...b.info(),address:b.base}))});
  await fn(agents,dir);
 }finally{await Promise.all(agents.map(async a=>{a.server.closeAllConnections();await new Promise(r=>a.server.close(r));}));await rm(dir,{recursive:true,force:true});}
}
test('incremental hashing matches SHA-256 across padding boundaries and many chunks',()=>{
 for(const length of [0,1,55,56,63,64,65,127,128,1024*1024+7]){const b=randomBytes(length),h=new Hash();for(let offset=0;offset<b.length;offset+=79)h.update(b.subarray(offset,offset+79));assert.equal(h.digest(),sha(b));assert.equal(h.digest(),sha(b));}
});
test('computer verifies existing chunks after restart and discards only the corrupt suffix',async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'launchpad-resume-'));let t;
 try{const data=path.join(dir,'data'),bytes=randomBytes(CHUNK_SIZE*2+9),hash=sha(bytes),task='a'.repeat(24);t=await createTransfers(data,path.join(dir,'received'));const input={name:'same.bin',size:bytes.length,sha256:hash,deliveryId:task};const up=await t.begin('peer',input);await t.chunk('peer',up.id,{offset:0,data:bytes.subarray(0,CHUNK_SIZE).toString('base64')});await t.chunk('peer',up.id,{offset:CHUNK_SIZE,data:bytes.subarray(CHUNK_SIZE,CHUNK_SIZE*2).toString('base64')});t.close();
 t=await createTransfers(data,path.join(dir,'received'));const resumed=await t.begin('peer',input);assert.equal(resumed.offset,CHUNK_SIZE*2);assert.equal(resumed.prefixSha256,sha(bytes.subarray(0,resumed.offset)));
 const f=await open(path.join(data,'transfers',up.id+'.part'),'r+');await f.write(Buffer.from([bytes[CHUNK_SIZE]^255]),0,1,CHUNK_SIZE);await f.close();const repaired=await t.begin('peer',input);assert.equal(repaired.offset,CHUNK_SIZE);assert.equal(repaired.prefixSha256,sha(bytes.subarray(0,CHUNK_SIZE)));
 const repeat=await t.chunk('peer',up.id,{offset:0,data:bytes.subarray(0,CHUNK_SIZE).toString('base64')});assert.equal(repeat.existed,true);
 for(let offset=CHUNK_SIZE;offset<bytes.length;offset+=CHUNK_SIZE)await t.chunk('peer',up.id,{offset,data:bytes.subarray(offset,offset+CHUNK_SIZE).toString('base64')});await t.finish('peer',up.id,{sha256:hash});t.close();t=await createTransfers(data,path.join(dir,'received'));assert((await t.begin('peer',input)).done);assert.equal((await readdir(path.join(dir,'received'))).length,1);
 }finally{t?.close();await rm(dir,{recursive:true,force:true});}
});
test('a file above 20 MB goes directly to multiple computers without tablet storage',async()=>fleet(async([a,b,c],dir)=>{
 const source=path.join(dir,'large.bin'),bytes=randomBytes(21*1024*1024+3);await writeFile(source,bytes);const [file]=await a.transfers.share([source]);const result=await a.fileMesh.send([file.id],[b.info().id,c.info().id]);await eventually(()=>result.jobs.every(j=>a.fileMesh.list().find(x=>x.id===j.id).state==='done'));
 for(const receiver of [b,c]){const names=await readdir(receiver.transfers.receiveDir);assert.equal(names.length,1);assert.equal(sha(await readFile(path.join(receiver.transfers.receiveDir,names[0]))),sha(bytes));}
 assert.equal((await a.transfers.list('tablet')).files.filter(f=>f.direction==='received').length,0);
}));
test('failed direct transfer resumes through tablet relay, reuses chunks and deduplicates receipts',async()=>{
 let blocked=true,calls=0;
 await fleet(async([a,b],dir)=>{const bytes=randomBytes(CHUNK_SIZE*2+123),source=path.join(dir,'source');await writeFile(source,bytes);const [file]=await a.transfers.share([source]);await a.call('file-mesh/presence',{onlinePeers:[b.info().id]});const {jobs:[job]}=await a.fileMesh.send([file.id],[b.info().id]);await eventually(()=>a.fileMesh.list()[0].state==='waiting-relay');assert.equal(calls,3);
 await a.call('file-mesh/update',{id:job.id,action:'claim'});
 let up=await b.call('file-mesh/relay',{from:a.info().id,op:'begin',input:{taskId:job.id,file}});assert.equal(up.offset,CHUNK_SIZE);assert.equal(up.prefixSha256,sha(bytes.subarray(0,CHUNK_SIZE)));
 for(let offset=up.offset;offset<bytes.length;offset+=CHUNK_SIZE){const chunk=await a.transfers.download(file.id,offset);await b.call('file-mesh/relay',{from:a.info().id,op:'chunk',input:{id:up.id,offset,data:chunk.data}});}
 const receipt=await b.call('file-mesh/relay',{from:a.info().id,op:'finish',input:{id:up.id,sha256:file.sha256}});await a.call('file-mesh/update',{id:job.id,action:'done',offset:bytes.length,receipt});
 up=await b.call('file-mesh/relay',{from:a.info().id,op:'begin',input:{taskId:job.id,file}});assert(up.done);assert.equal((await readdir(b.transfers.receiveDir)).length,1);
 blocked=false;
 },{fileFetch:async(...args)=>{if(String(args[0]).endsWith('/api/file-peer')){calls++;if(blocked&&calls>=3)throw Error('simulated routing failure');}return fetch(...args);}});
});
test('peer signatures, replay protection, identity pinning, and revocation are enforced',async()=>fleet(async([a,b],dir)=>{
 const config=JSON.parse(await readFile(path.join(a.dataDir,'config.json'),'utf8'));
 const message={from:a.info().id,to:b.info().id,nonce:'f'.repeat(24),at:Date.now(),op:'begin',input:{taskId:'b'.repeat(24),file:{name:'empty',size:0,sha256:sha(Buffer.alloc(0))}}};
 const signed={...message,signature:sign('sha256',Buffer.from(JSON.stringify(message)),config.identityKey).toString('base64')};
 const send=payload=>fetch(b.base+'/api/file-peer',{method:'POST',body:JSON.stringify(payload)});
 assert.equal((await send({...signed,signature:'bad'})).status,400);assert.equal((await send(signed)).status,200);assert.equal((await send(signed)).status,400);
 await assert.rejects(b.call('file-mesh/peers',{peers:[{...a.info(),address:'http://example.com'}]}));
 await b.revokeDevice(b.pair.deviceId);const second={...message,nonce:'c'.repeat(24)};assert.equal((await send({...second,signature:sign('sha256',Buffer.from(JSON.stringify(second)),config.identityKey).toString('base64')})).status,400);
}));

test('a bound powered-off computer cannot be selected or queued, even after a cached online result',async()=>fleet(async([a,b],dir)=>{
 const source=path.join(dir,'offline-source');await writeFile(source,'offline guard');const [file]=await a.transfers.share([source]);
 await a.fileMesh.refreshTargets(true);assert.equal(a.fileMesh.targets().find(t=>t.id===b.info().id).online,true);
 b.server.closeAllConnections();await new Promise(r=>b.server.close(r));
 await assert.rejects(a.fileMesh.send([file.id],[b.info().id]),/已离线/);
 assert.equal(a.fileMesh.list().length,0);assert.equal(a.fileMesh.targets().find(t=>t.id===b.info().id).online,false);
}));
test('a bound tablet must have a current foreground heartbeat before receiving files',async()=>fleet(async([a],dir)=>{
 const source=path.join(dir,'tablet-source');await writeFile(source,'explicit receipt');const [file]=await a.transfers.share([source]);
 await assert.rejects(a.fileMesh.send([file.id],[a.pair.deviceId]),/已离线/);assert.equal(a.fileMesh.list().length,0);
 await a.call('file-mesh/presence',{onlinePeers:[]});assert.equal(a.fileMesh.targets().find(t=>t.id===a.pair.deviceId).online,true);
 const {jobs}=await a.fileMesh.send([file.id],[a.pair.deviceId]);assert.equal(jobs[0].state,'waiting-device');assert.notEqual(jobs[0].state,'done');
}));
test('old tablet reports cannot keep a powered-off peer online through jobs polling',async()=>{
 let clock=Date.now(),blocked=false;
 await fleet(async([a,b],dir)=>{await a.fileMesh.refreshTargets(true);blocked=true;await a.call('file-mesh/presence',{onlinePeers:[b.info().id]});await a.fileMesh.refreshTargets(true);assert.equal(a.fileMesh.targets().find(t=>t.id===b.info().id).connection,'relay');
 clock+=11000;await a.call('file-mesh/jobs');await a.fileMesh.refreshTargets(true);assert.equal(a.fileMesh.targets().find(t=>t.id===b.info().id).online,false);assert.equal(a.fileMesh.targets().find(t=>t.id===a.pair.deviceId).online,false);
 const source=path.join(dir,'stale-source');await writeFile(source,'stale heartbeat');const [f]=await a.transfers.share([source]);await assert.rejects(a.fileMesh.send([f.id],[b.info().id]),/已离线/);assert.equal(a.fileMesh.list().length,0);
 },{fileNow:()=>clock,fileFetch:(...args)=>{if(blocked&&String(args[0]).includes('/api/info?'))throw Error('route unavailable');return fetch(...args);}});
});
test('a reused LAN address cannot make a powered-off bound computer appear online',async()=>fleet(async([a,b,c],dir)=>{
 await a.call('file-mesh/peers',{peers:[{...b.info(),address:c.base}]});
 await a.fileMesh.refreshTargets(true);assert.equal(a.fileMesh.targets().find(t=>t.id===b.info().id).online,false);
 const source=path.join(dir,'wrong-host-source');await writeFile(source,'identity guard');const [f]=await a.transfers.share([source]);await assert.rejects(a.fileMesh.send([f.id],[b.info().id]),/已离线/);assert.equal(a.fileMesh.list().length,0);
}));
