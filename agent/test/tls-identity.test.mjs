import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile,stat,symlink,lstat,readdir} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {generateKeyPairSync,X509Certificate,createHash} from 'node:crypto';
import {createTlsIdentity,verifyPinnedCertificate,identityPin,createPinnedHttpsAgent} from '../tls-identity.mjs';

const keys=()=>generateKeyPairSync('ec',{namedCurve:'prime256v1',privateKeyEncoding:{format:'pem',type:'pkcs8'},publicKeyEncoding:{format:'pem',type:'spki'}});
async function temporary(run){const dataDir=await mkdtemp(path.join(os.tmpdir(),'launchpad-tls-identity-')),pair=keys(),hostId='a'.repeat(24);let at=Date.now();const create=extra=>createTlsIdentity({dataDir,hostId,identityKey:pair.privateKey,now:()=>at,...extra});try{await run({dataDir,pair,hostId,create,advance:ms=>{at+=ms;}});}finally{await rm(dataDir,{recursive:true,force:true});}}
test('TLS certificates reuse the paired key, contain no CA authority and survive restart without rewriting configuration',async()=>temporary(async x=>{
 const config=JSON.stringify({id:x.hostId,identityKey:x.pair.privateKey,devices:[{tokenHash:'retained'}]});await writeFile(path.join(x.dataDir,'config.json'),config);
 const first=await x.create(),file=path.join(x.dataDir,'tls-certificate.json'),before=await stat(file),cert=new X509Certificate(first.public.certificate);
 assert.equal(cert.ca,false);assert.equal(cert.verify(cert.publicKey),true);assert.equal(first.public.identityPin,identityPin(x.pair.publicKey));assert.equal(first.options.key,x.pair.privateKey);
 assert(!JSON.stringify(first.public).includes('PRIVATE KEY'));assert.equal(await readFile(path.join(x.dataDir,'config.json'),'utf8'),config);
 assert.equal((await x.create()).public.certificate,first.public.certificate);assert.equal((await stat(file)).mtimeMs,before.mtimeMs);
 if(process.platform!=='win32')assert.equal((await stat(file)).mode&0o777,0o600);
}));
test('near-expiry certificates renew under the same identity key and old certificates remain correctly pinned',async()=>temporary(async x=>{
 const first=await x.create();x.advance(340*86400000);const next=await x.create();assert.notEqual(next.public.certificate,first.public.certificate);assert.equal(next.public.identityPin,first.public.identityPin);assert.notEqual(next.public.certificateFingerprint,first.public.certificateFingerprint);
 assert.equal(verifyPinnedCertificate(first.public.certificate,x.pair.publicKey,{hostId:x.hostId}).identityPin,next.public.identityPin);
}));
test('corrupt, foreign and unknown-schema certificate records are preserved instead of generating a new trust identity',async()=>temporary(async x=>{
 await x.create();const filename=path.join(x.dataDir,'tls-certificate.json'),original=await readFile(filename,'utf8');
 for(const content of ['{keep-corrupt',JSON.stringify({...JSON.parse(original),schema:999}),JSON.stringify({...JSON.parse(original),hostId:'b'.repeat(24)}),JSON.stringify({...JSON.parse(original),certificate:'bad-certificate'})]){await writeFile(filename,content);await assert.rejects(x.create());assert.equal(await readFile(filename,'utf8'),content);}
 await writeFile(filename,original);await assert.rejects(x.create({identityKey:keys().privateKey}),/身份不匹配/);assert.equal(await readFile(filename,'utf8'),original);
}));
test('time rollback, expired certificates and foreign pinned keys are rejected without trust-all TLS options',async()=>temporary(async x=>{
 const first=await x.create();await assert.rejects(x.create({now:()=>Date.now()-86400000}),/系统时间/);
 assert.throws(()=>verifyPinnedCertificate(first.public.certificate,x.pair.publicKey,{now:Date.now()+400*86400000}),/过期/);
 assert.throws(()=>createPinnedHttpsAgent({certificate:first.public.certificate,publicKey:keys().publicKey,hostId:x.hostId}),/身份不匹配/);
 const agent=createPinnedHttpsAgent({certificate:first.public.certificate,publicKey:x.pair.publicKey,hostId:x.hostId});assert.equal(agent.options.rejectUnauthorized,true);assert.equal(agent.maxCachedSessions,0);agent.destroy();
}));
test('a certificate-record symlink is not followed or replaced', {skip:process.platform==='win32'},async()=>temporary(async x=>{
 const target=path.join(x.dataDir,'unrelated.txt'),filename=path.join(x.dataDir,'tls-certificate.json');await writeFile(target,'preserve unrelated file');await symlink(target,filename);await assert.rejects(x.create(),/证书记录无效/);assert.equal((await lstat(filename)).isSymbolicLink(),true);assert.equal(await readFile(target,'utf8'),'preserve unrelated file');
}));
test('explicit clock repair preserves the future certificate before reissuing under the same identity',async()=>temporary(async x=>{
 const original=await x.create();x.advance(340*86400000);const future=await x.create(),filename=path.join(x.dataDir,'tls-certificate.json'),futureRecord=await readFile(filename,'utf8');x.advance(-340*86400000);
 await assert.rejects(x.create(),/系统时间/);assert.equal(await readFile(filename,'utf8'),futureRecord);
 const corrected=await x.create({repairClock:true});assert.equal(corrected.public.identityPin,original.public.identityPin);assert.notEqual(corrected.public.certificate,future.public.certificate);assert(verifyPinnedCertificate(corrected.public.certificate,x.pair.publicKey,{hostId:x.hostId}));
 const backups=(await readdir(x.dataDir)).filter(name=>name.includes('before-clock-repair'));assert.equal(backups.length,1);assert.equal(await readFile(path.join(x.dataDir,backups[0]),'utf8'),futureRecord);
 if(process.platform!=='win32')assert.equal((await stat(path.join(x.dataDir,backups[0]))).mode&0o777,0o600);
}));
test('clock repair refuses an unrelated backup and never bypasses foreign identity checks',async()=>temporary(async x=>{
 await x.create();x.advance(340*86400000);const future=await x.create(),filename=path.join(x.dataDir,'tls-certificate.json'),before=await readFile(filename,'utf8');x.advance(-340*86400000);
 const backup=filename+'.before-clock-repair-'+createHash('sha256').update(future.public.certificate).digest('hex')+'.json';await writeFile(backup,'retain unrelated file');await assert.rejects(x.create({repairClock:true}),/备份/);assert.equal(await readFile(backup,'utf8'),'retain unrelated file');assert.equal(await readFile(filename,'utf8'),before);
 await assert.rejects(x.create({repairClock:true,identityKey:keys().privateKey}),/身份/);assert.equal(await readFile(filename,'utf8'),before);
}));
