import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {readFileSync,writeFileSync,mkdirSync,copyFileSync,readdirSync,existsSync,mkdtempSync,rmSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {tmpdir,homedir} from 'node:os'

const read=file=>readFileSync(file,'utf8')
const json=file=>JSON.parse(read(file))
const cmd=(file,...args)=>execFileSync(file,args,{encoding:'utf8'}).trim()
const sha=path=>createHash('sha256').update(readFileSync(path)).digest('hex')
const repo='moyuuuuuuuuuuu/launchpad'
const gradle=read('android/app/build.gradle')
const desktop=json('desktop/package.json').version
const code=Number(gradle.match(/versionCode (\d+)/)[1])
const versions={
  windows:desktop, macos:desktop, android:gradle.match(/versionName '([^']+)'/)[1],
  ios:read('ios/Launchpad.xcodeproj/project.pbxproj').match(/MARKETING_VERSION = ([\d.]+);/)[1]
}
function spec(tag){
  const match=/^(android|macos|windows|ios)-v(\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.[1-9]\d*)?)$/.exec(tag)
  assert(match,'Use a platform-vX.Y.Z or platform-vX.Y.Z-beta.N tag')
  const [,platform,v]=match
  assert.equal(v,versions[platform],'Tag must match the platform version in source')
  const file={windows:'launchpad-companion-'+v+'-windows-x64-setup.exe',ios:'Launchpad-'+v+'-ios-device-unsigned.zip',
    macos:'launchpad-companion-'+v+'-mac-arm64.dmg',android:'Launchpad-'+v+'-android.apk'}[platform]
  return {platform,v,file}
}
function verify(path,{platform,v}){
  if(platform==='android'){
    const sdk=process.env.ANDROID_HOME||process.env.ANDROID_SDK_ROOT||join(homedir(),'Library/Android/sdk')
    const dir=join(sdk,'build-tools')
    const tools=join(dir,readdirSync(dir).filter(x=>/^\d+\.\d+\.\d+$/.test(x)).sort((a,b)=>a.localeCompare(b,'en',{numeric:true})).at(-1))
    const identity=json('android/upgrade-baseline.json')
    const info=cmd(join(tools,'aapt'),'dump','badging',path).split('\n')[0]
    assert(info.includes("name='"+identity.applicationId+"'")&&info.includes("versionName='"+v+"'")&&info.includes("versionCode='"+code+"'"))
    assert(code>=identity.minimumVersionCode)
    const cert=cmd(join(tools,'apksigner'),'verify','--verbose','--print-certs',path)
    assert.deepEqual([...cert.matchAll(/Signer #\d+ certificate SHA-256 digest: ([a-f0-9]+)/gi)].map(m=>m[1].toLowerCase()),[identity.certificateSha256])
  }else if(platform==='macos'){
    const pin=json('desktop/mac-signing-baseline.json')
    const mount=mkdtempSync(join(tmpdir(),'launchpad-check-'))
    cmd('hdiutil','attach','-readonly','-nobrowse','-noautoopen','-mountpoint',mount,path)
    try{
      const apps=readdirSync(mount).filter(name=>name.endsWith('.app'))
      assert.equal(apps.length,1)
      const app=join(mount,apps[0])
      assert.equal(cmd('/usr/libexec/PlistBuddy','-c','Print :CFBundleShortVersionString',join(app,'Contents/Info.plist')),v)
      for(const [target,id] of [[app,pin.appIdentifier],[join(app,'Contents/Resources/agent/native/mac-control'),pin.helperIdentifier]])
        cmd('codesign','--verify','--strict','-R','=identifier "'+id+'" and certificate leaf = H"'+pin.certificateSha1+'"',target)
      cmd('codesign','--verify','--deep','--strict',app)
    }finally{cmd('hdiutil','detach',mount)}
  }else if(platform==='windows'){
    const exe=readFileSync(path)
    assert(exe.length>1e7 && exe.readUInt16LE(0)===0x5a4d && exe.readUInt32LE(exe.readUInt32LE(60))===0x4550)
  }else{
    const root='Launchpad.app/'
    const names=cmd('unzip','-Z1',path).split('\n')
    assert(names.includes(root+'Launchpad') && !names.some(n=>n.includes('_CodeSignature/')||n.endsWith('.mobileprovision')))
    const plist=execFileSync('unzip',['-p',path,root+'Info.plist'])
    const field=k=>execFileSync('plutil',['-extract',k,'raw','-'],{input:plist,encoding:'utf8'}).trim()
    assert.equal(field('CFBundleShortVersionString'),v)
    assert.equal(field('CFBundleIdentifier'),'com.moyuu.launchpad.ios')
  }
  console.log('Verified',platform,v,sha(path))
}
const [, ,mode,tag,source]=process.argv
if(mode==='test'){
  for(const [platform,v] of Object.entries(versions)){
    assert.equal(spec(platform+'-v'+v).platform,platform)
    assert.throws(()=>spec(platform+'-v999.0.0'))
  }
  for(const bad of ['v1.0.0','ios-../a','mac-v1.0.0','windows-v1.0.0;'])assert.throws(()=>spec(bad))
  console.log('Accepted only matching platform versions',versions)
  process.exit(0)
}
const {file,platform,v}=spec(tag)
const signed=['macos','android'].includes(platform)
const head=cmd('git','rev-parse','HEAD')
const api=(...args)=>cmd('gh','api',...args)
const draftList=()=>JSON.parse(api('--paginate','--slurp','repos/'+repo+'/releases?per_page=100')).flat().filter(r=>r.tag_name===tag)
if(mode==='check'){
  verify(source,spec(tag))
}else if(mode==='select'){
  assert.equal(cmd('git','rev-parse','refs/tags/'+tag+'^{commit}'),head)
  cmd('git','merge-base','--is-ancestor',head,'origin/main')
  writeFileSync(process.env.GITHUB_OUTPUT,'platform='+platform+'\nfile='+file+'\n',{flag:'a'})
}else if(mode==='stage'){
  assert(signed)
  assert.equal(cmd('git','status','--porcelain'),'','Use a clean checkout')
  assert.equal(cmd('git','ls-remote','git@github.com:'+repo+'.git','refs/heads/main').split(/\s/)[0],head)
  assert.equal(cmd('git','ls-remote','git@github.com:'+repo+'.git','refs/tags/'+tag),'')
  const path=resolve('work/client-release',file)
  mkdirSync('work/client-release',{recursive:true})
  assert(!existsSync(path),'Retain existing artifacts. Use a clean staging directory.')
  copyFileSync(platform==='android'?'android/app/build/outputs/apk/release/app-release.apk':'desktop/dist/'+file,path)
  verify(path,spec(tag))
  assert.equal(draftList().length,0,'Existing release or draft, inspect before retrying')
  cmd('gh','release','create',tag,path,'--repo',repo,'--draft','--target',head,'--title',tag,'--notes','Verified local build at '+head)
  cmd('git','tag','-a',tag,head,'-m','sha256 '+sha(path)+' '+file)
  console.log('Draft created. To release, push only refs/tags/'+tag+' to '+repo)
}else if(mode==='publish'){
  assert(process.env.GITHUB_ACTIONS==='true'&&process.env.GITHUB_REPOSITORY===repo&&process.env.GITHUB_REF==='refs/tags/'+tag)
  const path=resolve('work/publish',file)
  mkdirSync('work/publish',{recursive:true})
  const releases=draftList()
  const notes=platform==='ios'?'iOS 未签名设备构建，不能直接安装，需自行签名。Unsigned device build.':platform==='windows'?'Windows x64 安装包，未使用 Authenticode 签名。':'本机原签名已核验。'
  const prerelease=v.includes('-')
  if(signed){
    assert.equal(releases.length,1)
    const [r]=releases
    assert(r.draft && r.target_commitish===head && r.assets.length===1 && r.assets[0].name===file)
    const data=execFileSync('gh',['api','repos/'+repo+'/releases/assets/'+r.assets[0].id,'-H','Accept: application/octet-stream'],{maxBuffer:512*1024*1024})
    writeFileSync(path,data)
    assert.equal(cmd('git','for-each-ref','--format=%(contents:subject)','refs/tags/'+tag),'sha256 '+sha(path)+' '+file)
    verify(path,spec(tag))
    const fresh=draftList()
    assert(fresh.length===1 && fresh[0].draft && fresh[0].id===r.id && fresh[0].assets.length===1 && fresh[0].assets[0].id===r.assets[0].id && fresh[0].assets[0].name===file)
    api('-X','PATCH','repos/'+repo+'/releases/'+r.id,'-F','draft=false','-F','prerelease='+prerelease,'-f','make_latest=false','-f','body='+notes+'\n\nSHA256 '+sha(path)+'  '+file+'\nCommit '+head)
  }else{
    assert.equal(releases.length,0)
    copyFileSync(source,path)
    verify(path,spec(tag))
    cmd('gh','release','create',tag,path,'--repo',repo,'--verify-tag','--latest=false','--title',tag+(platform==='ios'?' · 未签名 Unsigned':''),'--notes',notes+'\n\nSHA256 '+sha(path)+'  '+file+'\nCommit '+head,...(prerelease?['--prerelease']:[]))
  }
  const published=JSON.parse(api('repos/'+repo+'/releases/tags/'+tag))
  assert(!published.draft && published.assets.length===1 && published.assets[0].name===file && published.assets[0].digest==='sha256:'+sha(path))
}else throw Error('Choose test, select, check, stage or publish')
