import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {createHash,X509Certificate} from 'node:crypto';
import https from 'node:https';
import tls from 'node:tls';
import net from 'node:net';
import path from 'node:path';
import os from 'node:os';
import {createAgent} from '../server.mjs';
import {createPinnedHttpsAgent} from '../tls-identity.mjs';
import {lockDataDirectory} from '../data-directory-lock.mjs';
const DAY=86400000,hash=value=>createHash('sha256').update(value).digest('hex');
async function fixture(fn){
 const dataDir=await mkdtemp(path.join(os.tmpdir(),'launchpad-live-tls-')),agents=[],clients=[],timers=new Set(),launches=[];let wall=Date.now()-340*DAY,mono=0;
 const clock={schedule(fn,delay){const timer={fn,delay,unref(){}};timers.add(timer);return timer;},cancel(timer){timers.delete(timer);},elapsed:()=>mono};
 const platform={system:{name:'Live TLS fixture',os:'test'},actions:[],getAudio:async()=>({available:false}),listInstalledApps:async()=>[{id:'editor',name:'Editor',target:'/fixture/editor'}],launchApp:async app=>{launches.push(app.id);return {mode:'activated'};}};
 async function create(extra={}){const agent=await createAgent({dataDir,receiveDir:path.join(dataDir,'received'),transport:'https',discovery:false,platform,pairCode:'123456',tlsNow:()=>wall,tlsClock:clock,...extra});agents.push(agent);return agent;}
 const client=agent=>{const value=createPinnedHttpsAgent({certificate:agent.transport.certificate,publicKey:agent.info().publicKey,hostId:agent.info().id});clients.push(value);return value;};
 try{await fn({dataDir,create,client,timers,launches,advance:ms=>{wall+=ms;mono+=Math.max(0,ms);}});}finally{clients.forEach(x=>x.destroy());for(const agent of agents)await agent.close();await rm(dataDir,{recursive:true,force:true});}
}
const listen=agent=>new Promise(done=>agent.server.listen(0,'127.0.0.1',done));
function request(agent,client,endpoint,{method='GET',token,body}={}){return new Promise((resolve,reject)=>{
 const req=https.request('https://127.0.0.1:'+agent.server.address().port+'/api/'+endpoint,{agent:client,method,headers:{...(token?{Authorization:'Bearer '+token}:{}),...(body?{'Content-Type':'application/json'}:{})}},res=>{const chunks=[],socket=req.socket;res.on('data',x=>chunks.push(x));res.on('end',()=>{try{resolve({status:res.statusCode,body:JSON.parse(Buffer.concat(chunks)),socket});}catch(error){reject(error);}});});req.on('error',reject);req.end(body?JSON.stringify(body):undefined);
});}
const pair=(agent,client)=>request(agent,client,'pair',{method:'POST',body:{code:'123456'}});
function session(agent,certificate,previous){return new Promise((resolve,reject)=>{
 const socket=tls.connect({host:'127.0.0.1',port:agent.server.address().port,servername:'launchpad-'+agent.info().id+'.local',ca:certificate,minVersion:'TLSv1.2',maxVersion:'TLSv1.2',session:previous},()=>{const result={session:socket.getSession(),resumed:socket.isSessionReused(),fingerprint:socket.getPeerCertificate().fingerprint256};socket.end();resolve(result);});socket.once('error',reject);
});}
test('live renewal keeps the same port, identity, token and active TLS connection; future connections see the new certificate',async()=>fixture(async x=>{
 const agent=await x.create();await listen(agent);assert.equal(x.timers.size,1);const client=x.client(agent),first=await pair(agent,client),original=agent.transport,port=agent.server.address().port,tickets=hash(agent.server.getTicketKeys()),config=JSON.parse(await readFile(path.join(x.dataDir,'config.json'),'utf8'));
 x.advance(340*DAY);await Promise.all([agent.refreshTls(),agent.refreshTls()]);const next=agent.transport;
 assert.equal(agent.server.address().port,port);assert.equal(next.identityPin,original.identityPin);assert.notEqual(next.certificateFingerprint,original.certificateFingerprint);assert.notEqual(hash(agent.server.getTicketKeys()),tickets);assert.equal(next.certificateValid,true);assert.equal(next.renewalError,'');
 const launched=await request(agent,client,'launch',{method:'POST',token:first.body.token,body:{appId:'editor'}});assert.equal(launched.status,200);assert.equal(launched.socket,first.socket,'renewing context must not interrupt an active connection');assert.deepEqual(x.launches,['editor']);
 const fresh=x.client(agent),status=await request(agent,fresh,'status',{token:first.body.token});assert.equal(status.status,200);assert.equal(status.socket.getPeerCertificate().fingerprint256,next.certificateFingerprint);assert.equal(status.body.id,first.body.id);
 // A client holding the still-valid old leaf can validate the new certificate's same identity.
 const oldTrust=createPinnedHttpsAgent({certificate:original.certificate,publicKey:first.body.publicKey,hostId:first.body.id});try{assert.equal((await request(agent,oldTrust,'status',{token:first.body.token})).status,200);}finally{oldTrust.destroy();}
 const after=JSON.parse(await readFile(path.join(x.dataDir,'config.json'),'utf8'));assert.equal(hash(after.identityKey),hash(config.identityKey));assert.deepEqual(after.devices.map(d=>[d.id,d.tokenHash,d.controllerId]),config.devices.map(d=>[d.id,d.tokenHash,d.controllerId]));assert.equal(x.timers.size,1);
}));
test('renewal rotates TLS ticket keys, preventing resumption of a previous TLS 1.2 session',async()=>fixture(async x=>{
 const agent=await x.create();await listen(agent);const old=agent.transport,one=await session(agent,old.certificate);assert.equal(one.resumed,false);const two=await session(agent,old.certificate,one.session);assert.equal(two.resumed,true);
 x.advance(340*DAY);await agent.refreshTls();const three=await session(agent,agent.transport.certificate,one.session);assert.equal(three.resumed,false);assert.equal(three.fingerprint,agent.transport.certificateFingerprint);
}));
test('failed renewal retains valid service; after expiry even an established TLS session cannot execute actions',async()=>fixture(async x=>{
 const agent=await x.create();await listen(agent);const client=x.client(agent),paired=await pair(agent,client),filename=path.join(x.dataDir,'tls-certificate.json'),original=await readFile(filename,'utf8');
 await writeFile(filename,'{preserve-invalid-record');await assert.rejects(agent.refreshTls());assert.equal(agent.transport.certificateValid,true);assert.match(agent.info().transport.renewalError,/更新失败/);assert.equal((await request(agent,client,'status',{token:paired.body.token})).status,200);
 x.advance(400*DAY);await assert.rejects(agent.refreshTls());const refused=await request(agent,client,'launch',{method:'POST',token:paired.body.token,body:{appId:'editor'}});assert.equal(refused.status,503);assert.match(refused.body.error,/未执行/);assert.deepEqual(x.launches,[]);assert.equal(await readFile(filename,'utf8'),'{preserve-invalid-record');
 const fresh=createPinnedHttpsAgent({certificate:new X509Certificate(JSON.parse(original).certificate).toString(),publicKey:paired.body.publicKey,hostId:paired.body.id});try{await assert.rejects(request(agent,fresh,'status',{token:paired.body.token}));}finally{fresh.destroy();}
 // Correct the simulated server wall clock as well as its invalid record before retrying.
 x.advance(-60*DAY);await writeFile(filename,original);await agent.refreshTls();assert.equal(agent.transport.renewalError,'');assert.equal(agent.transport.certificateValid,true);assert.equal((await request(agent,client,'launch',{method:'POST',token:paired.body.token,body:{appId:'editor'}})).status,200);assert.deepEqual(x.launches,['editor']);
}));
test('no timer survives close-before-listen or a port bind failure, and directory ownership is released',async()=>fixture(async x=>{
 const first=await x.create();assert.equal(x.timers.size,0);await first.close();assert.equal(x.timers.size,0);const owned=await lockDataDirectory(x.dataDir);await owned.release();
 const occupied=net.createServer();await new Promise(done=>occupied.listen(0,'127.0.0.1',done));try{const second=await x.create();const failure=await new Promise(done=>{second.server.once('error',done);second.server.listen(occupied.address().port,'127.0.0.1');});assert.equal(failure.code,'EADDRINUSE');await second.close();assert.equal(x.timers.size,0);}finally{await new Promise(done=>occupied.close(done));}
 const third=await x.create();await listen(third);assert.equal(x.timers.size,1);await third.close();assert.equal(x.timers.size,0);const lock=await lockDataDirectory(x.dataDir);await lock.release();
}));
test('a corrected clock needs explicit repair both in a live service and after restart, preserving its original identity',async()=>fixture(async x=>{
 const agent=await x.create();await listen(agent);const client=x.client(agent),paired=await pair(agent,client),pin=agent.transport.identityPin;
 x.advance(340*DAY);await agent.refreshTls();x.advance(-340*DAY);await assert.rejects(agent.refreshTls(),/系统时间/);assert.equal(agent.transport.certificateValid,false);
 await agent.refreshTls({repairClock:true});assert.equal(agent.transport.identityPin,pin);assert.equal(agent.transport.certificateValid,true);assert.equal((await request(agent,client,'status',{token:paired.body.token})).status,200);
 x.advance(340*DAY);await agent.refreshTls();await agent.close();x.advance(-340*DAY);await assert.rejects(x.create(),/系统时间/);
 const repaired=await x.create({tlsRepairClock:true});await listen(repaired);assert.equal(repaired.transport.identityPin,pin);assert.equal((await request(repaired,x.client(repaired),'status',{token:paired.body.token})).status,200);
}));
