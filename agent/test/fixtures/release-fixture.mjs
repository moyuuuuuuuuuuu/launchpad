import {generateKeyPairSync,createHash} from 'node:crypto';
import { signReleaseCatalog } from './test-issuer.mjs';
import { verifyReleaseCatalog } from '../../release-catalog.mjs';

export const at='2027-01-25T00:00:00.000Z',allowedOrigins=['https://downloads.example.test'];
export const releaseKeys=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),publicKeys={'release-test':releaseKeys.publicKey};
export const bytes=Buffer.from('fixture installer bytes; never an executable'),sha=value=>createHash('sha256').update(value).digest('hex');
export function catalog(){return {schema:1,product:'launchpad-releases',revision:7,generatedAt:at,expiresAt:'2027-02-24T00:00:00.000Z',releases:[
  ['1.0.0','2027-01-01T00:00:00.000Z',100],['1.0.3','2027-01-10T00:00:00.000Z',220],['1.1.0','2027-01-20T00:00:00.000Z',210],['2.0.0','2027-01-22T00:00:00.000Z',230]
].map(([version,releasedAt,build])=>({version,featureVersion:version.split('.').slice(0,2).join('.'),releasedAt,transportProtocol:1,configurationSchema:1,artifacts:['android-universal','mac-arm64','windows-x64','ios-arm64'].map(target=>{
  const extension={'android-universal':'apk','mac-arm64':'dmg','windows-x64':'exe','ios-arm64':'ipa'}[target],fileName=`launchpad-${version}-${target}-b${build}.${extension}`;
  return {target,fileName,url:allowedOrigins[0]+'/release/'+version+'/'+fileName,size:bytes.length,sha256:sha(bytes),build,
    packageId:target==='android-universal'?'com.moyuu.launchpad':target==='ios-arm64'?'com.moyuu.launchpad.ios':'com.moyuu.launchpad.companion',signerSha256:'a'.repeat(64),publishedAt:at};
})}))};}
export const signed=(value=catalog())=>signReleaseCatalog({catalog:value,privateKey:releaseKeys.privateKey,keyId:'release-test',allowedOrigins});
export const verified=(value=catalog(),options={})=>verifyReleaseCatalog({token:signed(value),publicKeys,allowedOrigins,at,...options});
