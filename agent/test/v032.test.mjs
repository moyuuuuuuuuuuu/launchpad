import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {powershellArguments,launchResult} from '../windows-shell.mjs';
import {createDiscovery} from '../discovery.mjs';
import {createServicePower} from '../../desktop/service-power.cjs';

test('Windows shell round-trips Chinese paths and forces redirected UTF-8; launch warnings stay in JS',()=>{
 const script="$path='C:\\游戏\\永劫无间.exe'; @{name='永劫无间'} | ConvertTo-Json -Compress";
 const args=powershellArguments(script),decoded=Buffer.from(args.at(-1),'base64').toString('utf16le');
 assert.ok(decoded.endsWith(script)); assert.match(decoded,/\[Console\]::OutputEncoding=\[System.Text.UTF8Encoding\]::new\(\$false\)/);
 assert.deepEqual(launchResult({mode:'activated',focused:true}),{mode:'activated'});
 assert.match(launchResult({mode:'launched',focused:false}).warning,/尚未确认应用窗口已置前/);
 assert.equal(launchResult({mode:'launched',focused:false}).warningCode,'window-pending');
});

test('discovery advertises via both LAN adapters with .local hosts and releases sockets on refresh',()=>{
 const clients=[];
 class FakeBonjour {
  constructor(options){this.options=options;this.stopped=false;clients.push(this);}
  publish(options){this.published=options;return new EventEmitter();}
  find(options,onup){this.onup=onup;this.browser=new EventEmitter();this.browser.stop=()=>this.stopped=true;return this.browser;}
  destroy(){this.destroyed=true;}
 }
 let interfaces={ethernet:[{family:'IPv4',internal:false,address:'192.168.31.8'}],virtual:[{family:'IPv4',internal:false,address:'172.20.0.1'}],loopback:[{family:'IPv4',internal:true,address:'127.0.0.1'}]};
 const info={id:'a'.repeat(24),os:'windows',name:'Windows 中文电脑',version:'0.3.2'};
 const discovery=createDiscovery(info,43120,()=>{},{Bonjour:FakeBonjour,networkInterfaces:()=>interfaces});
 try {
  assert.deepEqual(clients.map(c=>c.options.interface).sort(),['172.20.0.1','192.168.31.8']);
  for(const c of clients){assert.match(c.published.host,/\.local$/);assert.equal(c.options.bind,'0.0.0.0');assert.equal(c.published.probe,false);}
  const remote={txt:{id:'b'.repeat(24),name:'Other PC',os:'windows'},addresses:['192.168.31.9'],port:43120};
  for(const c of clients)c.onup(remote);
  clients[0].browser.emit('down',remote);
  assert.ok(discovery.list().some(c=>c.id===remote.txt.id));
  interfaces={wifi:[{family:'IPv4',internal:false,address:'192.168.31.10'}]};discovery.refresh();
  assert.ok(clients.slice(0,2).every(c=>c.destroyed&&c.stopped));
  assert.equal(discovery.list()[0].address,'http://192.168.31.10:43120');
  info.transport={scheme:'https'};info.publicKey={kty:'EC',crv:'P-256',x:'A'.repeat(43),y:'A'.repeat(43)};discovery.refresh();
  assert.equal(clients.at(-1).published.txt.scheme,'https');assert.equal(clients.at(-1).published.txt.keyx,info.publicKey.x);assert.deepEqual(discovery.list()[0].unverifiedIdentity,{id:info.id,publicKey:info.publicKey});
  assert.equal(discovery.list()[0].address,'https://192.168.31.10:43120');
 }finally{discovery.close();}
 assert.ok(clients.every(c=>c.destroyed));
});

test('service keepalive allows display sleep, is idempotent, and releases its assertion on shutdown',()=>{
 const calls=[],ids=new Set();let next=0;
 const blocker={isStarted:id=>ids.has(id),start:type=>{calls.push(type);ids.add(++next);return next;},stop:id=>ids.delete(id)};
 const power=createServicePower(blocker);power.update(true);power.update(true);
 assert.deepEqual(calls,['prevent-app-suspension']);assert.equal(power.active,true);
 power.update(false);assert.equal(ids.size,0);assert.equal(power.active,false);
 power.update(true);power.update(false);assert.equal(ids.size,0);
});

test('host display name requires pairing, validates input and persists without changing computer identity',async()=>{
 const {createAgent}=await import('../server.mjs');const {mkdtemp,rm}=await import('node:fs/promises');const os=await import('node:os');const path=await import('node:path');
 const dir=await mkdtemp(path.join(os.tmpdir(),'launchpad-rename-'));let agent;
 const platform={system:{os:'windows',name:'Original PC'},actions:[],listInstalledApps:async()=>[],getAudio:async()=>({available:false})};
 const start=async()=>{agent=await createAgent({dataDir:dir,platform,discovery:false,pairCode:'123456'});await new Promise(r=>agent.server.listen(0,'127.0.0.1',r));return 'http://127.0.0.1:'+agent.server.address().port;};
 const stop=()=>new Promise(r=>agent.server.close(r));
 try{
  let base=await start();const original=agent.info();
  const post=(route,body,token)=>fetch(base+'/api/'+route,{method:'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(body)});
  assert.equal((await post('name',{name:'Forbidden'})).status,401);
  const {token}=await(await post('pair',{code:'123456'})).json();
  assert.equal((await post('name',{name:' '} ,token)).status,400);
  assert.equal((await post('name',{name:'a'.repeat(81)},token)).status,400);
  assert.equal((await post('name',{name:'书房游戏电脑'},token)).status,200);
  await stop();base=await start();
  assert.equal(agent.info().name,'书房游戏电脑');assert.equal(agent.info().id,original.id);assert.deepEqual(agent.info().publicKey,original.publicKey);
 }finally{if(agent?.server.listening)await stop();await rm(dir,{recursive:true,force:true});}
});
