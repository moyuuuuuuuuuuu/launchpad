import { lstat, readdir, readFile, writeFile } from 'node:fs/promises';
import { generateKeyPairSync, randomBytes, createPrivateKey, createPublicKey } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
import {loadServiceConfig} from '../../licensing-service/config.mjs';
import { serviceOrigin } from '../../licensing-service/http.mjs';

/** Isolated prelaunch profile only; never creates or replaces production credentials. */
export async function initialiseDevelopmentProfile(directory,issuer) {
  serviceOrigin(issuer);
  const info=await lstat(directory);if(!info.isDirectory()||info.isSymbolicLink()||process.platform!=='win32'&&(info.mode&0o077))throw new Error('Development config directory must be private');
  const files=['issuer.pem','auth-pepper','releases.json','service.json'],existing=await readdir(directory);
  if(existing.length){
    if(files.some(file=>!existing.includes(file))||existing.some(file=>!files.includes(file)&&!['mail-token','prelaunch-issuer.pem','admin-password.hash','admin-bootstrap.json'].includes(file)&&!/^service\.before-(?:mail|pro|admin)-[a-f0-9]{8}\.json$/.test(file)))throw new Error('Incomplete existing profile preserved');
    for(const file of existing){const entry=await lstat(path.join(directory,file));if(!entry.isFile()||entry.isSymbolicLink()||process.platform!=='win32'&&(entry.mode&0o077))throw new Error('Existing profile permissions invalid');}
    const config=JSON.parse(await readFile(path.join(directory,'service.json'),'utf8'));
    const prelaunch=/^launchpad-prelaunch-[0-9]{8}$/.test(config.keyId)&&config.privateKeyFile==='./prelaunch-issuer.pem';
    if(config.mode!=='development'||!(config.keyId==='development-do-not-trust'&&config.privateKeyFile==='./issuer.pem'||prelaunch)||config.issuer!==issuer)throw new Error('Existing profile is different; preserved');
    const releases=JSON.parse(await readFile(path.join(directory,'releases.json'),'utf8'));if(!Array.isArray(releases)||releases.length)throw new Error('Development profile has a release catalog; preserved');
    const key=createPrivateKey(await readFile(path.join(directory,prelaunch?'prelaunch-issuer.pem':'issuer.pem'),'utf8'));
    if(prelaunch&&createPublicKey(key).equals(createPublicKey(createPrivateKey(await readFile(path.join(directory,'issuer.pem'),'utf8')))))throw new Error('Prelaunch signing key must differ from the development key');
    if(key.asymmetricKeyType!=='ec'||key.asymmetricKeyDetails?.namedCurve!=='prime256v1'||!/^[A-Za-z0-9_-]{43}$/.test((await readFile(path.join(directory,'auth-pepper'),'utf8')).trim()))throw new Error('Existing profile cannot be validated');
    await loadServiceConfig(path.join(directory,'service.json'), {requireDatabase:false});
    return {created:false,mode:'development',paymentsEnabled:false};
  }
  const keys=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const config={mode:'development',issuer,host:'127.0.0.1',port:7193,trustProxy:true,allowedOrigins:[],dataDir:'/data',keyId:'development-do-not-trust',privateKeyFile:'./issuer.pem',authPepperFile:'./auth-pepper',releasesFile:'./releases.json'};
  // Every file is exclusive. A failed partial initialisation is preserved for inspection, never silently regenerated.
  await writeFile(path.join(directory,'issuer.pem'),keys.privateKey.export({type:'pkcs8',format:'pem'}),{flag:'wx',mode:0o400});
  await writeFile(path.join(directory,'auth-pepper'),randomBytes(32).toString('base64url')+'\n',{flag:'wx',mode:0o400});
  await writeFile(path.join(directory,'releases.json'),'[]\n',{flag:'wx',mode:0o400});
  await writeFile(path.join(directory,'service.json'),JSON.stringify(config,null,2)+'\n',{flag:'wx',mode:0o400});
  return {created:true,mode:'development',paymentsEnabled:false};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(realpathSync(process.argv[1])).href){
  try{if(process.argv.length!==3||process.argv[2]!=='--development')throw 0;console.log(JSON.stringify(await initialiseDevelopmentProfile('/config',process.env.LAUNCHPAD_ISSUER)));}
  catch{console.error('Development profile not initialised; existing files and credentials preserved.');process.exitCode=1;}
}
