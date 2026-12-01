import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
const {createAVInstaller}=createRequire(import.meta.url)('../../desktop/av-install.cjs');
async function fixture(t, options={}) {
  const resources=await mkdtemp(path.join(tmpdir(),'launchpad-av-install-'));
  t.after(()=>rm(resources,{recursive:true,force:true}));
  const dir=path.join(resources,'agent/native/av/windows/bin');await mkdir(dir,{recursive:true});
  const names=['av-helper.exe','LaunchpadAVSetup.exe','LaunchpadCamera.dll','LaunchpadAudio.sys','LaunchpadAudio.inf','LaunchpadAudio.cat'];
  const sha256={};for(const name of names){const bytes=Buffer.from('test fixture '+name);await writeFile(path.join(dir,name),bytes);sha256[name]=createHash('sha256').update(bytes).digest('hex');}
  // Fake metadata and bytes are used only with a fake process launcher.
  await writeFile(path.join(dir,'manifest.json'),'\uFEFF'+JSON.stringify({version:1,platform:'win32',arch:'x64',releaseSigned:true,sha256}));
  const launched=[];
  const installer=createAVInstaller({resources,platform:'win32',arch:'x64',windowsBuild:26100,run:(...args)=>{const child=new EventEmitter();child.stderr=new EventEmitter();launched.push({args,child});return child;},...options});
  return{installer,dir,launched};
}
test('installer accepts only bundled fixed components and deduplicates audio installation',async t=>{
  const {installer,launched}=await fixture(t);
  assert.equal((await installer.state('microphone')).canInstall,true);
  await assert.rejects(installer.install('../anything'),/无效/);
  await installer.install('microphone');await installer.install('microphone');assert.equal(launched.length,1);
  assert.equal(path.basename(launched[0].args[0]),'av-helper.exe');assert.deepEqual(launched[0].args[1],['--install-audio']);
  launched[0].child.emit('exit',1223);assert.equal((await installer.state('microphone')).state,'cancelled');
});
test('tampered or incomplete payload cannot launch the installer even after a cached successful probe',async t=>{
  const {installer,dir,launched}=await fixture(t);await installer.state('camera');
  await writeFile(path.join(dir,'LaunchpadCamera.dll'),'tampered');
  await assert.rejects(installer.install('camera'),/已签名/);assert.equal(launched.length,0);
});
test('existing camera activates without another elevated install and a reboot is surfaced',async t=>{
  const {installer,launched}=await fixture(t);
  await installer.install('camera',true);assert.deepEqual(launched[0].args[1],['--activate-camera']);launched[0].child.emit('exit',0);
  await installer.install('microphone');launched[1].child.emit('exit',3010);
  assert.equal((await installer.state('microphone')).state,'restart');
});
test('Windows 10 supports audio but does not offer the Windows 11 camera installer',async t=>{
  const {installer}=await fixture(t,{windowsBuild:19045});
  assert.equal((await installer.state('microphone')).canInstall,true);assert.equal((await installer.state('camera')).canInstall,false);
  await assert.rejects(installer.install('camera'),/已签名/);
});

test('system sound sharing never offers or starts an audio driver installer', async t=>{
 const {installer,launched}=await fixture(t);assert.equal((await installer.state('speaker')).canInstall,false);
 await assert.rejects(installer.install('speaker'),/无需安装驱动/);assert.equal(launched.length,0);
});
