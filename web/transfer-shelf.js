window.createTransferShelf=function(nativeCall,native){
  const C=window.LaunchpadTransferCore;
  if(native&&typeof native.shelf==='function')return (op,input={})=>nativeCall('shelf',[op,JSON.stringify(input)],op==='export'?300000:120000);
  let database;
  async function db(){if(!database)database=new Promise((resolve,reject)=>{const r=indexedDB.open('launchpad-file-shelf',1);r.onupgradeneeded=()=>{r.result.createObjectStore('files',{keyPath:'id'});r.result.createObjectStore('chunks');};r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(new Error('本机暂存不可用'));});return database;}
  async function tx(names,mode,action){const d=await db();return new Promise((resolve,reject)=>{const t=d.transaction(names,mode);let value;try{action(t,v=>value=v);}catch(e){t.abort();reject(e);return;}t.oncomplete=()=>resolve(value);t.onerror=t.onabort=()=>reject(new Error('暂存失败，请检查本机可用空间'));});}
  const get=id=>tx(['files'],'readonly',(t,done)=>{const r=t.objectStore('files').get(id);r.onsuccess=()=>done(r.result);});
  async function shelf(op,x={}){
    if(op==='purge'){const all=await tx(['files'],'readonly',(t,done)=>{const r=t.objectStore('files').getAll();r.onsuccess=()=>done(r.result);});for(const f of all)if(!f.complete)await shelf('remove',{id:f.id});return {ok:true};}
    if(op==='list')return {files:await tx(['files'],'readonly',(t,done)=>{const r=t.objectStore('files').getAll();r.onsuccess=()=>done(r.result.filter(f=>f.complete));})};
    if(op==='begin'){const id=x.id||[...crypto.getRandomValues(new Uint8Array(12))].map(v=>v.toString(16).padStart(2,'0')).join('');if(!/^[a-f0-9]{24}$/.test(id)||typeof x.name!=='string'||!Number.isSafeInteger(x.size)||x.size<0||x.size>C.limit)throw new Error('文件信息无效，单文件支持至 8 GB');const old=await get(id);if(old){if(old.size!==x.size||old.name!==x.name||old.sha256!==x.sha256)throw new Error('暂存任务不一致');return old;}const capacity=await navigator.storage?.estimate?.();if(capacity&&Number.isFinite(capacity.quota)&&Number.isFinite(capacity.usage)&&capacity.quota-capacity.usage<x.size+1024*1024)throw new Error('浏览器可用暂存空间不足');const f={id,name:x.name,size:x.size,sha256:x.sha256,offset:0,complete:false,at:Date.now()};await tx(['files'],'readwrite',t=>t.objectStore('files').put(f));navigator.storage?.persist?.().catch(()=>{});return f;}
    const f=await get(x.id);if(!f)throw new Error('暂存文件不存在');
    if(op==='append'){const bytes=C.decode(x.data);if(f.complete||!bytes.length||bytes.length>C.chunkSize||x.offset!==f.offset||f.offset+bytes.length>f.size)throw new Error('暂存分片顺序无效');await tx(['files','chunks'],'readwrite',t=>{t.objectStore('chunks').put(bytes,[f.id,f.offset]);f.offset+=bytes.length;t.objectStore('files').put(f);});return {offset:f.offset};}
    if(op==='chunk'){
      if(!Number.isSafeInteger(x.offset)||x.offset<0||x.offset>=f.offset)throw new Error('读取位置无效');
      const chunk=await tx(['chunks'],'readonly',(t,done)=>{const r=t.objectStore('chunks').openCursor(IDBKeyRange.bound([f.id,0],[f.id,x.offset]),'prev');r.onsuccess=()=>done(r.result?{start:r.result.key[1],bytes:r.result.value}:null);});
      if(!chunk||chunk.start+chunk.bytes.length<=x.offset)throw new Error('暂存文件不完整');
      const limit=Math.min(C.chunkSize,x.limit||C.chunkSize),bytes=chunk.bytes.subarray(x.offset-chunk.start,x.offset-chunk.start+limit);
      return {data:C.encode(bytes),offset:x.offset+bytes.length};
    }
    if(op==='finish'){if(f.offset!==f.size)throw new Error('暂存尚未完成');const hash=new C.Hash();let offset=0;while(offset<f.size){const c=await shelf('chunk',{id:f.id,offset});hash.update(C.decode(c.data));offset=c.offset;}const digest=hash.digest();if(digest!==x.sha256||(f.sha256&&f.sha256!==digest))throw new Error('暂存文件校验失败');f.sha256=digest;f.complete=true;await tx(['files'],'readwrite',t=>t.objectStore('files').put(f));return f;}
    if(op==='remove'){await tx(['files','chunks'],'readwrite',t=>{t.objectStore('files').delete(f.id);t.objectStore('chunks').delete(IDBKeyRange.bound([f.id,0],[f.id,Number.MAX_SAFE_INTEGER]));});return {ok:true};}
    if(op==='export'){if(!f.complete)throw new Error('文件尚未完成校验');if(f.size>512*1024**2)throw new Error('浏览器导出暂限 512 MB，请使用 Android 或 iOS 安装版导出大文件；暂存与转发仍支持 8 GB');const parts=[];let offset=0;while(offset<f.size){const c=await shelf('chunk',{id:f.id,offset});parts.push(C.decode(c.data));offset=c.offset;}const url=URL.createObjectURL(new Blob(parts)),link=document.createElement('a');link.href=url;link.download=f.name;link.click();setTimeout(()=>URL.revokeObjectURL(url),60000);return {ok:true};}
    throw new Error('不支持的暂存操作');
  }return shelf;
};
