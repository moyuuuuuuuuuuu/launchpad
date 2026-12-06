window.createLaunchpadReleasePane=function(context){
  'use strict';
  const node=(tag,css,text)=>{const value=document.createElement(tag);if(css)value.className=css;if(text!==undefined)value.textContent=text;return value;};
  const section=node('section','lp-license-card lp-release-card');section.setAttribute('aria-label','版本与永久回退');
  const notice=node('p','lp-note'),details=node('dl','lp-license-details'),check=node('button','lp-localbutton','检查正式版本'),actions=node('div','lp-account-actions'),progress=node('p','lp-note'),history=node('details','lp-release-history'),rows=node('div');
  notice.setAttribute('role','status');check.type='button';history.append(node('summary','','历史正式版本'),rows);history.hidden=true;
  progress.setAttribute('role','status');progress.hidden=true;
  section.append(node('h3','','版本与永久回退'),notice,details,check,actions,progress,history,node('p','lp-note','更新和回退不会购买或续订。永久回退按已取得的功能版本范围生效，原配对与配置保留。'));
  context.root.querySelector('[data-pref-pane="about"]').append(section);
  let busy=false,generation=0,last=null,downloadVersion='';
  const size=value=>value>=1024**3?(value/1024**3).toFixed(1)+' GB':value>=1024**2?(value/1024**2).toFixed(1)+' MB':Math.ceil(value/1024)+' KB';
  function action(label,operation,input){const button=node('button','lp-localbutton',label);button.type='button';button.disabled=busy;button.addEventListener('click',()=>void perform(operation,input));actions.append(button);return button;}
  function render(result){last=result;details.replaceChildren();rows.replaceChildren();actions.replaceChildren();history.hidden=!result?.catalog;progress.hidden=!downloadVersion;check.disabled=busy||!context.supported||result?.configured===false||context.isDemo();
    const add=(label,value)=>details.append(node('dt','',label),node('dd','',value));
    if(context.isDemo()){notice.textContent='演示模式只展示界面，不读取或下载真实版本。';return;}
    if(!context.supported){notice.textContent='请使用支持版本目录的 Android / iOS 安装版。';return;}
    if(!result){notice.textContent='正在读取本机版本…';return;}
    add('本机版本',result.version+' · 构建 '+result.build);
    if(!result.configured){notice.textContent='正式版本交付尚未配置，当前没有可验证的下载；已安装版本和许可可继续使用。';return;}
    notice.textContent=result.error||(!result.catalog?'尚未读取正式目录，点击检查版本。':result.downloadSupported?'版本目录已验签并保存。下载后会核对 APK，安装仍需你在系统页面确认。':'版本目录已验签并保存；本平台暂未开放安装包下载。');
    const selected=result.recommendation;
    if(selected?.latest)add('最新免费版本',selected.latest.release.version);
    if(selected?.pro)add('许可匹配的 Pro 版本',selected.pro.release.version);
    else if(result.catalog)add('Pro 版本','本机暂未验证到匹配的有效许可');
    if(selected?.pro?.blocked)add('回退准备',{'compatible-rebuild-required':'需要更高构建号的兼容回退包','signer-mismatch':'安装签名不匹配，不能覆盖升级','installed-signer-required':'需要先完成原安装签名校验'}[selected.pro.blocked]||'暂不可安装');
    if(result.downloadSupported){
      if(result.prepared){add('已下载',result.prepared.version+' · 构建 '+result.prepared.build+' · '+size(result.prepared.size));action(result.canInstallPackages?'继续安装':'允许此来源安装',result.canInstallPackages?'install':'installSettings',{id:result.prepared.id});action('移除下载','discard',{id:result.prepared.id});}
      if(selected?.latest&&!selected.latest.blocked&&result.prepared?.version!==selected.latest.release.version)action('下载最新版 '+selected.latest.release.version,'download',{version:selected.latest.release.version});
      if(selected?.pro&&!selected.pro.blocked&&selected.pro.release.version!==selected.latest?.release.version&&result.prepared?.version!==selected.pro.release.version)action('下载回退版 '+selected.pro.release.version,'download',{version:selected.pro.release.version});
      if(result.catalog&&!selected?.latest)notice.textContent='目录中暂未提供本平台安装包。';
    }
    if(downloadVersion){const cancel=node('button','lp-localbutton','取消下载');cancel.type='button';cancel.addEventListener('click',()=>void cancelDownload());actions.append(cancel);}
    for(const release of result.catalog?.releases||[]){const artifact=release.artifacts.find(value=>value.target===result.platform);if(!artifact)continue;rows.append(node('p','lp-note',release.version+' · 功能分支 '+release.featureVersion+' · 构建 '+artifact.build));}
  }
  async function load(operation='status'){
    const ticket=++generation;if(!context.supported||context.isDemo()){render(null);return;}busy=true;check.disabled=true;
    let failure='';
    try{const result=await context.client.run(operation);if(ticket===generation&&!context.isDemo())render(result);}
    catch(error){if(ticket===generation){failure=error.message;render(last?{...last,catalog:null,recommendation:null}:null);}}
    finally{if(ticket===generation){busy=false;render(last);if(failure)notice.textContent=failure;}}
  }
  async function perform(operation,input){
    if(busy||context.isDemo())return;const ticket=++generation;busy=true;downloadVersion=operation==='download'?input.version:'';if(downloadVersion)progress.textContent='正在下载 '+downloadVersion+'，校验完成后可继续安装…';render(last);let message='';
    try{const result=await context.client.run(operation,input);if(ticket!==generation||context.isDemo())return;if(operation==='install'||operation==='installSettings'){if(result.needsPermission){if(last)last={...last,canInstallPackages:false};message='需要在系统设置中允许此来源安装；返回后请再次点击安装。';}else if(result.openedSettings)message='请在系统页面确认权限；返回后不会自动安装。';else message='已交给系统确认安装；是否完成以重新打开后的本机版本为准。';}else last=result;}
    catch(error){if(ticket===generation)message=error.message;}
    finally{if(ticket===generation){busy=false;downloadVersion='';render(last);if(message)notice.textContent=message;}}
  }
  async function cancelDownload(){generation++;busy=false;downloadVersion='';try{await context.client.cancel();}catch{}await load();}
  window.addEventListener('launchpad-release-progress',event=>{const value=event.detail;if(!busy||!downloadVersion||value?.version!==downloadVersion||!Number.isSafeInteger(value.received)||!Number.isSafeInteger(value.total)||value.received<0||value.received>value.total||value.total<1)return;progress.textContent=value.received===value.total?'下载完成，正在校验 APK…':size(value.received)+' / '+size(value.total);});
  check.addEventListener('click',()=>{if(!busy)void load('refresh');});
  context.root.querySelector('[data-pref="about"]').addEventListener('click',()=>{if(!busy)void load();});
  render(null);return {suspend(){generation++;busy=false;downloadVersion='';progress.hidden=true;context.client?.suspend();},resume(){if(!context.isDemo()&&!context.root.querySelector('[data-pref-pane="about"]').hidden&&!context.root.querySelector('.lp-preferencesview')?.hidden&&!busy)void load();},refresh:load};
};
