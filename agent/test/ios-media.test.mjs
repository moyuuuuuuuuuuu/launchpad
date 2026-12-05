import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createHash } from 'node:crypto';

function environment() {
  const files = new Map(), slots = new Map(), calls = [];
  let sequence = 0, failAppend = false;
  const context = {Blob, Uint8Array, Uint32Array, DataView, TextEncoder, btoa, atob};
  context.window = context;
  context.LaunchpadNative = {async media(op, input) {
    calls.push({op, ...input});
    if (op === 'get') return {asset: slots.get(input.key) || null};
    if (op === 'remove') { slots.delete(input.key); return {ok:true}; }
    if (op === 'begin') {
      const id = String(++sequence), record = {...input, id, offset:0, bytes:Buffer.alloc(0)};
      files.set(id,record); return {id};
    }
    const record = files.get(input.id);
    if (op === 'append') {
      if (failAppend) throw new Error('模拟磁盘写入失败');
      assert.equal(input.offset, record.offset);
      const bytes = Buffer.from(input.data,'base64');
      assert.ok(bytes.length <= 512 * 1024);
      record.bytes = Buffer.concat([record.bytes,bytes]);record.offset += bytes.length;
      return {offset:record.offset};
    }
    if (op === 'finish') {
      assert.equal(input.sha256,createHash('sha256').update(record.bytes).digest('hex'));
      assert.equal(record.size,record.bytes.length);
      slots.set(record.key,{id:record.id,size:record.size,type:record.type,name:record.name});return {ok:true};
    }
    if (op === 'chunk') {
      const bytes=record.bytes.subarray(input.offset,input.offset+512*1024);
      return {data:bytes.toString('base64'),offset:input.offset+bytes.length};
    }
    if (op === 'abort') { files.delete(input.id); return {ok:true}; }
    throw new Error('Unexpected operation '+op);
  }};
  vm.createContext(context);
  for (const file of ['transfer-core.js','media.js']) vm.runInContext(fs.readFileSync(new URL('../../web/'+file,import.meta.url),'utf8'),context);
  return {media:context.LaunchpadMedia,calls,slots,fail(){failAppend=true;}};
}

test('iOS media round-trips multiple bounded chunks and preserves MIME and filename',async()=>{
  const env=environment(), bytes=Buffer.alloc(1024*1024+37,147);
  await env.media.put('screensaver',new Blob([bytes],{type:'video/mp4'}),'screen.mp4');
  const result=await env.media.get('screensaver');
  assert.equal(result.name,'screen.mp4');assert.equal(result.blob.type,'video/mp4');
  assert.deepEqual(Buffer.from(await result.blob.arrayBuffer()),bytes);
  assert.equal(env.calls.filter(c=>c.op==='append').length,3);
  await env.media.remove('screensaver');assert.equal(await env.media.get('screensaver'),null);
});
test('failed iOS media replacement aborts only the new file and retains the old background',async()=>{
  const env=environment();
  await env.media.put('background',new Blob(['old'],{type:'image/png'}),'old.png');
  env.fail();
  await assert.rejects(env.media.put('background',new Blob(['new'],{type:'image/png'}),'new.png'),/磁盘/);
  assert.equal(env.calls.at(-1).op,'abort');
  const previous=await env.media.get('background');assert.equal(previous.name,'old.png');assert.equal(await previous.blob.text(),'old');
});
test('invalid native media length is rejected before allocating chunks',async()=>{
  const env=environment();env.slots.set('background',{size:65*1024*1024});
  await assert.rejects(env.media.get('background'),/媒体记录无效/);
  assert.equal(env.calls.filter(c=>c.op==='chunk').length,0);
});
