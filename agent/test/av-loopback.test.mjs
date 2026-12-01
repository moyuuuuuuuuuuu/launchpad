import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {access} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';

test('Mac free speaker helper resamples generated audio into bounded PCM frames and exits on disable', async t => {
  const file=fileURLToPath(new URL('../native/av/av-audio-helper',import.meta.url));
  if(process.platform!=='darwin'||!await access(file).then(()=>true,()=>false)){t.skip('Mac native helper is not built on this host');return;}
  // This mode uses only a generated 44.1kHz oscillator, never a system audio tap.
  const child=spawn(file,['--speaker-test-signal'],{stdio:['pipe','pipe','pipe']});
  let bytes=Buffer.alloc(0),errors='';
  let closing;
  child.stdout.on('data',chunk=>{bytes=Buffer.concat([bytes,chunk]);assert.ok(bytes.length<2000000);closing ||= setTimeout(()=>child.stdin.end(),650);});
  child.stderr.on('data',chunk=>errors+=chunk);
  const timeout=setTimeout(()=>child.kill('SIGKILL'),8000);t.after(()=>{clearTimeout(timeout);clearTimeout(closing);child.kill();});
  const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});
  assert.equal(code,0,errors);
  let frames=0,peak=0,offset=0,ready=0;
  while(offset<bytes.length){
    assert.ok(bytes.length-offset>=5);if(bytes[offset]===4){assert.equal(bytes.readUInt32LE(offset+1),0);ready++;offset+=5;continue;}assert.equal(bytes[offset],2);
    const size=bytes.readUInt32LE(offset+1);assert.ok(size>0&&size<=16384&&size%8===0);offset+=5;
    assert.ok(offset+size<=bytes.length);
    for(let n=0;n<size;n+=4){const value=bytes.readFloatLE(offset+n);assert.ok(Number.isFinite(value));peak=Math.max(peak,Math.abs(value));}
    offset+=size;frames++;
  }
  assert.equal(ready,1);assert.ok(frames>10,'continuous 48kHz stereo packets');assert.ok(peak>.02,'real nonzero generated audio');
});
