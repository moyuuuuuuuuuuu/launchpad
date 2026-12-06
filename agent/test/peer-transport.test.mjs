import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm,symlink,lstat} from 'node:fs/promises';
import {generateKeyPairSync,sign} from 'node:crypto';
import https from 'node:https';
import path from 'node:path';
import os from 'node:os';
import {createTlsIdentity} from '../tls-identity.mjs';
import {createPeerTransport} from '../peer-transport.mjs';
const id='b'.repeat(24),hostId='a'.repeat(24),deferred=()=>{let resolve;const promise=new Promise(done=>resolve=done);return {promise,resolve};};
async function fixture(fn){
 const root=await mkdtemp(path.join(os.tmpdir(),'launchpad-peer-transport-')),sender=path.join(root,'sender'),receiver=path.join(root,'receiver'),keys=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),clients=[],servers=[],sockets=new Set(),requests=[],events=[];
 await mkdir(sender);await mkdir(receiver);
 const identity=await createTlsIdentity({dataDir:receiver,hostId:id,identityKey:keys.privateKey.export({type:'pkcs8',format:'pem'})});
 const peer={id,publicKey:keys.publicKey.export({format:'jwk'}),address:''};
 async function start({key=keys,certificate=identity,wrongProof=false,postSize=0,beforeInfo}={}){
  const server=https.createServer(certificate.options,(req,res)=>{
   const url=new URL(req.url,'https://127.0.0.1');const record={route:url.pathname,headers:req.headers};requests.push(record);events.push(url.pathname);
   if(url.pathname==='/api/info'){const send=()=>{const nonce=url.searchParams.get('challenge');res.end(JSON.stringify({id,publicKey:peer.publicKey,proof:wrongProof?'invalid':sign('sha256',Buffer.from('launchpad:'+id+':'+nonce),{key:key.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64')}));};if(beforeInfo)void beforeInfo().then(send);else send();return;}
   const body=[];req.on('data',part=>body.push(part));req.on('end',()=>{record.body=Buffer.concat(body).toString();res.end(JSON.stringify({ok:true,...(postSize?{padding:'x'.repeat(postSize)}:{})}));});
  });servers.push(server);server.on('tlsClientError',()=>{});server.on('connection',socket=>{sockets.add(socket);socket.on('error',()=>{});socket.on('close',()=>sockets.delete(socket));});await new Promise(done=>server.listen(0,'127.0.0.1',done));const address='https://127.0.0.1:'+server.address().port;peer.address=address;return {address,server};
 }
 async function client(options={}){const value=await createPeerTransport({dataDir:sender,hostId,...options});clients.push(value);return value;}
 try{await fn({root,sender,keys,peer,start,client,requests,events});}finally{for(const client of clients)await client.close();sockets.forEach(socket=>socket.destroy());for(const server of servers){server.closeAllConnections?.();await new Promise(done=>server.close(done));}await rm(root,{recursive:true,force:true});}
}
const post=(client,peer,options={})=>client.request(peer,peer.address+'/api/file-peer',{method:'POST',headers:{'Content-Type':'application/json'},body:'{"secret":"private-file-data"}',...options});
test('a verified public probe and confirmed storage precede every first sensitive request',async()=>fixture(async x=>{
 await x.start();const entered=deferred(),gate=deferred();const client=await x.client({writeState:async state=>{x.events.push('persist');entered.resolve();await gate.promise;await writeFile(path.join(x.sender,'peer-security.json'),JSON.stringify(state));}}),input={body:'{"secret":"original"}'};
 const pending=post(client,x.peer,input);await entered.promise;assert.deepEqual(x.events,['/api/info','persist']);assert.equal(x.requests[0].headers.authorization,undefined);input.body='{"secret":"changed"}';gate.resolve();assert.equal((await pending).status,200);assert.deepEqual(x.events,['/api/info','persist','/api/file-peer']);assert.equal(x.requests[1].body,'{"secret":"original"}');
 const saved=JSON.parse(await readFile(path.join(x.sender,'peer-security.json'),'utf8'));assert.deepEqual(saved,{schema:1,hostId,hosts:[{id,address:x.peer.address}]});assert(!JSON.stringify(saved).includes('secret'));
}));
test('restart and HTTP discovery cannot downgrade a previously verified computer',async()=>fixture(async x=>{
 const remote=await x.start(),client=await x.client();await post(client,x.peer);await client.close();const reloaded=await x.client();let legacyCalls=0;
 const legacy={...x.peer,address:remote.address.replace('https:','http:')};assert.equal(reloaded.resolve(legacy,'http://192.168.1.33:43120'),remote.address);
 const result=await reloaded.request(legacy,'http://192.168.1.33:43120/api/file-peer',{method:'POST',body:'{}'},{legacyFetch:async()=>{legacyCalls++;throw new Error('must not send HTTP');}});assert.equal(result.status,200);assert.equal(legacyCalls,0);assert.equal(x.requests.filter(r=>r.route==='/api/info').length,1);
}));
test('HTTPS services and explicit secure requirements never send to unknown HTTP targets',async()=>fixture(async x=>{
 const client=await x.client({secure:true});let calls=0;const options={legacyFetch:async()=>{calls++;return new Response('{}');}};
 await assert.rejects(client.request({...x.peer,address:'http://192.168.1.5:43120'},'http://192.168.1.5:43120/api/file-peer',{method:'POST',body:'{}'},options),/HTTPS/);assert.equal(calls,0);
}));
test('a storage failure withholds the payload and retains the in-memory secure requirement',async()=>fixture(async x=>{
 const remote=await x.start();let broken=true;const client=await x.client({writeState:async state=>{if(broken)throw new Error('disk full');await writeFile(path.join(x.sender,'peer-security.json'),JSON.stringify(state));}});
 await assert.rejects(post(client,x.peer),/保存/);assert.equal(x.requests.filter(r=>r.route==='/api/file-peer').length,0);const stale={...x.peer,address:remote.address.replace('https:','http:')};assert.equal(client.resolve(stale),remote.address);broken=false;assert.equal((await post(client,stale)).status,200);assert.equal(x.requests.filter(r=>r.route==='/api/file-peer').length,1);
}));
test('wrong TLS identity and invalid signed identity responses never receive the private payload',async()=>fixture(async x=>{
 const other=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),dir=path.join(x.root,'other');await mkdir(dir);const certificate=await createTlsIdentity({dataDir:dir,hostId:id,identityKey:other.privateKey.export({type:'pkcs8',format:'pem'})});await x.start({certificate});const client=await x.client();await assert.rejects(post(client,x.peer));assert.equal(x.requests.length,0);
 await x.start({wrongProof:true});await assert.rejects(post(client,x.peer),/身份/);assert.equal(x.requests.filter(r=>r.route==='/api/file-peer').length,0);await assert.rejects(readFile(path.join(x.sender,'peer-security.json')),/ENOENT/);
}));
test('oversized responses are stopped and an uncertain request is not repeated',async()=>fixture(async x=>{
 await x.start({postSize:4000});const client=await x.client();await assert.rejects(client.request(x.peer,x.peer.address+'/api/scene-peer',{method:'POST',body:'{}'},{maximumResponseBytes:1024}),/过大/);assert.equal(x.requests.filter(r=>r.route==='/api/scene-peer').length,1);
}));
test('closing during the identity check aborts outstanding work and does not release a waiting payload',async()=>fixture(async x=>{
 const entered=deferred(),gate=deferred();await x.start({beforeInfo:async()=>{entered.resolve();await gate.promise;}});const client=await x.client(),pending=post(client,x.peer),rejected=assert.rejects(pending,/关闭|abort/i);
 await entered.promise;await client.close();await rejected;gate.resolve();assert.equal(x.requests.filter(request=>request.route==='/api/file-peer').length,0);
 await assert.rejects(post(client,x.peer),/关闭/);await assert.rejects(readFile(path.join(x.sender,'peer-security.json')),/ENOENT/);
}));
test('closing waits for an in-flight confirmed write but never sends the queued payload afterwards',async()=>fixture(async x=>{
 await x.start();const entered=deferred(),gate=deferred();const client=await x.client({writeState:async state=>{entered.resolve();await gate.promise;await writeFile(path.join(x.sender,'peer-security.json'),JSON.stringify(state));}});
 const pending=post(client,x.peer),rejected=assert.rejects(pending,/关闭|abort/i);await entered.promise;let closed=false;const closing=client.close().then(()=>{closed=true;});
 await Promise.resolve();assert.equal(closed,false);assert.equal(x.requests.filter(request=>request.route==='/api/file-peer').length,0);gate.resolve();await closing;await rejected;
 const saved=JSON.parse(await readFile(path.join(x.sender,'peer-security.json'),'utf8'));assert.equal(saved.hosts[0].address,x.peer.address);assert.equal(x.requests.filter(request=>request.route==='/api/file-peer').length,0);
}));
test('unknown or corrupt security records fail closed without overwriting them',async()=>fixture(async x=>{
 const filename=path.join(x.sender,'peer-security.json');for(const content of ['{keep','null',JSON.stringify({schema:999,hostId,hosts:[]}),JSON.stringify({schema:1,hostId:'c'.repeat(24),hosts:[]})]){
  await writeFile(filename,content);const client=await x.client();assert.match(client.error,/原文件/);await assert.rejects(post(client,{...x.peer,address:'https://127.0.0.1:1'}),/停用/);assert.equal(await readFile(filename,'utf8'),content);await client.close();
 }
}));
test('security-record symlinks are preserved rather than followed',{skip:process.platform==='win32'},async()=>fixture(async x=>{
 const target=path.join(x.root,'keep'),filename=path.join(x.sender,'peer-security.json');await writeFile(target,'preserve unrelated file');await symlink(target,filename);const client=await x.client();assert(client.error);assert.equal((await lstat(filename)).isSymbolicLink(),true);assert.equal(await readFile(target,'utf8'),'preserve unrelated file');
}));
