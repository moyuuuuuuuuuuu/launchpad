import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {generateKeyPairSync,webcrypto} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import https from 'node:https';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {createTlsIdentity} from '../../agent/tls-identity.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..'), temp=await mkdtemp(path.join(os.tmpdir(),'launchpad-native-tls-'));
const run=(cmd,args,timeout=30000)=>new Promise((resolve,reject)=>{
 const child=spawn(cmd,args,{cwd:root,env:process.env}),out=[],err=[];const timer=setTimeout(()=>{child.kill();reject(new Error('native TLS fixture timed out'));},timeout);
 child.stdout.on('data',x=>out.push(x));child.stderr.on('data',x=>err.push(x));child.on('error',e=>{clearTimeout(timer);reject(e);});child.on('close',code=>{clearTimeout(timer);code===0?resolve(Buffer.concat(out).toString().trim()):reject(new Error(Buffer.concat(err).toString()));});
});
const hostID='a'.repeat(24), keys=generateKeyPairSync('ec',{namedCurve:'prime256v1'}), jwk=keys.publicKey.export({format:'jwk'}), privateKey=keys.privateKey.export({format:'pem',type:'pkcs8'});
let count=0;
async function certificate(name,{id=hostID,key=privateKey,now=Date.now}={}){const dataDir=path.join(temp,name);await mkdir(dataDir);return createTlsIdentity({dataDir,hostId:id,identityKey:key,now});}
const servers=[];
async function listen(server){servers.push(server);server.on('tlsClientError',()=>{});await new Promise(done=>server.listen(0,'127.0.0.1',done));return server.address().port;}
async function invalidPurpose(mode, good){
 const require=createRequire(new URL('../../agent/package.json',import.meta.url));require('reflect-metadata');
 const x=require('@peculiar/x509');
 const algorithm={name:'ECDSA',namedCurve:'P-256',hash:'SHA-256'},privateKey=await webcrypto.subtle.importKey('pkcs8',keys.privateKey.export({format:'der',type:'pkcs8'}),algorithm,false,['sign']),publicKey=await webcrypto.subtle.importKey('spki',keys.publicKey.export({format:'der',type:'spki'}),algorithm,true,['verify']);
 const cert=await x.X509CertificateGenerator.createSelfSigned({name:'CN=launchpad-'+hostID+', O=Launchpad',serialNumber:'01',notBefore:new Date(Date.now()-300000),notAfter:new Date(Date.now()+86400000),signingAlgorithm:algorithm,keys:{privateKey,publicKey},extensions:[new x.BasicConstraintsExtension(mode==='CA',undefined,true),new x.KeyUsagesExtension(mode==='usage'?x.KeyUsageFlags.keyCertSign:x.KeyUsageFlags.digitalSignature,true),new x.ExtendedKeyUsageExtension([mode==='EKU'?x.ExtendedKeyUsage.clientAuth:x.ExtendedKeyUsage.serverAuth],true),new x.SubjectAlternativeNameExtension([{type:'dns',value:'launchpad-'+hostID+'.local'}])]},webcrypto);
 return {options:{...good.options,cert:cert.toString('pem')}};
}
try{
 assert.equal(process.platform,'darwin','Swift Security fixture requires macOS');assert(process.env.DEVELOPER_DIR);assert(process.env.JAVA_HOME,'Use the retained JDK explicitly');
 const swift=path.join(temp,'swift-tls'),javaBin=path.join(process.env.JAVA_HOME,'bin');
 await run('swiftc',['-swift-version','5','ios/ClientCore.swift','tests/native/ComputerTLSFixture.swift','-o',swift]);
 await run(path.join(javaBin,'javac'),['-d',temp,'android/app/src/main/java/com/moyuu/launchpad/ComputerTLS.java','tests/native/ComputerTLSFixture.java']);
 const good=await certificate('good'),wrongKey=await certificate('wrong-key',{key:generateKeyPairSync('ec',{namedCurve:'prime256v1'}).privateKey.export({format:'pem',type:'pkcs8'})}),wrongID=await certificate('wrong-id',{id:'b'.repeat(24)}),expired=await certificate('expired',{now:()=>Date.now()-400*86400000}),future=await certificate('future',{now:()=>Date.now()+86400000});
 const ca=await invalidPurpose('CA',good),eku=await invalidPurpose('EKU',good),usage=await invalidPurpose('usage',good);
 const renewed=await certificate('renewed'),tls12={options:{...good.options,maxVersion:'TLSv1.2'}};
 const clients=[{name:'Swift',request:async input=>{const filename=path.join(temp,'input.json');await writeFile(filename,JSON.stringify(input));return run(swift,[filename]);}},{name:'Java',request:input=>run(path.join(javaBin,'java'),['-cp',temp,'com.moyuu.launchpad.ComputerTLSFixture',input.address,input.hostID,input.key.x,input.key.y])}];
 for(const client of clients){
  for(const [name,identity,accept] of [['valid',good,true],['renewed',renewed,true],['TLS1.2',tls12,true],['wrong-key',wrongKey,false],['wrong-host',wrongID,false],['expired',expired,false],['future',future,false],['CA',ca,false],['EKU',eku,false],['usage',usage,false]]){
   const requests=[],applicationData=[];const server=https.createServer(identity.options,(req,res)=>{const body=[];req.on('data',x=>body.push(x));req.on('end',()=>{requests.push({authorization:req.headers.authorization,body:Buffer.concat(body).toString()});res.end('{"ok":true}');});});server.prependListener('secureConnection',socket=>socket.on('data',bytes=>applicationData.push(bytes)));
   const port=await listen(server);const result=await client.request({address:`https://127.0.0.1:${port}/api/status`,hostID,key:jwk});assert.equal(result,accept?'accepted':'rejected',client.name+' '+name);assert.equal(requests.length,accept?1:0,client.name+' rejected certificate must receive no HTTP bytes');if(accept)assert.deepEqual(requests[0],{authorization:'Bearer native-tls-secret-token',body:'{"action":"native-tls-secret-action"}'});else assert.equal(Buffer.concat(applicationData).length,0,'no partial headers/body sent to rejected TLS server');count++;
  }
  let redirected=0;const target=http.createServer((_req,res)=>{redirected++;res.end('{"ok":true}');});const targetPort=await listen(target);
  const redirect=https.createServer(good.options,(_req,res)=>{res.writeHead(302,{location:`http://127.0.0.1:${targetPort}/api/status`});res.end('{"error":"redirect"}');});const redirectPort=await listen(redirect);
  assert.equal(await client.request({address:`https://127.0.0.1:${redirectPort}/api/status`,hostID,key:jwk}),'rejected');assert.equal(redirected,0);count++;
  assert.equal(await client.request({address:`http://127.0.0.1:${targetPort}/api/status`,hostID,key:jwk}),'rejected');assert.equal(redirected,0);count++;
  let invalidRequests=0;const validServer=https.createServer(good.options,(_req,res)=>{invalidRequests++;res.end('{"ok":true}');});const validPort=await listen(validServer),address=`https://127.0.0.1:${validPort}/api/status`;
  for(const input of [{address,hostID:'bad-host',key:jwk},{address,hostID,key:{...jwk,x:'bad-key'}}]){assert.equal(await client.request(input),'rejected');assert.equal(invalidRequests,0);count++;}
  if(client.name==='Swift')for(const input of [{address,hostID,key:jwk,legacy:true},{address,hostID,key:{...jwk,d:'must-never-be-imported'}},{address,hostID,key:{...jwk,crv:'P-384'}}]){assert.equal(await client.request(input),'rejected');assert.equal(invalidRequests,0);count++;}
  if(client.name==='Swift'){const secondKey=generateKeyPairSync('ec',{namedCurve:'prime256v1'}).publicKey.export({format:'jwk'});assert.equal(await client.request({address,hostID,key:jwk,secondKey}),'accepted-then-rejected');assert.equal(invalidRequests,1,'a reused parent must not reuse another binding');count++;}
 }
 const sockets=new Set();const silent=net.createServer(socket=>{sockets.add(socket);socket.on('close',()=>sockets.delete(socket));});const port=await listen(silent);
 try{assert.equal(await clients[0].request({address:`https://127.0.0.1:${port}/api/status`,hostID,key:jwk,cancel:true}),'rejected');count++;}finally{sockets.forEach(socket=>socket.destroy());}
 console.log(`${count} native TLS cases passed: Swift and Java accept the paired identity, reject impostors/other hosts/expired/future certificates before HTTP, forbid plaintext and redirects; Swift cancels handshakes. Temporary fixtures only.`);
}finally{for(const server of servers){server.closeAllConnections?.();await new Promise(done=>server.close(done));}await rm(temp,{recursive:true,force:true});}
