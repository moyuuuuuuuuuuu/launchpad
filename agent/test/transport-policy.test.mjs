import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,lstat,readdir,rm,symlink,mkdir} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {selectTransportPolicy,loadTransportPolicy} from '../transport-policy.mjs';

async function temporary(run){const dataDir=await mkdtemp(path.join(os.tmpdir(),'launchpad-transport-policy-'));try{await run(dataDir);}finally{await rm(dataDir,{recursive:true,force:true});}}
const load=(dataDir,options={})=>loadTransportPolicy({dataDir,version:'0.4.6-beta.1',...options});
test('formal builds always default to HTTPS and refuse a plaintext override',()=>{
  for(const version of ['1.0.0','0.5.0','2.10.0+build.123']){
    assert.deepEqual(selectTransportPolicy({version}),{scheme:'https',httpsRequired:true,policy:'formal'});
    assert.throws(()=>selectTransportPolicy({version,requested:'http'}),/正式版/);
  }
});
test('unmigrated Beta retains explicit compatibility while remembered HTTPS cannot be lowered',()=>{
  assert.equal(selectTransportPolicy({version:'0.4.6-beta.1'}).policy,'beta-legacy');
  assert.equal(selectTransportPolicy({version:'1.0.0-rc.1',requested:'https'}).scheme,'https');
  assert.equal(selectTransportPolicy({version:'0.4.6-beta.1',remembered:true}).scheme,'https');
  assert.throws(()=>selectTransportPolicy({version:'0.4.6-beta.1',remembered:true,requested:'http'}),/不能改回/);
});
test('unknown build versions and protocols fail instead of accidentally enabling compatibility',()=>{
  for(const version of [undefined,null,'','1.0','v1.0.0','01.0.0','1.0.0-01','1.0.0-','1.0.0+','1.0.0\n','x'.repeat(129)])assert.throws(()=>selectTransportPolicy({version}));
  for(const requested of [null,'','HTTPS','ftp',false])assert.throws(()=>selectTransportPolicy({version:'1.0.0',requested}));
});
test('a successful HTTPS intent is durably remembered before returning and does not rewrite on restart',async()=>temporary(async dir=>{
  const first=await load(dir,{requested:'https'}),filename=path.join(dir,'transport-policy.json');assert.equal(first.policy,'explicit');
  assert.deepEqual(JSON.parse(await readFile(filename,'utf8')),{schema:1,httpsRequired:true});const before=await lstat(filename);
  if(process.platform!=='win32')assert.equal(before.mode&0o777,0o600);
  assert.equal((await load(dir)).policy,'remembered');assert.equal((await lstat(filename)).mtimeMs,before.mtimeMs);
  await assert.rejects(load(dir,{requested:'http'}),/不能改回/);assert.equal((await lstat(filename)).mtimeMs,before.mtimeMs);
}));
test('old certificate presence migrates the floor without parsing or replacing the certificate',async()=>temporary(async dir=>{
  const filename=path.join(dir,'tls-certificate.json'),content='{preserve certificate for identity validation';await writeFile(filename,content);
  await assert.rejects(load(dir,{requested:'http'}),/不能改回/);assert.equal((await load(dir)).scheme,'https');assert.equal(await readFile(filename,'utf8'),content);
}));
test('corrupt, false or unknown policy records are preserved and never select HTTP',async()=>temporary(async dir=>{
  const filename=path.join(dir,'transport-policy.json');
  for(const content of ['{retain','null','[]',JSON.stringify({schema:1,httpsRequired:false}),JSON.stringify({schema:2,httpsRequired:true}),JSON.stringify({schema:1,httpsRequired:true,unknown:true}),'x'.repeat(4097)]){
    await writeFile(filename,content);for(const requested of [undefined,'http','https'])await assert.rejects(load(dir,{requested}),/原文件/);assert.equal(await readFile(filename,'utf8'),content);
  }
}));
test('storage failure stops startup without temporary artifacts or changing existing data',async()=>temporary(async dir=>{
  const filename=path.join(dir,'config.json');await writeFile(filename,'retained configuration');
  await assert.rejects(load(dir,{requested:'https',writeState:async()=>{throw new Error('disk full');}}),/无法保存/);
  assert.deepEqual(await readdir(dir),['config.json']);assert.equal(await readFile(filename,'utf8'),'retained configuration');
  assert.equal((await load(dir,{requested:'https'})).scheme,'https');
}));
test('plain Beta does not write a false floor, and future formal startup persists the upgrade',async()=>temporary(async dir=>{
  assert.equal((await load(dir)).scheme,'http');assert.deepEqual(await readdir(dir),[]);
  assert.equal((await load(dir,{version:'1.0.0'})).scheme,'https');assert.equal((await load(dir)).scheme,'https');
}));
test('policy symlinks and directories are preserved and refuse startup',{skip:process.platform==='win32'},async()=>temporary(async dir=>{
  const target=path.join(dir,'keep'),filename=path.join(dir,'transport-policy.json');await writeFile(target,'preserve');await symlink(target,filename);
  await assert.rejects(load(dir),/原文件/);assert((await lstat(filename)).isSymbolicLink());assert.equal(await readFile(target,'utf8'),'preserve');
  await rm(filename);await mkdir(filename);await assert.rejects(load(dir),/原文件/);assert((await lstat(filename)).isDirectory());
}));
