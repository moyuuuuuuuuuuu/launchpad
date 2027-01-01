import {test} from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import {Readable} from 'node:stream';
import {generateKeyPairSync,webcrypto} from 'node:crypto';
import {mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {downloadReleaseArtifact} from '../release-download.mjs';
import { signReleaseCatalog } from './fixtures/test-issuer.mjs';
import { verifyReleaseCatalog } from '../release-catalog.mjs';
import {at,bytes,catalog,releaseKeys,publicKeys} from './fixtures/release-fixture.mjs';

test('a real HTTPS artifact download verifies TLS hostname and exact final bytes; tampering leaves no installer',async()=>{
  await import('reflect-metadata');const {X509CertificateGenerator,SubjectAlternativeNameExtension}=await import('@peculiar/x509'),keys=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),algorithm={name:'ECDSA',namedCurve:'P-256',hash:'SHA-256'};
  const privateKey=await webcrypto.subtle.importKey('pkcs8',keys.privateKey.export({type:'pkcs8',format:'der'}),algorithm,false,['sign']),publicKey=await webcrypto.subtle.importKey('spki',keys.publicKey.export({type:'spki',format:'der'}),algorithm,true,['verify']);
  const cert=await X509CertificateGenerator.createSelfSigned({name:'CN=downloads.example.test',keys:{privateKey,publicKey},notBefore:new Date(Date.now()-60000),notAfter:new Date(Date.now()+86400000),signingAlgorithm:algorithm,extensions:[new SubjectAlternativeNameExtension([{type:'dns',value:'downloads.example.test'}])]},webcrypto);
  const dir=await mkdtemp(path.join(os.tmpdir(),'launchpad-release-https-'));let tampered=false,received=0;
  const server=https.createServer({key:keys.privateKey.export({type:'pkcs8',format:'pem'}),cert:cert.toString('pem'),minVersion:'TLSv1.2'},(req,res)=>{received++;assert.equal(req.headers.authorization,undefined);res.writeHead(200,{'content-length':bytes.length});res.end(tampered?Buffer.alloc(bytes.length):bytes);});
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  const lookup=(_host,options,callback)=>options.all?callback(null,[{address:'127.0.0.1',family:4}]):callback(null,'127.0.0.1',4);
  const client=new https.Agent({ca:cert.toString('pem'),lookup,rejectUnauthorized:true,minVersion:'TLSv1.2'});
  const fetcher=(url,init)=>new Promise((done,reject)=>{const request=https.get(url,{agent:client,signal:init.signal,headers:init.headers},response=>done(new Response(Readable.toWeb(response),{status:response.statusCode,headers:response.headers})));request.once('error',reject);});
  try{
    const origin='https://downloads.example.test:'+server.address().port,value=catalog();value.releases=value.releases.slice(0,1);for(const artifact of value.releases[0].artifacts)artifact.url=artifact.url.replace('https://downloads.example.test',origin);
    const trusted=verifyReleaseCatalog({token:signReleaseCatalog({catalog:value,privateKey:releaseKeys.privateKey,keyId:'release-test',allowedOrigins:[origin]}),publicKeys,allowedOrigins:[origin],at});
    const result=await downloadReleaseArtifact({catalog:trusted,version:'1.0.0',target:'mac-arm64',destinationDir:path.join(dir,'good'),at,fetcher});assert.deepEqual(await readFile(result.path),bytes);
    tampered=true;await assert.rejects(downloadReleaseArtifact({catalog:trusted,version:'1.0.0',target:'mac-arm64',destinationDir:path.join(dir,'bad'),at,fetcher}),/SHA-256/);assert.deepEqual(await readdir(path.join(dir,'bad')),[]);assert.equal(received,2);
  }finally{client.destroy();server.closeAllConnections();await new Promise(done=>server.close(done));await rm(dir,{recursive:true,force:true});}
});
