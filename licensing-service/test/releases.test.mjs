import { testDatabase, testSql } from './mysql-fixture.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {randomBytes,generateKeyPairSync} from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import {at,allowedOrigins,releaseKeys,publicKeys,catalog,signed} from '../../agent/test/fixtures/release-fixture.mjs';
import {releaseDistributionSettings,loadReleaseDistribution} from '../release-distribution.mjs';
import {createLicensingHttpServer} from '../http.mjs';
import {loadServiceConfig} from '../config.mjs';
import {releaseDeliveryCommand} from '../../tools/release-delivery.mjs';
import {verifyReleaseCatalog} from '../../agent/release-catalog.mjs';
const rootPEM=releaseKeys.publicKey.export({type:'spki',format:'pem'});
async function temporary(run){const dir=await mkdtemp(path.join(os.tmpdir(),'launchpad-release-service-'));try{await writeFile(path.join(dir,'keys.json'),JSON.stringify({'release-test':rootPEM}));await writeFile(path.join(dir,'catalog.lpr'),signed());await run(dir);}finally{await rm(dir,{recursive:true,force:true});}}
const settings={schema:1,catalogFile:'catalog.lpr',publicKeysFile:'keys.json',allowedDownloadOrigins:allowedOrigins,minimumRevision:7};
test('public release HTTP is read-only, contains no injected trust roots, and expires without modifying licenses',async()=>(await temporary(async dir=>{
  let clock=Date.parse(at),closed=false;const distribution=await loadReleaseDistribution(await releaseDistributionSettings(settings,dir),{now:()=>clock});
  const service={metadata:()=>({issuer:'https://license.example.test'}),checkRequestRate(){},async close(){closed=true;}};
  const app=createLicensingHttpServer({service,releaseDistribution:distribution}),address=await app.listen(),base='http://127.0.0.1:'+address.port;
  try{
    let response=await fetch(base+'/v1/releases'),body=await response.json();assert.equal(response.status,200);assert.equal(verifyReleaseCatalog({token:body.catalog,publicKeys,allowedOrigins,at}).revision,7);assert.equal(Object.hasOwn(body,'publicKeys'),false);assert.equal((await response.headers.get('cache-control')),'no-store');
    assert.equal((await fetch(base+'/v1/releases',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).status,404);
    clock=Date.parse('2027-02-24T00:00:00.000Z');response=await fetch(base+'/v1/releases');assert.equal(response.status,503);assert.equal((await response.json()).error,'服务暂不可用，请稍后重试');assert.throws(()=>distribution.read(),/已有许可不受影响/);
  }finally{await app.close();}assert(closed);
})));
test('unconfigured release delivery is explicit rather than inventing current or fallback downloads',async()=>{
  const app=createLicensingHttpServer({service:{metadata:()=>({issuer:'https://license.example.test'}),checkRequestRate(){},async close(){}}}),address=await app.listen();
  try{assert.deepEqual(await (await fetch('http://127.0.0.1:'+address.port+'/v1/releases')).json(),{configured:false,catalog:null});}finally{await app.close();}
});
test('deployment rejects mismatched original feature dates and validates an independent public release root',async()=>(await temporary(async dir=>{
  const now=new Date(),value=catalog();value.generatedAt=now.toISOString();value.expiresAt=new Date(+now+86400000).toISOString();value.releases=value.releases.slice(0,1);value.releases[0].releasedAt=new Date(+now-3600000).toISOString();for(const artifact of value.releases[0].artifacts)artifact.publishedAt=value.generatedAt;
  const issuerKeys=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  await writeFile(path.join(dir,'catalog.lpr'),signed(value));await writeFile(path.join(dir,'issuer.pem'),issuerKeys.privateKey.export({format:'pem',type:'pkcs8'}),{mode:0o600});await writeFile(path.join(dir,'pepper'),randomBytes(32).toString('base64url'),{mode:0o600});
  const releases=[{version:'1.0.0',channel:'stable',releasedAt:value.releases[0].releasedAt}];await writeFile(path.join(dir,'releases.json'),JSON.stringify(releases));
  const config={ database: testDatabase(path.join(dir,'data')),mode:'development',issuer:'http://127.0.0.1:7193',dataDir:'data',keyId:'test',privateKeyFile:'issuer.pem',authPepperFile:'pepper',releasesFile:'releases.json',releaseDistribution:settings};
  const filename=path.join(dir,'service.json');await writeFile(filename,JSON.stringify(config));assert.equal((await loadServiceConfig(filename)).http.releaseDistribution.read().configured,true);
  await writeFile(path.join(dir,'keys.json'),JSON.stringify({'same-as-license':issuerKeys.publicKey.export({format:'pem',type:'spki'})}));await assert.rejects(loadServiceConfig(filename),/独立于授权/);await writeFile(path.join(dir,'keys.json'),JSON.stringify({'release-test':rootPEM}));
  releases[0].releasedAt=new Date(+now-7200000).toISOString();await writeFile(path.join(dir,'releases.json'),JSON.stringify(releases));await assert.rejects(loadServiceConfig(filename),/基准日期/);
  await writeFile(path.join(dir,'keys.json'),JSON.stringify({'release-test':releaseKeys.privateKey.export({format:'pem',type:'pkcs8'})}));await assert.rejects(releaseDistributionSettings(settings,dir),/公钥格式/);
})));
test('release CLI signs only with a configured root, verifies and recommends without printing credentials or overwriting files',async()=>(await temporary(async dir=>{
  const now=new Date(),value=catalog();value.generatedAt=now.toISOString();value.expiresAt=new Date(+now+86400000).toISOString();value.releases=value.releases.slice(0,1);value.releases[0].releasedAt=new Date(+now-3600000).toISOString();for(const artifact of value.releases[0].artifacts)artifact.publishedAt=value.generatedAt;
  const config=path.join(dir,'delivery.json'),input=path.join(dir,'input.json'),privateKey=path.join(dir,'private.pem'),output=path.join(dir,'signed.lpr');
  await writeFile(config,JSON.stringify({...settings,catalogFile:'signed.lpr'}));await writeFile(input,JSON.stringify(value));await writeFile(privateKey,releaseKeys.privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});
  const args=['sign','--config',config,'--input',input,'--private-key-file',privateKey,'--key-id','release-test','--output',output];assert.equal((await releaseDeliveryCommand(args)).signed,true);const original=await readFile(output,'utf8');
  await assert.rejects(releaseDeliveryCommand(args),/EEXIST/);assert.equal(await readFile(output,'utf8'),original);
  const checked=await releaseDeliveryCommand(['verify','--config',config]);assert.deepEqual(checked.versions,['1.0.0']);
  const result=await releaseDeliveryCommand(['recommend','--config',config,'--target','android-universal']);assert.equal(result.access,'free');assert.equal(result.recommended.version,'1.0.0');assert.equal(JSON.stringify(result).includes('PRIVATE KEY'),false);
})));
