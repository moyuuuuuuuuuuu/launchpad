import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import {mkdtemp,readFile,writeFile,readdir,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createAgent} from '../server.mjs';
import {createPinnedHttpsAgent} from '../tls-identity.mjs';

async function fixture(run){
  const dir=await mkdtemp(path.join(os.tmpdir(),'launchpad-policy-api-')),agents=[],clients=[];
  const create=async(options={})=>{const value=await createAgent({dataDir:dir,discovery:false,pairCode:'123456',platform:{system:{name:'Policy fixture',os:'test'},actions:[],getAudio:async()=>({available:false}),listInstalledApps:async()=>[]},...options});agents.push(value);await new Promise(done=>value.server.listen(0,'127.0.0.1',done));return value;};
  const request=(agent,route,body,token)=>{
    const secure=agent.transport.scheme==='https',client=secure?createPinnedHttpsAgent({publicKey:agent.info().publicKey,hostId:agent.info().id}):new http.Agent();clients.push(client);
    return new Promise((done,reject)=>{const outgoing=(secure?https:http).request(`${agent.transport.scheme}://127.0.0.1:${agent.server.address().port}/api/${route}`,{agent:client,method:body===undefined?'GET':'POST',headers:{...(token?{Authorization:'Bearer '+token}:{}),'Content-Type':'application/json'}},response=>{const chunks=[];response.on('data',data=>chunks.push(data));response.once('error',reject);response.once('end',()=>done({status:response.statusCode,body:JSON.parse(Buffer.concat(chunks))}));});outgoing.once('error',reject);outgoing.end(body===undefined?undefined:JSON.stringify(body));});
  };
  try{await run({dir,create,request});}finally{clients.forEach(client=>client.destroy());await Promise.all(agents.map(agent=>agent.close()));await rm(dir,{recursive:true,force:true});}
}
test('a formal build starts HTTPS by default; retained Beta pairings still work across secure startup and restart',async()=>fixture(async({dir,create,request})=>{
  const beta=await create(),paired=(await request(beta,'pair',{code:'123456'})).body;assert.equal(beta.transport.scheme,'http');await beta.close();
  const original=await readFile(path.join(dir,'config.json'),'utf8'),formal=await create({version:'1.0.0'});
  assert.equal(formal.transport.scheme,'https');assert.equal(formal.info().version,'1.0.0');assert.equal(formal.info().transport.policy,'formal');
  assert.equal(await readFile(path.join(dir,'config.json'),'utf8'),original);assert.equal((await request(formal,'status',undefined,paired.token)).status,200);
  assert.deepEqual(formal.info().publicKey,paired.publicKey);await formal.close();
  // Returning to this source Beta cannot undo the remembered requirement.
  const restarted=await create();assert.equal(restarted.transport.scheme,'https');assert.equal(restarted.transport.policy,'remembered');assert.equal((await request(restarted,'status',undefined,paired.token)).status,200);await restarted.close();
  await assert.rejects(create({transport:'http'}),/不能改回/);const restored=await create();assert.equal((await request(restored,'status',undefined,paired.token)).status,200);
}));
test('formal plaintext overrides fail before modifying a data directory',async()=>fixture(async({dir,create})=>{
  await assert.rejects(create({version:'1.0.0',transport:'http'}),/正式版/);assert.deepEqual(await readdir(dir),[]);
}));
test('policy persistence failure prevents identity / credential creation and releases the instance lock for retry',async()=>fixture(async({dir,create})=>{
  await assert.rejects(create({transport:'https',transportPolicyWrite:async()=>{throw new Error('disk full');}}),/无法保存/);
  assert.deepEqual(await readdir(dir),['.launchpad-instance.json']);const retry=await create({transport:'https'});assert.equal(retry.transport.scheme,'https');
}));
test('a damaged policy stops startup, retains configuration and does not leave a directory lock',async()=>fixture(async({dir,create,request})=>{
  const agent=await create({transport:'https'}),paired=(await request(agent,'pair',{code:'123456'})).body;await agent.close();
  const filename=path.join(dir,'transport-policy.json'),saved=await readFile(filename,'utf8'),config=await readFile(path.join(dir,'config.json'),'utf8');await writeFile(filename,'{retain damaged setting');
  for(const transport of [undefined,'https','http'])await assert.rejects(create({transport}),/原文件/);assert.equal(await readFile(filename,'utf8'),'{retain damaged setting');assert.equal(await readFile(path.join(dir,'config.json'),'utf8'),config);
  await writeFile(filename,saved);const restored=await create();assert.equal((await request(restored,'status',undefined,paired.token)).status,200);
}));
