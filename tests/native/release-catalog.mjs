import {generateKeyPairSync,sign} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {catalog,releaseKeys,signed} from '../../agent/test/fixtures/release-fixture.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..'),temporary=await mkdtemp(path.join(os.tmpdir(),'launchpad-release-native-'));
const run=(command,args)=>{const result=spawnSync(command,args,{cwd:root,env:process.env,encoding:'utf8',timeout:60000,maxBuffer:8192});if(result.error)throw result.error;assert.equal(result.status,0,result.stderr);return result.stdout;};
const raw=(value,key=releaseKeys.privateKey,keyId='release-test',prefix='lpr1')=>{const message=prefix+'.'+keyId+'.'+Buffer.from(JSON.stringify(value)).toString('base64url');return message+'.'+sign('sha256',Buffer.from(message),{key,dsaEncoding:'ieee-p1363'}).toString('base64url');};
try{
 if(process.platform!=='darwin'||!process.env.JAVA_HOME||!process.env.DEVELOPER_DIR)throw new Error('请显式指定保留的 JDK 与 CommandLineTools');
 const rotated=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),wrong=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),tokens={valid:signed(),older:raw({...catalog(),revision:6}),newer:raw({...catalog(),revision:8}),higher:raw({...catalog(),revision:9}),conflict:raw({...catalog(),expiresAt:'2027-02-23T00:00:00.000Z'}),wrong:raw(catalog(),wrong.privateKey),unknown:raw(catalog(),releaseKeys.privateKey,'unknown'),'license-prefix':raw(catalog(),releaseKeys.privateKey,'release-test','lp2'),boolean:raw({...catalog(),revision:true}),fraction:raw({...catalog(),revision:7.5}),extra:raw({...catalog(),unknown:true}),rotated:raw({...catalog(),revision:10},rotated.privateKey,'rotated'),floor:raw({...catalog(),revision:11},rotated.privateKey,'rotated')};
 const pem=releaseKeys.publicKey.export({type:'spki',format:'pem'}),fixture=path.join(temporary,'fixture.json');await writeFile(fixture,JSON.stringify({config:{schema:1,minimumRevision:1,serviceOrigin:'https://license.example.test',allowedDownloadOrigins:['https://downloads.example.test']},keys:{'release-test':pem},rotatedKeys:{rotated:rotated.publicKey.export({type:'spki',format:'pem'})},tokens}));
 const publicFile=path.join(temporary,'public.pem'),tokenFile=path.join(temporary,'catalog.lpr');await writeFile(publicFile,pem);await writeFile(tokenFile,tokens.valid);
 run(path.join(process.env.JAVA_HOME,'bin/javac'),['-d',temporary,'android/app/src/main/java/com/moyuu/launchpad/EcdsaFormat.java','android/app/src/main/java/com/moyuu/launchpad/ReleaseSignature.java','tests/native/ReleaseSignatureFixture.java']);
 const java=JSON.parse(run(path.join(process.env.JAVA_HOME,'bin/java'),['-cp',temporary,'com.moyuu.launchpad.ReleaseSignatureFixture',publicFile,tokenFile]));assert.deepEqual(java,{verified:1,rejected:8});
 const executable=path.join(temporary,'swift-release');run('swiftc',['-swift-version','5','ios/ClientCore.swift','tests/native/ReleaseCatalogFixture.swift','-o',executable]);const swift=JSON.parse(run(executable,[fixture]));assert(swift.checks>=25);assert.equal(swift.revision,11);
 console.log('Native release trust passed: Java 9 signature/protocol/root checks; Swift '+swift.checks+' verification, revision, time, storage-failure, cross-window and root-rotation checks. No real Keychain, account or pairing data used.');
}finally{await rm(temporary,{recursive:true,force:true});}
