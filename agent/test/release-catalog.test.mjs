import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import Core from '../../web/release-core.js';
import { signLicense } from './fixtures/test-issuer.mjs';
import { verifyLicense } from '../license-credentials.mjs';
import { signReleaseCatalog } from './fixtures/test-issuer.mjs';
import { verifyReleaseCatalog, recommendRelease } from '../release-catalog.mjs';
import {at,allowedOrigins,releaseKeys,publicKeys,catalog,signed,verified} from './fixtures/release-fixture.mjs';

const licenseKeys=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
function license(changes={}){const claims={schema:1,product:'launchpad-pro',licenseId:'license',subjectId:'customer',deviceId:'tablet',issuedAt:'2027-01-01T00:00:00.000Z',subscriptionUntil:null,trialUntil:null,fallbackFeatureVersion:'1.0',...changes};return verifyLicense({token:signLicense({claims,privateKey:licenseKeys.privateKey,keyId:'license-test'}),publicKeys:{'license-test':licenseKeys.publicKey},deviceId:'tablet',at});}
const choose=(value,options={})=>recommendRelease(value,{target:'android-universal',...options},{at});
test('a separate release root verifies the catalog and immutable entries; license signatures cannot substitute for release signatures',()=>{
  const value=verified();assert(Object.isFrozen(value));assert(Object.isFrozen(value.releases[0].artifacts[0]));assert.equal(value.releases[0].version,'2.0.0');
  assert.throws(()=>verifyReleaseCatalog({token:signed(),publicKeys:{'release-test':licenseKeys.publicKey},allowedOrigins,at}),/签名无效/);
  assert.throws(()=>recommendRelease(catalog(),{target:'mac-arm64'},{at}),/验签/);
  assert.throws(()=>choose(value,{license:{claims:{fallbackFeatureVersion:'99.0'}}}),/verified/);
});
test('annual or continuous monthly fallback selects the latest patch in its feature branch, while free downloads remain available',()=>{
  const result=choose(verified(),{license:license(),installedBuild:200,installedSigner:'a'.repeat(64)});
  assert.equal(result.latest.release.version,'2.0.0');assert.equal(result.pro.release.version,'1.0.3');assert.equal(result.recommended.release.version,'1.0.3');assert.equal(result.pro.blocked,null);
  assert.equal(choose(verified()).access,'free');assert.equal(choose(verified()).recommended.release.version,'2.0.0');
});
test('active subscription and trial select the current release; elapsed lease or revoked credentials cannot claim newer Pro',()=>{
  const value=verified(),sub=license({subscriptionUntil:'2027-01-26T00:00:00.000Z'});assert.equal(choose(value,{license:sub}).pro.release.version,'2.0.0');
  assert.equal(recommendRelease(value,{target:'mac-arm64',license:sub},{at:'2027-01-27T00:00:00.000Z'}).pro.release.version,'1.0.3');
  assert.equal(choose(value,{license:license({fallbackFeatureVersion:null,trialUntil:'2027-01-26T00:00:00.000Z'})}).pro.release.version,'2.0.0');
  const revoked=license({schema:2,leaseUntil:null,revision:2,deviceStatus:'revoked',changeReason:'seat-release'});assert.equal(choose(value,{license:revoked}).pro,null);
});
test('Android rollback requires a higher compatibility build and the original signer; an older APK is never recommended as installable',()=>{
  const value=verified();assert.equal(choose(value,{license:license(),installedBuild:220}).pro.blocked,'compatible-rebuild-required');
  assert.equal(choose(value,{license:license(),installedSigner:'b'.repeat(64)}).pro.blocked,'signer-mismatch');
  assert.throws(()=>choose(value,{installedBuild:-1}));assert.throws(()=>choose(value,{target:'other'}));
});
test('future, expired and rolled-back catalogs are rejected without altering permanent license claims',()=>{
  const token=signed(),credential=license();
  for(const options of [{at:'2027-01-24T00:00:00.000Z'},{at:'2027-02-24T00:00:00.000Z'},{minRevision:8}])assert.throws(()=>verifyReleaseCatalog({token,publicKeys,allowedOrigins,at,...options}),/目录/);
  assert.equal(credential.claims.fallbackFeatureVersion,'1.0');assert.throws(()=>verifyReleaseCatalog({token,publicKeys:{},allowedOrigins,at}),/来源未知/);
  const parts=token.split('.');parts[2]=Buffer.from(JSON.stringify({...catalog(),revision:99})).toString('base64url');assert.throws(()=>verifyReleaseCatalog({token:parts.join('.'),publicKeys,allowedOrigins,at}),/签名无效/);
});
test('publisher validation rejects incompatible, future, prerelease and duplicate releases',()=>{
  for(const mutate of [x=>x.releases[0].version='1.0.0-beta.1',x=>x.releases[0].featureVersion='5.0',x=>x.releases[0].transportProtocol=0,x=>x.releases[0].configurationSchema=99,x=>x.releases[0].releasedAt='2028-01-01T00:00:00.000Z',x=>x.releases.push(x.releases[0]),x=>x.extra=true,x=>x.expiresAt='2028-01-01T00:00:00.000Z']){
    const value=catalog();mutate(value);assert.throws(()=>signed(value));
  }
});
test('download origins, path names, app identities and unsigned root injection are validated',()=>{
  for(const mutate of [a=>a.url='http://downloads.example.test/'+a.fileName,a=>a.url='https://evil.example.test/'+a.fileName,a=>a.url+='?token=secret',a=>a.fileName='../escape.apk',a=>a.fileName='CON.apk',a=>a.packageId='com.moyuu.launchpad.test',a=>a.sha256='bad',a=>a.build=0,a=>a.url='https://downloads.example.test/other.apk']){
    const value=catalog();mutate(value.releases[0].artifacts[0]);assert.throws(()=>signed(value));
  }
  for(const origin of ['http://downloads.example.test','https://127.0.0.1','https://[::1]','https://computer.local','https://user:pass@downloads.example.test','https://downloads.example.test/path'])assert.throws(()=>Core.publicOrigin(origin));
  const value=catalog();value.releases[0].artifacts[1]=value.releases[0].artifacts[0];assert.throws(()=>signed(value));
});
test('a malformed payload signed by a known key still cannot smuggle unknown fields or duplicate targets',()=>{
  const value=catalog();value.untrustedKey='do-not-import';const message='lpr1.release-test.'+Buffer.from(JSON.stringify(value)).toString('base64url');
  const token=message+'.'+sign('sha256',Buffer.from(message),{key:releaseKeys.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
  assert.throws(()=>verifyReleaseCatalog({token,publicKeys,allowedOrigins,at}),/字段无效/);
  assert.throws(()=>signReleaseCatalog({catalog:catalog(),privateKey:licenseKeys.publicKey,keyId:'release-test',allowedOrigins}));
});
