import { X509Certificate, createPrivateKey, createPublicKey, createHash, randomBytes, webcrypto } from 'node:crypto';
import { open, readFile, lstat, rename, rm, copyFile } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import https from 'node:https';
import tls from 'node:tls';
import path from 'node:path';

const DAY=86400000, LIFETIME=365*DAY, RENEW_BEFORE=30*DAY;
export const TLS_CIPHERS='TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256:TLS_AES_128_GCM_SHA256:ECDHE-ECDSA-AES256-GCM-SHA384:ECDHE-ECDSA-CHACHA20-POLY1305:ECDHE-ECDSA-AES128-GCM-SHA256';
function publicKey(value) {
  if(value?.d!==undefined||value?.type==='private')throw new Error('TLS 信任只接受电脑公钥');
  const key=value?.type==='public'?value:createPublicKey(value?.kty?{key:value,format:'jwk'}:value);
  if(key.asymmetricKeyType!=='ec'||key.asymmetricKeyDetails?.namedCurve!=='prime256v1')throw new Error('TLS 电脑身份需要 P-256 公钥');
  return key;
}
export function identityPin(value) {
  return 'sha256/'+createHash('sha256').update(publicKey(value).export({format:'der',type:'spki'})).digest('base64');
}
function parseCertificate(pem, expectedKey, hostId) {
  if(typeof pem!=='string'||pem.length>16384||!/^-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END CERTIFICATE-----$/.test(pem.trim()))throw new Error('TLS 证书格式无效，原文件已保留');
  const certificate=new X509Certificate(pem),key=publicKey(expectedKey);
  const usages=certificate.extKeyUsage??certificate.keyUsage;
  if(!certificate.publicKey.equals(key)||!certificate.verify(key)||certificate.ca||usages?.length!==1||usages[0]!=='1.3.6.1.5.5.7.3.1')throw new Error('TLS 证书与电脑身份不匹配，原文件已保留');
  if(hostId!==undefined&&(certificate.subject.split('\n').find(line=>line.startsWith('CN='))!=='CN=launchpad-'+hostId || !certificate.checkHost('launchpad-'+hostId+'.local',{subject:'never'})))throw new Error('TLS 证书属于其他电脑，原文件已保留');
  return certificate;
}
export function verifyPinnedCertificate(pem, expectedKey, {hostId,now=Date.now()}={}) {
  const certificate=parseCertificate(pem,expectedKey,hostId),from=Date.parse(certificate.validFrom),until=Date.parse(certificate.validTo);
  if(!Number.isFinite(now)||!Number.isFinite(from)||!Number.isFinite(until)||now<from||now>=until)throw new Error('TLS 证书尚未生效或已过期，请检查系统时间与电脑控制端');
  return {identityPin:identityPin(certificate.publicKey),certificateFingerprint:certificate.fingerprint256,validUntil:new Date(until).toISOString()};
}
async function atomicRecord(filename, record) {
  const temporary=filename+'.'+randomBytes(12).toString('hex')+'.tmp';let file;
  try{file=await open(temporary,'wx',0o600);await file.writeFile(JSON.stringify(record,null,2));await file.sync();await file.close();file=null;await rename(temporary,filename);}
  finally{await file?.close();await rm(temporary,{force:true});}
}
async function preserveClockRecord(filename, record) {
  const backup=filename+'.before-clock-repair-'+createHash('sha256').update(record.certificate).digest('hex')+'.json';
  try { await copyFile(filename,backup,fsConstants.COPYFILE_EXCL); }
  catch(error) { if(error.code!=='EEXIST')throw error; }
  const stat=await lstat(backup);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>20000)throw new Error('证书时间修复备份无效，原证书已保留');
  let saved;try {saved=JSON.parse(await readFile(backup,'utf8'));} catch {throw new Error('证书时间修复备份无法读取，原文件已保留');}
  if(!saved||typeof saved!=='object'||Array.isArray(saved)||Object.keys(saved).sort().join(',')!=='certificate,hostId,schema'||saved.schema!==record.schema||saved.hostId!==record.hostId||saved.certificate!==record.certificate)throw new Error('证书时间修复备份不匹配，原文件已保留');
  const file=await open(backup,'r+');try { await file.chmod(0o600);await file.sync(); } finally { await file.close(); }
}
/** Called while the agent owns its data-directory lock. Never replaces identity keys. */
export async function createTlsIdentity({dataDir,hostId,identityKey,now=Date.now,repairClock=false}) {
  if(typeof hostId!=='string'||!/^[-\w]{1,100}$/.test(hostId))throw new Error('TLS 电脑编号无效');
  const key=createPrivateKey(identityKey),pub=createPublicKey(key),at=now();
  publicKey(pub);if(!Number.isFinite(at))throw new Error('TLS 系统时间无效');
  const filename=path.join(dataDir,'tls-certificate.json');let pem,renew=false;
  try{
    const info=await lstat(filename);if(!info.isFile()||info.isSymbolicLink()||info.size>20000)throw new Error('TLS 证书记录无效，原文件已保留');
    let value;try{value=JSON.parse(await readFile(filename,'utf8'));}catch{throw new Error('TLS 证书记录无法解析，原文件已保留');}
    if(value?.schema!==1||value.hostId!==hostId||Object.keys(value).sort().join(',')!=='certificate,hostId,schema')throw new Error('TLS 证书记录无法识别，原文件已保留');
    const cert=parseCertificate(value.certificate,pub,hostId);
    if(at<Date.parse(cert.validFrom)) {
      if(repairClock!==true)throw new Error('系统时间早于已有 TLS 证书，请校准时间；原文件已保留');
      await preserveClockRecord(filename,value);renew=true;
    }
    pem=value.certificate;renew ||= Date.parse(cert.validTo)-at<=RENEW_BEFORE;
  }catch(error){if(error.code!=='ENOENT')throw error;renew=true;}
  if(renew){
    await import('reflect-metadata');
    const {X509CertificateGenerator,BasicConstraintsExtension,KeyUsagesExtension,KeyUsageFlags,ExtendedKeyUsageExtension,ExtendedKeyUsage,SubjectAlternativeNameExtension}=await import('@peculiar/x509');
    const algorithm={name:'ECDSA',namedCurve:'P-256',hash:'SHA-256'};
    const privateKey=await webcrypto.subtle.importKey('pkcs8',key.export({format:'der',type:'pkcs8'}),algorithm,false,['sign']);
    const publicKey=await webcrypto.subtle.importKey('spki',pub.export({format:'der',type:'spki'}),algorithm,true,['verify']);
    const cert=await X509CertificateGenerator.createSelfSigned({name:'CN=launchpad-'+hostId+', O=Launchpad',serialNumber:'01'+randomBytes(15).toString('hex'),notBefore:new Date(at-300000),notAfter:new Date(at+LIFETIME),signingAlgorithm:algorithm,keys:{privateKey,publicKey},extensions:[
      new BasicConstraintsExtension(false,undefined,true),new KeyUsagesExtension(KeyUsageFlags.digitalSignature,true),new ExtendedKeyUsageExtension([ExtendedKeyUsage.serverAuth],true),
      new SubjectAlternativeNameExtension([{type:'dns',value:'launchpad-'+hostId+'.local'},{type:'dns',value:'localhost'},{type:'ip',value:'127.0.0.1'},{type:'ip',value:'::1'}]),
    ]},webcrypto);
    pem=cert.toString('pem');verifyPinnedCertificate(pem,pub,{hostId,now:at});
    await atomicRecord(filename,{schema:1,hostId,certificate:pem});
  }
  const metadata=verifyPinnedCertificate(pem,pub,{hostId,now:at});
  return {options:{key:identityKey,cert:pem,minVersion:'TLSv1.2',ciphers:TLS_CIPHERS,honorCipherOrder:true,handshakeTimeout:5000},public:{...metadata,certificate:pem}};
}
/** Pin a previously trusted paired key; an optional cached leaf is an identity hint, not a permanent CA. */
export function createPinnedHttpsAgent({certificate,publicKey:expectedKey,hostId}) {
  const trusted=publicKey(expectedKey);
  if(!/^[a-f0-9]{24}$/.test(hostId || ''))throw new Error('TLS 电脑编号无效');
  if(certificate!==undefined)parseCertificate(certificate,trusted,hostId);
  const connecting=new Set();let stopped=false;
  const check=peer=>verifyPinnedCertificate(new X509Certificate(peer.raw).toString(),trusted,{hostId});
  const agent=new https.Agent({rejectUnauthorized:true,minVersion:'TLSv1.2',ciphers:TLS_CIPHERS,keepAlive:true,maxCachedSessions:0});
  // A certificate can renew while the computer key remains unchanged. Discover it on a
  // credential-free TLS socket, validate the paired identity, then perform a separate
  // OpenSSL-verified handshake. Never give the probe socket to ClientRequest.
  agent.createConnection=(options,done)=>{
    if(typeof done!=='function')throw new Error('TLS 身份绑定需要异步连接回调');
    if(stopped){done(new Error('TLS 客户端已关闭'));return;}
    const minVersion=options.minVersion || 'TLSv1.2',maxVersion=options.maxVersion;
    if(!['TLSv1.2','TLSv1.3'].includes(minVersion) || maxVersion!==undefined&&!['TLSv1.2','TLSv1.3'].includes(maxVersion)){done(new Error('TLS 身份连接只支持 TLS 1.2 / 1.3'));return;}
    const network={host:options.host || options.hostname,port:options.port || 443,servername:options.servername,localAddress:options.localAddress,family:options.family,lookup:options.lookup};
    const sockets=new Set();let finished=false,probePassed=false;
    const signal=options.launchpadSignal;
    const abort=()=>fail(signal.reason instanceof Error?signal.reason:new Error('TLS 请求已中止'));
    const operation={fail};connecting.add(operation);
    function finish(error,socket){
      if(finished)return;
      finished=true;connecting.delete(operation);signal?.removeEventListener('abort',abort);
      for(const other of sockets)if(other!==socket)other.destroy();
      done(error,socket);
    }
    function fail(error){finish(error);}
    if(signal?.aborted){abort();return;}
    signal?.addEventListener('abort',abort,{once:true});
    function open(settings,ready,isProbe=false){
      let socket;
      try{socket=tls.connect({...network,minVersion,maxVersion,ciphers:TLS_CIPHERS,ALPNProtocols:['http/1.1'],...settings});}
      catch(error){fail(error);return;}
      sockets.add(socket);
      const timeout=()=>socket.destroy(new Error('TLS 身份握手超时，未发送 HTTP 请求'));
      socket.setTimeout(5000,timeout);
      socket.once('error',fail);
      socket.once('close',()=>{sockets.delete(socket);if(!finished&&!(isProbe&&probePassed))fail(new Error('TLS 身份握手已中止，未发送 HTTP 请求'));});
      socket.once('secureConnect',()=>{
        if(finished||stopped){socket.destroy();return;}
        socket.setTimeout(0);socket.removeListener('timeout',timeout);
        try{ready(socket);}catch(error){fail(error);}
      });
    }
    open({rejectUnauthorized:false},probe=>{
      check(probe.getPeerCertificate());
      const observed=new X509Certificate(probe.getPeerCertificate().raw).toString();
      probePassed=true;probe.destroy();
      open({rejectUnauthorized:true,ca:observed,checkServerIdentity(_hostname,peer){try{check(peer);}catch(error){return error;}}},socket=>{
        check(socket.getPeerCertificate());finish(null,socket);
      });
    },true);
    return undefined;
  };
  const destroy=agent.destroy.bind(agent);
  agent.destroy=()=>{stopped=true;for(const operation of [...connecting])operation.fail(new Error('TLS 客户端已关闭，未发送 HTTP 请求'));destroy();};
  return agent;
}
