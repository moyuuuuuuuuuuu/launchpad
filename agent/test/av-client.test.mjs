import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
const source = await readFile(new URL('../../web/av-transport.js', import.meta.url), 'utf8');
const until = async condition => { for(let i=0;i<200;i++){if(condition())return;await new Promise(r=>setImmediate(r));}assert.fail('client did not settle'); };
const missing = {available:false,installation:{canInstall:true}};
function fixture(t, media, overrides = {}) {
  const peers=[],tracks=[],states={},calls=[];
  class Peer extends EventTarget {
    constructor(){super();this.iceGatheringState='complete';this.connectionState='new';peers.push(this);}
    addTrack(track){this.track=track;}addTransceiver(){}
    async createOffer(){return {type:'offer',sdp:'v=0\na=fingerprint:sha-256 00:11\n'};}
    async setLocalDescription(value){this.localDescription=value;}
    async setRemoteDescription(){this.connectionState='connected';this.onconnectionstatechange?.();}
    close(){this.connectionState='closed';}
  }
  const trackStream=kind=>{const track={kind,stopped:false,stop(){this.stopped=true;}};tracks.push(track);return{getTracks:()=>[track]};};
  const window={RTCPeerConnection:Peer};
  const context=vm.createContext({window,navigator:{mediaDevices:{}},document:{},console,AbortController,EventTarget,MediaStream:class{},setTimeout,clearTimeout,setInterval,clearInterval});
  vm.runInContext(source,context);
  const hosts=[{id:'one',address:'http://127.0.0.1',token:'a'},{id:'two',address:'http://127.0.0.2',token:'b'}];
  const transport=window.createLaunchpadAVTransport({hosts:()=>hosts,Peer,heartbeatMs:60000,onState:(channel,value)=>states[channel]=value,mediaDevices:{getUserMedia:async options=>media?media(options,trackStream):trackStream(options.video?'video':'audio')},request:async(endpoint,method,body,host)=>{calls.push({endpoint,method,body,host});if(endpoint==='av'&&method==='GET')return{capabilities:Object.fromEntries(['camera','microphone','speaker'].map(c=>[c,{available:true}]))};if(method==='POST')return{state:'connected',id:String(calls.length).padStart(24,'0'),answer:'v=0\n'};return{ok:true};},...overrides});
  t.after(()=>transport.close());
  return{transport,peers,tracks,states,calls,trackStream};
}
test('turning microphone off leaves the existing camera track and peer running',async t=>{
  const {transport,peers,tracks,states,calls}=fixture(t);
  const p={microphoneEnabled:true,microphoneHostId:'one',cameraEnabled:true,cameraHostId:'one'};
  transport.reconcile(p);await until(()=>states.camera?.state==='connected'&&states.microphone?.state==='connected');
  const camera=peers.find(p=>p.track.kind==='video'),video=tracks.find(t=>t.kind==='video');
  transport.reconcile({...p,microphoneEnabled:false});await until(()=>states.microphone?.state==='off');
  assert.equal(camera.connectionState,'connected');assert.equal(video.stopped,false);
  assert.equal(tracks.find(t=>t.kind==='audio').stopped,true);
  assert.equal(calls.filter(c=>c.method==='DELETE').length,1);
});
test('switching the microphone host does not reconnect camera',async t=>{
  const {transport,peers,states,calls}=fixture(t);
  const p={microphoneEnabled:true,microphoneHostId:'one',cameraEnabled:true,cameraHostId:'one'};
  transport.reconcile(p);await until(()=>states.camera?.state==='connected'&&states.microphone?.state==='connected');
  const camera=peers.find(p=>p.track.kind==='video');transport.reconcile({...p,microphoneHostId:'two'});
  await until(()=>peers.length===3&&peers[2].connectionState==='connected');
  assert.equal(camera.connectionState,'connected');assert.equal(calls.filter(c=>c.endpoint==='av'&&c.method==='POST'&&c.body.channels[0]==='camera').length,1);
  assert.equal(calls.filter(c=>c.endpoint==='av'&&c.method==='POST'&&c.body.channels[0]==='microphone').at(-1).host.id,'two');
});
test('a permission prompt resolving after disable immediately stops the acquired track',async t=>{
  let release,requested=false;
  const f=fixture(t,async(_,stream)=>{requested=true;await new Promise(r=>release=r);return stream('audio');});
  f.transport.reconcile({microphoneEnabled:true,microphoneHostId:'one'});await until(()=>requested);
  f.transport.reconcile({microphoneEnabled:false});release();await until(()=>f.tracks[0]?.stopped);
  assert.equal(f.calls.some(c=>c.method==='POST'),false);assert.equal(f.peers.length,0);
});
test('camera permission denial does not stop an already connected microphone',async t=>{
  const f=fixture(t,async(options,stream)=>{if(options.video)throw Object.assign(new Error('denied'),{name:'NotAllowedError'});return stream('audio');});
  f.transport.reconcile({microphoneEnabled:true,microphoneHostId:'one'});await until(()=>f.states.microphone?.state==='connected');
  f.transport.reconcile({microphoneEnabled:true,microphoneHostId:'one',cameraEnabled:true,cameraHostId:'one'});await until(()=>f.states.camera?.state==='error');
  assert.equal(f.peers.length,1);assert.equal(f.peers[0].connectionState,'connected');assert.equal(f.tracks[0].stopped,false);
  assert.match(f.states.camera.error,/相机.*权限/);
});
test('declining component installation never captures or negotiates media', async t => {
  const calls=[];
  const f=fixture(t,undefined,{onNeedsInstall:async()=>false,request:async(...args)=>{calls.push(args);return{capabilities:{microphone:missing}};}});
  f.transport.reconcile({microphoneEnabled:true,microphoneHostId:'one'});
  await until(()=>f.states.microphone?.state==='cancelled');
  assert.equal(f.tracks.length,0);assert.equal(f.peers.length,0);assert.equal(calls.length,1);
});
test('free speaker sharing negotiates without capturing a microphone or invoking an installer', async t => {
  const f=fixture(t);
  f.transport.reconcile({speakerEnabled:true,speakerHostId:'one'});
  await until(()=>f.states.speaker?.state==='connected');
  assert.equal(f.tracks.length,0);
  assert.equal(f.calls.some(c=>c.endpoint==='av/install'),false);
  assert.equal(f.calls.filter(c=>c.method==='POST'&&c.endpoint==='av').length,1);
  f.transport.reconcile({speakerEnabled:false});await until(()=>f.states.speaker?.state==='off');
  assert.equal(f.peers[0].connectionState,'closed');
});
test('installation finishes before capture and keeps the existing camera connected', async t => {
  let installed=false,ready=false,confirmation;
  const f=fixture(t,undefined,{
    installPollMs:1,onNeedsInstall:()=>new Promise(r=>confirmation=r),
    request:async(endpoint,method)=>{
      if(endpoint==='av'&&method==='GET')return{capabilities:{camera:{available:true},microphone:ready?{available:true}:missing}};
      if(endpoint==='av/install'){installed=true;return{status:'started'};}
      return{state:'connected',id:'a'.repeat(24),answer:'v=0\n'};
    },
  });
  f.transport.reconcile({cameraEnabled:true,cameraHostId:'one'});await until(()=>f.states.camera?.state==='connected');
  const camera=f.peers[0];
  f.transport.reconcile({cameraEnabled:true,cameraHostId:'one',microphoneEnabled:true,microphoneHostId:'one'});
  await until(()=>confirmation);assert.equal(f.tracks.length,1);assert.equal(installed,false);
  confirmation(true);await until(()=>installed);assert.equal(f.tracks.length,1);assert.equal(camera.connectionState,'connected');
  ready=true;await new Promise(r=>setTimeout(r,5));await until(()=>f.states.microphone?.state==='connected');
  assert.equal(f.tracks.length,2);assert.equal(f.peers[0],camera);assert.equal(camera.connectionState,'connected');
});
test('disabling during the installation confirmation cannot launch an installer', async t => {
  let confirmation,posts=0;
  const f=fixture(t,undefined,{onNeedsInstall:()=>new Promise(r=>confirmation=r),request:async(_,method)=>{if(method==='POST')posts++;return{capabilities:{camera:missing}};}});
  f.transport.reconcile({cameraEnabled:true,cameraHostId:'one'});await until(()=>confirmation);
  f.transport.reconcile({cameraEnabled:false});confirmation(true);await until(()=>f.states.camera?.state==='off');
  assert.equal(posts,0);assert.equal(f.tracks.length,0);
});
