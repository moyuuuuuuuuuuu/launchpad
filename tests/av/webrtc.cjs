const {app,BrowserWindow,ipcMain}=require('electron');
const path=require('node:path'),assert=require('node:assert/strict');
const desktop=path.resolve(__dirname,'../../desktop');
app.commandLine.appendSwitch('allow-loopback-in-peer-connection');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
let host,peer,micPeak=0,micPackets=0,cameraFrames=0,speakerTimer,recentMic=[];
const requests=new Map();let serial=0;
ipcMain.on('av:reply',(_,id,result,error)=>{const p=requests.get(id);if(!p)return;clearTimeout(p.timer);requests.delete(id);error?p.reject(new Error(error)):p.resolve(result);});
ipcMain.on('av:microphone',(_,id,pcm)=>{micPackets++;let peak=0;for(const sample of pcm)peak=Math.max(peak,Math.abs(sample));micPeak=Math.max(micPeak,peak);recentMic.push(peak);if(recentMic.length>16)recentMic.shift();});
ipcMain.on('av:camera',(_,id,rgba)=>{assert.equal(rgba.byteLength,1280*720*4);cameraFrames++;});
function task(command,data){return new Promise((resolve,reject)=>{const rpcId=String(++serial);const timer=setTimeout(()=>{requests.delete(rpcId);reject(new Error('Worker timeout'));},14000);requests.set(rpcId,{resolve,reject,timer});host.webContents.send('av:task',{rpcId,command,...data});});}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function until(check,label){for(let i=0;i<80;i++){if(await check())return;await sleep(100);}throw new Error('Timed out: '+label);}
app.whenReady().then(async()=>{
  try{
    host=new BrowserWindow({show:false,webPreferences:{preload:path.join(desktop,'av-host-preload.cjs'),sandbox:true,contextIsolation:true,backgroundThrottling:false,autoplayPolicy:'no-user-gesture-required'}});
    peer=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,backgroundThrottling:false,autoplayPolicy:'no-user-gesture-required'}});
    for(const [name,win] of [['host',host],['peer',peer]])win.webContents.on('console-message',event=>{if(event.level==='error')process.stderr.write(name+': '+event.message+'\n');});
    await Promise.all([host.loadFile(path.join(desktop,'av-host.html')),peer.loadFile(path.join(__dirname,'peer.html'))]);
    const ids={microphone:'1'.repeat(24),camera:'2'.repeat(24),speaker:'3'.repeat(24)};
    for(const channel of ['camera','microphone','speaker']){
      const offer=await peer.webContents.executeJavaScript(`avTest.offer(${JSON.stringify(channel)})`);
      const answer=await task('open',{id:ids[channel],channels:[channel],offer});
      await peer.webContents.executeJavaScript(`avTest.answer(${JSON.stringify(channel)},${JSON.stringify(answer)})`);
    }
    let frame=0;speakerTimer=setInterval(()=>{const pcm=new Float32Array(960);for(let i=0;i<480;i++){const value=Math.sin((frame+i)*2*Math.PI*330/48000)*.12;pcm[i*2]=pcm[i*2+1]=value;}frame+=480;host.webContents.send('av:speaker',ids.speaker,pcm);},10);
    await until(()=>micPeak>.01&&cameraFrames>=3,'generated microphone and camera over real WebRTC');
    await until(()=>peer.webContents.executeJavaScript('avTest.speakerPeak()>.01'),'speaker PCM to WebRTC to playback');
    await task('mute',{id:ids.microphone,muted:true});
    await until(()=>recentMic.length>=8&&recentMic.slice(-8).every(v=>v<.0001),'mute delivers silence');
    await task('mute',{id:ids.microphone,muted:false});
    await until(()=>recentMic.slice(-4).some(v=>v>.01),'unmute restores microphone samples');
    await task('close',{id:ids.microphone});const before=cameraFrames,packets=micPackets;await sleep(700);
    assert.ok(cameraFrames>=before+3,'camera continues after microphone closes');
    assert.ok(micPackets<=packets+1,'microphone packets stop');
    assert.equal((await task('status',{id:ids.camera})).state,'connected');
    assert.equal((await task('status',{id:ids.microphone})).state,'closed');
    console.log(JSON.stringify({result:'passed',microphonePeak:micPeak,cameraFrames,speakerPeak:await peer.webContents.executeJavaScript('avTest.speakerPeak()'),independentClose:true,muteAndResume:true,source:'generated oscillator and canvas; no physical capture'}));
    clearInterval(speakerTimer);await peer.webContents.executeJavaScript('avTest.close()');await task('close',{id:ids.camera});await task('close',{id:ids.speaker});
    host.destroy();peer.destroy();app.exit(0);
  }catch(error){console.error(error.stack);console.error({micPeak,micPackets,cameraFrames});try{console.error(JSON.stringify(await peer.webContents.executeJavaScript('avTest.debug()')));}catch{}for(const channel of ['camera','microphone','speaker'])try{console.error(channel,await task('status',{id:({'camera':'2','microphone':'1','speaker':'3'})[channel].repeat(24)}));}catch{}clearInterval(speakerTimer);host?.destroy();peer?.destroy();app.exit(1);}
});
