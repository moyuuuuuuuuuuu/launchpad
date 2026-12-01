import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {once} from 'node:events';
import {powershellArguments,launchResult} from '../windows-shell.mjs';

test('unconfirmed window activation never returns a success-only message',()=>{
  const result=launchResult({mode:'activated',focused:false});
  assert.equal(result.warningCode,'window-pending');
  assert.match(result.warning,/尚未确认/);
  assert.equal(launchResult({mode:'activated',focused:true}).warning,undefined);
});

test('Windows worker acknowledges streaming input and exits on idle without EOF',{skip:process.platform!=='win32',timeout:16000},async()=>{
  const source=await readFile(new URL('../switcher-windows.ps1',import.meta.url),'utf8');
  const worker=spawn('powershell.exe',powershellArguments(source),{windowsHide:true,stdio:['pipe','pipe','pipe']});
  let output='',errors='';
  worker.stdout.on('data',data=>{output+=data;});worker.stderr.on('data',data=>{errors+=data;});worker.stdin.on('error',()=>{});
  const exited=once(worker,'exit');
  try{
    // Ping compiles and exercises the actual transport without injecting any keys.
    worker.stdin.write('{"id":1,"command":"ping"}\n');
    await Promise.race([new Promise(resolve=>{const check=setInterval(()=>{if(output.includes('"id":1')){clearInterval(check);resolve();}},10);check.unref();}),new Promise((_,reject)=>{const timer=setTimeout(()=>reject(new Error('Worker did not acknowledge open stdin: '+errors)),4000);timer.unref();})]);
    assert.equal(JSON.parse(output.trim()).ok,true);
    const [code]=await Promise.race([exited,new Promise((_,reject)=>{const timer=setTimeout(()=>reject(new Error('Worker idle watchdog did not exit')),11500);timer.unref();})]);
    assert.equal(code,0,errors);
  }finally{if(worker.exitCode===null)worker.kill();}
});
