import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile,mkdir} from 'node:fs/promises';
import {generateKeyPairSync} from 'node:crypto';
import https from 'node:https';
import http from 'node:http';
import tls from 'node:tls';
import net from 'node:net';
import path from 'node:path';
import os from 'node:os';
import {createAgent} from '../server.mjs';
import {createPinnedHttpsAgent,createTlsIdentity} from '../tls-identity.mjs';

function request(url,agent,{method='GET',body,token}={}){return new Promise((resolve,reject)=>{const outgoing=https.request(url,{agent,method,headers:{...(token?{Authorization:'Bearer '+token}:{}),...(body?{'Content-Type':'application/json'}:{})}},response=>{const chunks=[],protocol=response.socket.getProtocol();response.on('data',chunk=>chunks.push(chunk));response.on('end',()=>{try{resolve({status:response.statusCode,body:JSON.parse(Buffer.concat(chunks)),protocol});}catch(error){reject(error);}});});outgoing.on('error',reject);outgoing.end(body?JSON.stringify(body):undefined);});}
async function fixture(run){
 const dataDir=await mkdtemp(path.join(os.tmpdir(),'launchpad-tls-api-')),agents=[],clients=[],launches=[];
 const create=async transport=>{const agent=await createAgent({dataDir,transport,discovery:false,pairCode:'123456',platform:{system:{name:'TLS fixture',os:'test'},actions:[],getAudio:async()=>({available:false}),listInstalledApps:async()=>[{id:'editor',name:'Editor',target:'/fixture/editor'}],launchApp:async app=>{launches.push(app.id);return {mode:'activated'};}}});agents.push(agent);await new Promise(done=>agent.server.listen(0,'127.0.0.1',done));return agent;};
 const client=agent=>{const value=createPinnedHttpsAgent({certificate:agent.transport.certificate,publicKey:agent.info().publicKey,hostId:agent.info().id});clients.push(value);return value;};
 try{await run({dataDir,create,client,launches});}finally{clients.forEach(value=>value.destroy());await Promise.all(agents.map(value=>value.close()));await rm(dataDir,{recursive:true,force:true});}
}
test('HTTPS reuses prior pairing and identity, authenticates APIs and never accepts plaintext on its TLS listener',async()=>fixture(async x=>{
 const original=await x.create('http'),base='http://127.0.0.1:'+original.server.address().port;
 const paired=await (await fetch(base+'/api/pair',{method:'POST',body:JSON.stringify({code:'123456'})})).json();const oldConfig=await readFile(path.join(x.dataDir,'config.json'),'utf8');await original.close();
 const secure=await x.create('https'),pin=x.client(secure),address='https://127.0.0.1:'+secure.server.address().port;
 assert.equal(await readFile(path.join(x.dataDir,'config.json'),'utf8'),oldConfig);assert.deepEqual(secure.info().publicKey,paired.publicKey);assert.equal(secure.transport.scheme,'https');assert(!JSON.stringify(secure.info()).includes('PRIVATE KEY'));
 assert.equal((await request(address+'/api/status',pin)).status,401);
 const status=await request(address+'/api/status',pin,{token:paired.token});assert.equal(status.status,200);assert(['TLSv1.2','TLSv1.3'].includes(status.protocol));
 const olderTls=x.client(secure);olderTls.options.maxVersion='TLSv1.2';assert.equal((await request(address+'/api/status',olderTls,{token:paired.token})).protocol,'TLSv1.2');
 assert.equal((await request(address+'/api/launch',pin,{method:'POST',body:{appId:'editor'},token:paired.token})).status,200);assert.deepEqual(x.launches,['editor']);
 await assert.rejects(new Promise((resolve,reject)=>{http.get('http://127.0.0.1:'+secure.server.address().port+'/api/status',resolve).on('error',reject);}));assert.deepEqual(x.launches,['editor']);
 const untrusted=new https.Agent();try{await assert.rejects(request(address+'/api/info',untrusted),/self.signed|certificate/i);}finally{untrusted.destroy();}
}));
test('real TLS wire traffic does not expose the paired bearer token or JSON action payload',async()=>fixture(async x=>{
 const secure=await x.create('https'),pin=x.client(secure),wire=[],connections=new Set();
 const proxy=net.createServer(socket=>{const peer=net.connect(secure.server.address().port,'127.0.0.1');connections.add(socket);connections.add(peer);socket.on('data',data=>wire.push(data));socket.pipe(peer);peer.pipe(socket);socket.on('error',()=>peer.destroy());peer.on('error',()=>socket.destroy());});
 await new Promise(done=>proxy.listen(0,'127.0.0.1',done));
 try{const address='https://127.0.0.1:'+proxy.address().port,paired=await request(address+'/api/pair',pin,{method:'POST',body:{code:'123456'}});assert.equal(paired.status,200);await request(address+'/api/launch',pin,{method:'POST',token:paired.body.token,body:{appId:'editor'}});const bytes=Buffer.concat(wire);assert(bytes.length>0);for(const value of [paired.body.token,'Bearer ','"appId":"editor"','"code":"123456"'])assert.equal(bytes.includes(Buffer.from(value)),false);assert.equal(x.launches.length,1);}
 finally{pin.destroy();connections.forEach(socket=>socket.destroy());await new Promise(done=>proxy.close(done));}
}));
test('TLS 1.1 and a wrong-host server certificate fail before any authenticated action',async()=>fixture(async x=>{
 const secure=await x.create('https');
 await assert.rejects(new Promise((resolve,reject)=>{const socket=tls.connect({host:'127.0.0.1',port:secure.server.address().port,ca:secure.transport.certificate,minVersion:'TLSv1',maxVersion:'TLSv1.1'},()=>{socket.destroy();resolve();});socket.once('error',reject);}));
 assert.equal(x.launches.length,0);
 const rogueDir=path.join(x.dataDir,'rogue');await mkdir(rogueDir);const keys=generateKeyPairSync('ec',{namedCurve:'prime256v1',privateKeyEncoding:{format:'pem',type:'pkcs8'}});
 const impostor=await createTlsIdentity({dataDir:rogueDir,hostId:secure.info().id,identityKey:keys.privateKey});let requests=0;
 const rogue=https.createServer(impostor.options,(_req,res)=>{requests++;res.end('{"ok":true}');});await new Promise(done=>rogue.listen(0,'127.0.0.1',done));
 const pinned=x.client(secure);try{await assert.rejects(request('https://127.0.0.1:'+rogue.address().port+'/api/status',pinned,{token:'must-not-reach-impostor'}),/certificate|self.signed|signature|身份/i);assert.equal(requests,0);assert.equal(x.launches.length,0);assert.throws(()=>http.get('http://127.0.0.1:1/api/status',{agent:pinned}),/Protocol|protocol/);}
 finally{pinned.destroy();await new Promise(done=>rogue.close(done));}
}));
test('TLS initialization failure releases the directory lock without replacing corrupt certificates or enabling HTTP',async()=>fixture(async x=>{
 const secure=await x.create('https');await secure.close();const filename=path.join(x.dataDir,'tls-certificate.json');await writeFile(filename,'{retain-invalid-certificate');await assert.rejects(x.create('https'));assert.equal(await readFile(filename,'utf8'),'{retain-invalid-certificate');
 // A damaged HTTPS certificate cannot be used to reopen this identity over plaintext.
 await assert.rejects(x.create('http'),/不能改回 HTTP/);assert.equal(await readFile(filename,'utf8'),'{retain-invalid-certificate');
}));
