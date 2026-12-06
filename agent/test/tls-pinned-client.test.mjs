import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import https from 'node:https';
import net from 'node:net';
import {createTlsIdentity,createPinnedHttpsAgent} from '../tls-identity.mjs';
const DAY=86400000,hostId='a'.repeat(24);
const keys=()=>generateKeyPairSync('ec',{namedCurve:'prime256v1'});
async function fixture(fn){
 const root=await mkdtemp(path.join(os.tmpdir(),'launchpad-dynamic-pin-')),servers=[],clients=[],sockets=new Set(),pair=keys();let serial=0;
 async function cert({key=pair.privateKey,id=hostId,now=Date.now}={}){const dataDir=path.join(root,String(serial++));await mkdir(dataDir);return createTlsIdentity({dataDir,hostId:id,identityKey:key.export({type:'pkcs8',format:'pem'}),now});}
 async function listen(server){servers.push(server);server.on('tlsClientError',()=>{});server.on('connection',socket=>{sockets.add(socket);socket.on('error',()=>{});socket.on('close',()=>sockets.delete(socket));});await new Promise(done=>server.listen(0,'127.0.0.1',done));return 'https://127.0.0.1:'+server.address().port+'/api/launch';}
 function client(certificate){const value=createPinnedHttpsAgent({publicKey:pair.publicKey,hostId,certificate});clients.push(value);return value;}
 try{await fn({pair,cert,listen,client});}finally{clients.forEach(c=>c.destroy());sockets.forEach(s=>s.destroy());for(const server of servers){server.closeAllConnections?.();await new Promise(done=>server.close(done));}await rm(root,{recursive:true,force:true});}
}
function request(url,agent,options={}){return new Promise((resolve,reject)=>{const req=https.request(url,{agent,method:'POST',headers:{Authorization:'Bearer must-not-leak', 'Content-Type':'application/json'},...options},res=>{if(!res.socket.authorized){res.resume();reject(new Error('formal TLS socket must pass OpenSSL validation'));return;}const data=[];res.on('data',x=>data.push(x));res.on('end',()=>resolve(JSON.parse(Buffer.concat(data))));});req.once('error',reject);req.end('{"appId":"must-not-repeat"}');});}
function capture(server){const connections=[];server.on('secureConnection',socket=>{const bytes=[];connections.push(bytes);socket.on('data',part=>bytes.push(part));});return connections;}
test('key-only trust releases HTTP headers and body only on the second, OpenSSL-verified socket',async()=>fixture(async x=>{
 const identity=await x.cert();let requests=0,received;const server=https.createServer(identity.options,(req,res)=>{const body=[];req.on('data',part=>body.push(part));req.on('end',()=>{requests++;received={authorization:req.headers.authorization,body:Buffer.concat(body).toString()};res.end('{"ok":true}');});}),connections=capture(server);let tcpConnections=0;server.on('connection',()=>tcpConnections++);const url=await x.listen(server),client=x.client();
 assert.equal(client.options.rejectUnauthorized,true);assert.equal(client.maxCachedSessions,0);assert.deepEqual(await request(url,client),{ok:true});assert.equal(requests,1);assert.equal(tcpConnections,2);assert.equal(connections.filter(chunks=>Buffer.concat(chunks).length>0).length,1);assert.deepEqual(received,{authorization:'Bearer must-not-leak',body:'{"appId":"must-not-repeat"}'});
}));
test('an expired cached certificate cannot block a fresh valid certificate for the same paired key',async()=>fixture(async x=>{
 const cached=await x.cert({now:()=>Date.now()-400*DAY}),current=await x.cert();const server=https.createServer(current.options,(_req,res)=>res.end('{"ok":true}'));const url=await x.listen(server);assert.deepEqual(await request(url,x.client(cached.public.certificate)),{ok:true});
}));
test('wrong-key, wrong-host, expired and future probes receive no partial HTTP headers or body',async()=>fixture(async x=>{
 const good=await x.cert();for(const identity of [await x.cert({key:keys().privateKey}),await x.cert({id:'b'.repeat(24)}),await x.cert({now:()=>Date.now()-400*DAY}),await x.cert({now:()=>Date.now()+DAY})]){
  let requests=0;const server=https.createServer(identity.options,(_req,res)=>{requests++;res.end('{"ok":true}');}),connections=capture(server),url=await x.listen(server);await assert.rejects(request(url,x.client(good.public.certificate)));assert.equal(requests,0);assert.equal(Buffer.concat(connections.flat()).length,0);
 }
}));
test('replacing the certificate between probe and formal handshake fails without retrying the mutation',async()=>fixture(async x=>{
 const good=await x.cert(),foreign=await x.cert({key:keys().privateKey});let requests=0,handshakes=0;const server=https.createServer({...good.options,maxVersion:'TLSv1.2'},(_req,res)=>{requests++;res.end('{"ok":true}');}),connections=capture(server);
 server.on('secureConnection',()=>{if(++handshakes===1)server.setSecureContext(foreign.options);});const url=await x.listen(server);await assert.rejects(request(url,x.client(good.public.certificate)));assert.equal(requests,0);assert.equal(Buffer.concat(connections.flat()).length,0);assert.equal(handshakes,1,'the second handshake must not become an authenticated server connection');
}));
test('destroy cancels pending certificate probes and resolves the waiting request once',async()=>fixture(async x=>{
 let connected;const entered=new Promise(done=>connected=done),server=net.createServer(()=>connected()),url=await x.listen(server),client=x.client();const pending=request(url,client);await entered;client.destroy();await assert.rejects(pending,/关闭/);await assert.rejects(request(url,client),/关闭/);
}));
test('an explicit legacy TLS protocol is rejected without opening a probe',async()=>fixture(async x=>{
 let connections=0;const identity=await x.cert(),server=https.createServer(identity.options,(_req,res)=>res.end('{"ok":true}'));server.on('connection',()=>connections++);const url=await x.listen(server),client=x.client();client.options.minVersion='TLSv1';await assert.rejects(request(url,client),/TLS 1.2/);assert.equal(connections,0);
}));
test('one aborted probe does not destroy the shared client or prevent another verified request',async()=>fixture(async x=>{
 let connected;const entered=new Promise(done=>connected=done),silent=net.createServer(()=>connected()),url=await x.listen(silent),client=x.client(),controller=new AbortController();
 const pending=request(url,client,{signal:controller.signal,launchpadSignal:controller.signal});await entered;controller.abort(new Error('cancelled probe'));await assert.rejects(pending,/cancelled probe/);
 const identity=await x.cert(),good=https.createServer(identity.options,(_req,res)=>res.end('{"ok":true}'));assert.deepEqual(await request(await x.listen(good),client),{ok:true});
}));
