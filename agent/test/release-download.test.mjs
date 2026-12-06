import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,readdir,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Readable} from 'node:stream';
import {downloadReleaseArtifact} from '../release-download.mjs';
import {at,bytes,catalog,verified} from './fixtures/release-fixture.mjs';
async function temporary(run){const dir=await mkdtemp(path.join(os.tmpdir(),'launchpad-release-download-'));try{await run(dir);}finally{await rm(dir,{recursive:true,force:true});}}
const download=(destinationDir,options={})=>downloadReleaseArtifact({catalog:verified(),version:'1.0.3',target:'android-universal',installedBuild:200,installedSigner:'a'.repeat(64),destinationDir,at,fetcher:async()=>new Response(bytes,{headers:{'content-length':String(bytes.length)}}),...options});
test('verified bytes are streamed and atomically published without executing or overwriting an installer',async()=>temporary(async dir=>{
  let calls=0;const result=await download(dir,{fetcher:async(url,init)=>{calls++;assert.equal(init.redirect,'error');assert.equal(init.credentials,'omit');assert.equal(init.headers.Authorization,undefined);assert(url.startsWith('https://downloads.example.test/'));return new Response(bytes);}});
  assert.deepEqual(await readFile(result.path),bytes);assert.equal((await readdir(dir)).length,1);assert.equal(calls,1);
  await assert.rejects(download(dir),/已存在/);assert.deepEqual(await readFile(result.path),bytes);
}));
test('hash, truncation, oversized content and compressed data failures leave no installer or temporary file',async()=>temporary(async dir=>{
  for(const response of [()=>new Response(Buffer.alloc(bytes.length)),()=>new Response(bytes.subarray(0,-1)),()=>new Response(Buffer.concat([bytes,bytes])),()=>new Response(bytes,{headers:{'content-length':'999'}}),()=>new Response(bytes,{headers:{'content-encoding':'gzip'}})]){
    await assert.rejects(download(dir,{fetcher:async()=>response()}),/校验|大小|超过/);assert.deepEqual(await readdir(dir),[]);
  }
}));
test('redirect and uncertain network failure are not retried and partial files are removed',async()=>temporary(async dir=>{
  let requests=0;await assert.rejects(download(dir,{fetcher:async()=>{requests++;return new Response(null,{status:302,headers:{location:'https://other.test/install.apk'}});}}),/完整安装包/);assert.equal(requests,1);
  await assert.rejects(download(dir,{fetcher:async()=>{requests++;return new Response(Readable.toWeb(Readable.from((async function*(){yield bytes.subarray(0,3);throw new Error('fixture network loss');})())));}}),/network loss/);
  assert.equal(requests,2);assert.deepEqual(await readdir(dir),[]);
}));
test('cancelled and expired catalog requests never publish an installer',async()=>temporary(async dir=>{
  const cancellation=new AbortController();let calls=0;
  await assert.rejects(download(dir,{signal:cancellation.signal,fetcher:async()=>{calls++;return new Response(Readable.toWeb(Readable.from((async function*(){yield bytes.subarray(0,3);cancellation.abort(new Error('fixture cancelled'));yield bytes.subarray(3);})())));}}),/cancelled/);
  assert.deepEqual(await readdir(dir),[]);await assert.rejects(download(dir,{at:'2027-02-24T00:00:00.000Z',fetcher:async()=>{calls++;}}),/过期/);assert.equal(calls,1);
}));
test('a lower Android build, changed signer, forged catalog or unlisted version cannot begin a download',async()=>temporary(async dir=>{
  let calls=0;const fetcher=async()=>{calls++;return new Response(bytes);};
  for(const options of [{installedBuild:220},{installedSigner:null},{installedSigner:'b'.repeat(64)},{catalog:catalog()},{version:'9.0.0'},{minRevision:8}])await assert.rejects(download(dir,{...options,fetcher}));
  assert.equal(calls,0);assert.deepEqual(await readdir(dir),[]);
}));
test('an existing destination created during download is preserved on publication conflict',async()=>temporary(async dir=>{
  const value=verified(),artifact=value.releases.find(release=>release.version==='1.0.3').artifacts[0],filename=path.join(dir,artifact.fileName);
  await assert.rejects(download(dir,{catalog:value,fetcher:async()=>{await writeFile(filename,'retain other file');return new Response(bytes);}}),/EEXIST/);
  assert.equal(await readFile(filename,'utf8'),'retain other file');assert.deepEqual(await readdir(dir),[artifact.fileName]);
}));
