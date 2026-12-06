import https from 'node:https';
import {readFile,open,rename,rm,lstat} from 'node:fs/promises';
import {createPublicKey,randomBytes,verify} from 'node:crypto';
import path from 'node:path';
import {privateIPv4} from './discovery.mjs';
import {createPinnedHttpsAgent} from './tls-identity.mjs';

const MAX_HOSTS=2048,MAX_RESPONSE=4_000_000;
const fail=message=>{throw new Error(message);};
export function peerOrigin(value){
  try{if(typeof value!=='string'||value.length>256)throw new Error();const url=new URL(value);if(['http:','https:'].includes(url.protocol)&&privateIPv4(url.hostname)&&!url.username&&!url.password&&url.pathname==='/'&&!url.search&&!url.hash)return url.origin;}catch{}
  fail('电脑间连接只支持局域网 IPv4 地址');
}
function identity(peer){
  const key=peer?.publicKey;
  if(!/^[a-f0-9]{24}$/.test(peer?.id||'')||key?.kty!=='EC'||key.crv!=='P-256'||key.d!==undefined||!/^[A-Za-z0-9_-]{43}$/.test(key.x||'')||!/^[A-Za-z0-9_-]{43}$/.test(key.y||''))fail('电脑间连接缺少可信身份');
  const publicKey=createPublicKey({key,format:'jwk'}),jwk=publicKey.export({format:'jwk'});
  if(jwk.x!==key.x||jwk.y!==key.y)fail('电脑身份公钥编码无效');
  return {id:peer.id,publicKey:jwk,key:publicKey};
}
/** A transport requirement is not a file grant, scene grant or pairing credential. */
export async function createPeerTransport({dataDir,hostId,secure=false,writeState}){
  const filename=path.join(dataDir,'peer-security.json');
  let records=new Map(),observed=new Map(),saving=Promise.resolve(),closed=false,storageError='';
  const pools=new Map(),active=new Set(),shutdown=new AbortController();
  try{
    const stat=await lstat(filename);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>1_000_000)throw new Error();
    const state=JSON.parse(await readFile(filename,'utf8'));
    if(state?.schema!==1||Object.keys(state).sort().join(',')!=='hostId,hosts,schema'||state.hostId!==hostId||!Array.isArray(state.hosts)||state.hosts.length>MAX_HOSTS)throw new Error();
    for(const record of state.hosts){if(!record||Object.keys(record).sort().join(',')!=='address,id'||!/^[a-f0-9]{24}$/.test(record?.id||'')||records.has(record.id)||!peerOrigin(record.address).startsWith('https://'))throw new Error();records.set(record.id,{id:record.id,address:peerOrigin(record.address)});}
  }catch(error){if(error.code!=='ENOENT')storageError='电脑间安全连接记录无法读取，电脑间连接已停用；请保留原文件，修复后重启控制端';}
  const check=signal=>{if(closed)fail('电脑间连接已关闭');if(storageError)fail(storageError);signal?.throwIfAborted();};
  function required(peer){return secure||peer.httpsRequired===true||String(peer.address).startsWith('https://')||records.has(peer.id)||observed.has(peer.id);}
  function resolve(peer,candidate=peer.address){
    check();
    const address=peerOrigin(candidate);
    if(address.startsWith('https://')||!required(peer))return address;
    const saved=[peer.address,observed.get(peer.id)?.address,records.get(peer.id)?.address].find(value=>typeof value==='string'&&value.startsWith('https://'));
    if(saved)return peerOrigin(saved);
    fail('目标电脑需要 HTTPS 安全连接，请更新电脑地址与控制端');
  }
  async function atomic(state){
    const temporary=filename+'.'+randomBytes(12).toString('hex')+'.tmp';let file;
    try{file=await open(temporary,'wx',0o600);await file.writeFile(JSON.stringify(state));await file.sync();await file.close();file=null;await rename(temporary,filename);}finally{await file?.close();await rm(temporary,{force:true});}
  }
  function confirm(id,address){
    if(!observed.has(id)&&observed.size>=MAX_HOSTS)fail('电脑间安全连接记录已达上限，请保留原记录并联系支持');
    observed.set(id,{id,address});
    const operation=saving.catch(()=>{}).then(async()=>{
      check();if(records.get(id)?.address===address)return;
      const next=new Map(records);next.set(id,{id,address});if(next.size>MAX_HOSTS)fail('电脑间安全连接记录已达上限，请保留原记录并联系支持');
      try{await (writeState||atomic)({schema:1,hostId,hosts:[...next.values()]});}
      catch{fail('电脑间安全连接尚未确认保存，未发送后续内容；请检查控制端存储');}
      records=next;
    });saving=operation;return operation;
  }
  function pool(peer,address){
    const key=JSON.stringify([peer.id,peer.publicKey.x,peer.publicKey.y,address]);let item=pools.get(key);
    if(item)return item;
    if(pools.size>=128){const free=[...pools].find(([,value])=>value.active===0);if(!free)fail('电脑间连接繁忙，请稍后重试');free[1].agent.destroy();pools.delete(free[0]);}
    item={agent:createPinnedHttpsAgent({publicKey:peer.publicKey,hostId:peer.id}),active:0};pools.set(key,item);return item;
  }
  async function wire(peer,address,route,init,signal,limit){
    check(signal);const item=pool(peer,address);item.active++;
    try{return await new Promise((done,reject)=>{
      const request=https.request(address+route,{agent:item.agent,method:init.method,headers:init.headers,signal,launchpadSignal:signal},response=>{
        const chunks=[];let size=0;
        response.on('data',part=>{size+=part.length;if(size>limit){const error=new Error('电脑间响应过大');reject(error);response.destroy(error);return;}chunks.push(part);});
        response.once('error',reject);response.once('aborted',()=>reject(new Error('电脑间响应已中断')));
        response.once('end',()=>{try{const headers=new Headers();for(const [key,value]of Object.entries(response.headers))if(value!==undefined)headers.set(key,Array.isArray(value)?value.join(', '):value);done(new Response(Buffer.concat(chunks),{status:response.statusCode,headers}));}catch(error){reject(error);}});
      });request.once('error',reject);request.end(init.body);
    });}finally{item.active--;}
  }
  async function probe(peer,address,signal,route){
    const nonce=route?new URL(address+route).searchParams.get('challenge'):randomBytes(32).toString('hex');
    if(!/^[a-f0-9]{64}$/.test(nonce||''))fail('电脑身份挑战无效');
    const response=await wire(peer,address,route||'/api/info?challenge='+nonce,{method:'GET',headers:{Accept:'application/json'}},signal,65536);
    const value=await response.clone().json();
    if(!response.ok||value.id!==peer.id||typeof value.proof!=='string'||!verify('sha256',Buffer.from('launchpad:'+peer.id+':'+nonce),{key:peer.key,dsaEncoding:'ieee-p1363'},Buffer.from(value.proof,'base64')))fail('电脑间身份响应无法验证');
    check(signal);await confirm(peer.id,address);check(signal);return response;
  }
  function request(source,value,init={},options={}){
    const operation=(async()=>{
      check();const peer=identity(source),url=new URL(value);
      if(url.username||url.password||url.hash||!['/api/info','/api/file-peer','/api/scene-peer'].includes(url.pathname))fail('电脑间请求地址无效');
      const address=resolve(source,url.origin),method=init.method||'GET';
      if(!(method==='GET'&&url.pathname==='/api/info'||method==='POST'&&['/api/file-peer','/api/scene-peer'].includes(url.pathname)))fail('电脑间请求方法无效');
      if(init.body!==undefined&&(typeof init.body!=='string'||Buffer.byteLength(init.body)>800000))fail('电脑间请求正文无效或过大');
      const input={method,headers:Object.fromEntries(new Headers(init.headers)),body:init.body};
      const signal=AbortSignal.any([shutdown.signal,...(init.signal?[init.signal]:[])]);check(signal);
      if(address.startsWith('http://'))return (options.legacyFetch||fetch)(address+url.pathname+url.search,{...input,redirect:'error',signal});
      if(method==='GET')return probe(peer,address,signal,url.pathname+url.search);
      if(records.get(peer.id)?.address!==address)await probe(peer,address,signal);
      check(signal);return wire(peer,address,url.pathname+url.search,input,signal,Math.min(MAX_RESPONSE,options.maximumResponseBytes||MAX_RESPONSE));
    })();active.add(operation);operation.then(()=>active.delete(operation),()=>active.delete(operation));return operation;
  }
  return {required,resolve,request,get error(){return storageError;},async close(){closed=true;shutdown.abort(new Error('电脑间连接已关闭'));for(const value of pools.values())value.agent.destroy();await Promise.allSettled([...active,saving]);}};
}
