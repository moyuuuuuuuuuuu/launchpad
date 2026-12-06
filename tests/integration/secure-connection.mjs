import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import {createAgent} from '../../agent/server.mjs';
import {createPinnedHttpsAgent} from '../../agent/tls-identity.mjs';
const C=createRequire(import.meta.url)('../../web/secure-connection.js');
async function fixture(fn){
 const root=await mkdtemp(path.join(os.tmpdir(),'launchpad-secure-client-')),agents=[],clients=[],launches=[];
 const platform={system:{name:'TLS fixture',os:'mac'},actions:['lock'],listInstalledApps:async()=>[{id:'editor',name:'Editor',target:'/fixture/editor',kind:'app'}],launchApp:async app=>{launches.push(app.id);return {mode:"activated"};},getAudio:async()=>({available:false}),metrics:async()=>({})};
 async function start(transport){const agent=await createAgent({dataDir:root,receiveDir:path.join(root,'received'),platform,discovery:false,pairCode:'123456',transport});agents.push(agent);await new Promise(done=>agent.server.listen(0,'127.0.0.1',done));return {agent,address:transport+'://127.0.0.1:'+agent.server.address().port};}
 try{await fn({root,start,clients,launches});}finally{clients.forEach(x=>x.destroy());for(const agent of agents)await agent.close();await rm(root,{recursive:true,force:true});}
}
test('the actual agent accepts the old pairing after persisted HTTPS migration; reload and address discovery cannot downgrade it',async()=>fixture(async x=>{
 const old=await x.start('http'),paired=await (await fetch(old.address+'/api/pair',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code:'123456',name:'Fixture tablet'})})).json();assert(paired.token);await old.agent.close();
 const secure=await x.start('https'),peers=[{...paired,address:old.address,apps:[]}],events=[],filename=path.join(x.root,'client-test-state.json');
 const context={devices:()=>peers,deviceById:id=>peers.find(p=>p.id===id),canPin:()=>true,isSuspended:()=>false,
  persist:async(peer,address)=>{events.push('persist');peer.httpsRequired=true;peer.address=address;await writeFile(filename,JSON.stringify(peers));},
  send:async input=>{
   assert(input.binding,'HTTPS must carry the previously paired identity');events.push({endpoint:input.endpoint,token:input.token,method:input.method});
   const agent=createPinnedHttpsAgent({certificate:secure.agent.transport.certificate,publicKey:input.binding.publicKey,hostId:input.binding.id});x.clients.push(agent);
   return new Promise((resolve,reject)=>{const req=https.request(input.address+'/api/'+input.endpoint,{agent,method:input.method,headers:{...(input.token?{Authorization:'Bearer '+input.token}:{}),...(input.payload?{'Content-Type':'application/json'}:{})}},res=>{const chunks=[];res.on('data',part=>chunks.push(part));res.on('end',()=>{try{const value=JSON.parse(Buffer.concat(chunks));if(res.statusCode>=400)reject(new Error(value.error));else resolve(value);}catch(error){reject(error);}});});req.on('error',reject);req.end(input.payload===undefined?undefined:JSON.stringify(input.payload));});
  }};
 const client=C.create(context),peer=peers[0];await client.request({address:secure.address,endpoint:'launch',method:'POST',payload:{appId:'editor'},token:peer.token,peer});
 assert.deepEqual(x.launches,['editor']);assert.deepEqual(events.map(x=>typeof x==='string'?x:x.endpoint),['info','persist','launch']);assert.equal(events[0].token,'');assert.equal(events[2].token,paired.token);
 const saved=JSON.parse(await readFile(filename,'utf8'));assert.equal(saved[0].httpsRequired,true);assert.equal(saved[0].token,paired.token);assert.deepEqual(saved[0].publicKey,paired.publicKey);
 peers.splice(0,peers.length,...saved);const restarted=C.create(context),before=events.length;
 await assert.rejects(restarted.request({address:old.address,endpoint:'launch',method:'POST',payload:{appId:'editor'},token:paired.token,peer:peers[0]}),/HTTP/);assert.equal(events.length,before);assert.deepEqual(x.launches,['editor']);
 const status=await restarted.request({address:secure.address,endpoint:'status',token:paired.token,peer:peers[0]});assert.equal(status.id,paired.id);assert.equal(status.transport.scheme,'https');
}));
