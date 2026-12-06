import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { webcrypto } from 'node:crypto';
import { createAgent } from '../server.mjs';
import { createHistory } from '../history.mjs';
import { serviceComputer, privateIPv4 } from '../discovery.mjs';
import { operationError } from '../errors.mjs';
import Connection from '../../web/connection.js';

const temporary = async (fn) => { const dir = await mkdtemp(path.join(os.tmpdir(),'launchpad-v3-')); try { return await fn(dir); } finally { await rm(dir,{recursive:true,force:true}); } };
const platform = {
  system:{os:'mac',name:'V3 test'},actions:['lock'],
  listInstalledApps:async()=>[{id:'ok',name:'App success',target:'/ok.app'},{id:'bad',name:'App failure',target:'/bad.app'}],
  getAudio:async()=>({available:true,volume:30,muted:false}),getMetrics:async()=>({cpu:17,memoryUsed:1024,memoryTotal:4096}),
  launchApp:async app => { if (app.id==='bad') throw new Error('Command failed: private/file/path'); return {mode:'activated'}; },
  isAppRunning:async()=>true,performAction:async()=>{}
};
async function start(dir) { const agent = await createAgent({dataDir:dir,platform,discovery:false,pairCode:'123456'}); await new Promise(r=>agent.server.listen(0,'127.0.0.1',r)); return {agent,url:'http://127.0.0.1:'+agent.server.address().port}; }
const close = agent => new Promise(r=>agent.server.close(r));
const call = async (url,route,token,body,method = body ? 'POST' : 'GET') => fetch(url+'/api/'+route,{method,headers:{...(token?{Authorization:'Bearer '+token}:{}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});

test('computer history records success, activation and failure, persists across service restart',async()=>temporary(async dir=>{
  let {agent,url}=await start(dir);
  try {
    const auth=await(await call(url,'pair',null,{code:'123456'})).json(),token=auth.token;
    assert.equal((await call(url,'history')).status,401);
    assert.equal((await call(url,'history',null,null,'DELETE')).status,401);
    assert.equal((await call(url,'launch',token,{appId:'ok'})).status,200);
    const failure=await call(url,'launch',token,{appId:'bad'});assert.equal(failure.status,400);assert.ok(!(await failure.json()).error.includes('private/file/path'));
    let data=await(await call(url,'history',token)).json();assert.equal(data.total,2);assert.equal(data.entries[0].status,'failure');assert.equal(data.entries[1].mode,'activated');
    assert.equal((await(await call(url,'history?appId=ok&status=success',token)).json()).total,1);
    const originalId=agent.info().id,originalKey=agent.info().publicKey;
    await close(agent);({agent,url}=await start(dir));assert.equal(agent.info().id,originalId);assert.deepEqual(agent.info().publicKey,originalKey);
    data=await(await call(url,'history',token)).json();assert.equal(data.total,2);
    assert.equal((await(await call(url,'app-state?appId=ok',token)).json()).running,true);
    assert.equal((await(await call(url,'status',token)).json()).metrics.cpu,17);
    await call(url,'history',token,null,'DELETE');assert.equal((await(await call(url,'history',token)).json()).total,0);
  } finally {await close(agent);}
}));

test('discovered computer proof validates pinned key and rejects stale challenges or substituted identity',async()=>temporary(async dir=>{
  const {agent,url}=await start(dir);
  try {
    const nonce='a'.repeat(64),response=await(await call(url,'info?challenge='+nonce)).json();
    assert.equal(await Connection.verifyIdentity(agent.info().publicKey,agent.info().id,nonce,response,webcrypto),true);
    assert.equal(await Connection.verifyIdentity(agent.info().publicKey,agent.info().id,'b'.repeat(64),response,webcrypto),false);
    assert.equal(await Connection.verifyIdentity(agent.info().publicKey,'substituted',nonce,response,webcrypto),false);
    assert.equal(await Connection.verifyIdentity(null,agent.info().id,nonce,response,webcrypto),false);
    assert.equal((await call(url,'info?challenge=invalid')).status,400);
    const disk=await readFile(path.join(dir,'config.json'),'utf8');assert.ok(disk.includes('PRIVATE KEY'));assert.ok(!JSON.stringify(response).includes('PRIVATE KEY'));
  } finally {await close(agent);}
}));

test('history serializes concurrent launches and keeps newest records on restart',async()=>temporary(async dir=>{
  const history=await createHistory(dir);
  await Promise.all(Array.from({length:25},(_,i)=>history.add({appId:String(i),name:'App '+i,status:'success',mode:'launched'})));
  const reloaded=await createHistory(dir);assert.equal(reloaded.list().total,25);assert.equal(reloaded.list().entries[0].name,'App 24');assert.equal(new Set(reloaded.list().entries.map(e=>e.id)).size,25);
}));

test('unreadable history is preserved instead of overwritten',async()=>temporary(async dir=>{
  const file=path.join(dir,'launch-history.json');await writeFile(file,'broken history');await assert.rejects(()=>createHistory(dir));assert.equal(await readFile(file,'utf8'),'broken history');
}));

test('discovery accepts private IPv4 services and rejects invalid endpoints',()=>{
  const service={txt:{id:'a'.repeat(24),name:'Desktop',os:'mac',version:'0.3.0'},addresses:['fe80::1','192.168.1.40'],port:43120};
  assert.equal(serviceComputer(service).address,'http://192.168.1.40:43120');
  assert.equal(serviceComputer({...service,txt:{...service.txt,scheme:'https'}}).address,'https://192.168.1.40:43120');
  assert.equal(serviceComputer({...service,txt:{...service.txt,scheme:'ftp'}}),null);
  const hinted=serviceComputer({...service,txt:{...service.txt,scheme:'https',keyx:'A'.repeat(43),keyy:'A'.repeat(43)}});assert.equal(hinted.publicKey,undefined);assert.equal(hinted.unverifiedIdentity.id,service.txt.id);assert.equal(hinted.unverifiedIdentity.publicKey.x,'A'.repeat(43));
  assert.equal(serviceComputer({...service,txt:{...service.txt,scheme:'https',keyx:'bad',keyy:'bad'}}).unverifiedIdentity,undefined);
  assert.equal(Connection.privateAddress('https://192.168.1.40:43120'),true);
  assert.equal(serviceComputer({...service,addresses:['8.8.8.8']}),null);
  assert.equal(serviceComputer({...service,port:99999}),null);
  assert.equal(serviceComputer({...service,txt:{id:'invalid'}}),null);
  assert.equal(privateIPv4('192.168.999.1'),false);
  for(const invalid of ['http://8.8.8.8:43120','http://192.168.1.2/api','http://user:pass@192.168.1.2','javascript:alert(1)'])assert.equal(Connection.privateAddress(invalid),false);
});

test('system permission failures have actionable messages without command dumps',()=>{
  const message=operationError(new Error('Command failed: /usr/bin/osascript System Events 不允许发送按键 (1002)'));
  assert.ok(message.includes('辅助功能'));assert.ok(!message.includes('/usr/bin/'));
  assert.ok(!operationError(new Error('Command failed: /Applications/Apifox.app'),'launch').includes('Command failed'));
});
