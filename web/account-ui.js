window.createLaunchpadAccountPane = function (context) {
  'use strict';
  const {root,client,isDemo,toast}=context, pane=root.querySelector('[data-pref-pane="license"]');
  if(!pane)return;
  const node=(tag,cls,text)=>{const value=document.createElement(tag);if(cls)value.className=cls;if(text!==undefined)value.textContent=text;return value;};
  const button=(label,action)=>{const value=node('button','lp-localbutton',label);value.type='button';value.addEventListener('click',()=>void task(action));return value;};
  const field=(label,input)=>{const value=node('label','lp-field',label);input.setAttribute('aria-label',label);value.append(input);return value;};
  const section=node('section','lp-license-card lp-account-card');section.setAttribute('aria-label','官方账户与设备');
  const heading=node('h3','','账户与设备'),notice=node('p','lp-note');notice.setAttribute('role','status');notice.setAttribute('aria-live','polite');
  const failure=node('p','lp-error');failure.setAttribute('role','alert');
  const switches=node('div','lp-account-actions'),modes={};let mode='login',busy=false,status=null,metadata=null,challenge=null,lastAutomaticAttempt=0,keyVisible=false;
  const form=node('form','lp-account-form');
  const email=node('input');email.type='email';email.autocomplete='email';email.maxLength=254;email.required=true;
  const password=node('input');password.type='password';password.minLength=12;password.maxLength=128;password.required=true;
  const code=node('input');code.inputMode='numeric';code.pattern='[0-9]{6}';code.maxLength=6;code.autocomplete='one-time-code';
  const recovery=node('input');recovery.type='password';recovery.autocomplete='off';recovery.maxLength=43;
  const recoveryType=node('select');for(const [value,text] of [['email','邮箱验证码'],['key','恢复密钥']]){const option=node('option','',text);option.value=value;recoveryType.append(option);}
  const emailField=field('账户邮箱',email),passwordField=field('账户密码',password),codeField=field('邮箱验证码',code),recoveryField=field('账户恢复密钥',recovery),typeField=field('找回方式',recoveryType);
  const codeButton=button('发送验证码',async()=>{
    if(!email.reportValidity())return;
    const result=await client.run('code',{email:email.value,purpose:mode==='register'?'register':'recover'});
    challenge={id:result.challengeId,email:email.value,purpose:mode};notice.textContent='验证码发送已提交，请检查邮箱。';
  });
  const submit=node('button','lp-localbutton primary','登录');submit.type='submit';
  for(const [value,label] of [['login','登录'],['register','注册账户'],['recover','找回密码']]){
    modes[value]=button(label,async()=>{mode=value;challenge=null;code.value='';password.value='';recovery.value='';controls();});switches.append(modes[value]);
  }
  recoveryType.addEventListener('change',()=>{challenge=null;code.value='';recovery.value='';controls();});
  email.addEventListener('input',()=>{if(challenge?.email!==email.value){challenge=null;code.value='';}});
  form.append(emailField,typeField,codeButton,codeField,recoveryField,passwordField,submit);
  form.addEventListener('submit',event=>{event.preventDefault();void task(async()=>{
    const input={password:password.value};
    if(mode==='login')input.email=email.value;
    else if(mode==='recover'&&recoveryType.value==='key'){input.email=email.value;input.recoveryKey=recovery.value;}
    else{if(!challenge||challenge.email!==email.value||challenge.purpose!==mode)throw new Error('请先为当前邮箱发送相应用途的验证码');input.challengeId=challenge.id;input.code=code.value;}
    try{status=await client.run(mode,input);challenge=null;notice.textContent='账户已安全保存在本机。';context.changed?.();try{await activateGranted();}catch(error){throw new Error('账户已登录，Pro 激活未完成：'+error.message);}}
    finally{password.value='';code.value='';recovery.value='';}
  });});
  const keyPanel=node('section','lp-account-recovery');
  const keyValue=node('input');keyValue.type='password';keyValue.readOnly=true;keyValue.autocomplete='off';keyValue.setAttribute('aria-label','新账户恢复密钥');
  const acknowledged=node('input');acknowledged.type='checkbox';const acknowledgment=node('label','lp-account-ack');acknowledgment.append(acknowledged,document.createTextNode('我已将恢复密钥保存在安全位置'));
  const ackButton=button('确认已保存恢复密钥',async()=>{if(!acknowledged.checked)throw new Error('请先保存恢复密钥，再勾选确认');status=await client.run('ackRecovery');keyValue.value='';acknowledged.checked=false;await activateGranted();});
  acknowledged.addEventListener('change',controls);
  keyPanel.append(node('h4','','保存账户恢复密钥'),node('p','lp-note','此密钥可用于重设密码。确认前会在本机加密保留；不要把它发给他人。'),keyValue,
    button('显示 / 隐藏密钥',async()=>{keyVisible=!keyVisible;}),button('复制恢复密钥',async()=>{if(!status?.recoveryKey)throw new Error('没有待保存的恢复密钥');await context.copy(status.recoveryKey);toast('恢复密钥已复制，请妥善保管','success');}),acknowledgment,ackButton);
  const summary=node('dl','lp-license-details'),actions=node('div','lp-account-actions'),deviceList=node('div','lp-account-devices');deviceList.setAttribute('aria-label','已激活设备');
  async function activateGranted() {
    if(!status?.authenticated||status.licenseConfigured===false||status.recoveryKey||status.account?.entitlement?.subscription?.active!==true||status.localLicense?.canUsePro||status.localLicense?.subjectId&&status.localLicense.subjectId!==status.account.id)return false;
    await savedAndSync('activate');return true;
  }
  async function savedAndSync(operation) {
    status=await client.run(operation);context.changed?.();
    if(status.authenticated){try{status=await client.run('account');}catch{/* The signed local credential is already saved; account details can refresh later. */}}
    try{await context.synchronize();notice.textContent='本机授权已保存，并已同步到当前电脑。';}
    catch(error){notice.textContent='本机授权已安全保存；当前电脑尚未同步：'+error.message;}
  }
  const trialButton=button('开始 7 天试用',async()=>{if(!window.confirm('现在开始 7 天 Pro 试用？无需付款，试用从成功连接正式版电脑并获得授权时开始，不会自动购买或续费。'))return;await savedAndSync('trial');});
  const activateButton=button('激活或恢复本机授权',()=>savedAndSync('activate'));
  const refreshButton=button('联网刷新本机授权',()=>savedAndSync('refresh'));
  const syncButton=button('同步授权到当前电脑',async()=>{await context.synchronize();notice.textContent='已同步当前电脑授权。';context.changed?.();});
  const accountButton=button('刷新账户与席位',async()=>{status=await client.run('account');if(status.hasCredential&&status.licenseConfigured!==false){status=await client.run('refresh');context.changed?.();}await activateGranted();});
  const exportButton=button('导出账户资料',async()=>{
    if(!window.confirm('导出账户邮箱、设备席位、订阅和操作记录到 JSON 文件？请将文件保存到你信任的位置。'))return;
    const file=await client.run('export');await context.exportFile(file.name,file.text);notice.textContent='账户资料已保存。';
  });
  const logoutButton=button('退出账户',async()=>{status=await client.run('logout');notice.textContent=status.remoteConfirmed?'已退出账户，已取得的本机许可继续保留。':'本机已退出；服务端退出未确认，旧会话仍会按期限失效。本机许可继续保留。';});
  actions.append(trialButton,activateButton,refreshButton,syncButton,accountButton,exportButton,logoutButton);
  const offline=node('section','lp-account-offline'),offlineText=node('textarea','lp-license-credential');offlineText.maxLength=192*1024;offlineText.rows=4;offlineText.spellcheck=false;offlineText.autocomplete='off';
  const importButton=button('验证并恢复到本机',async()=>{
    status=await client.run('import',{text:offlineText.value});offlineText.value='';context.changed?.();
    notice.textContent='离线许可已验证并安全保存到本机，未联系授权服务。需要时可另行同步到当前电脑。';
  });
  const backupButton=button('复制本机许可备份',async()=>{const backup=await client.run('backup');await context.copy(backup.text);toast('本机许可备份已复制，只能在同一设备身份上恢复，请妥善保管','success');});
  offlineText.addEventListener('input',controls);
  const offlineActions=node('div','lp-account-actions');offlineActions.append(importButton,backupButton);
  offline.append(node('h4','','离线许可恢复'),node('p','lp-note','可粘贴本机的签名许可或许可备份，无需登录、联网或连接电脑。仅恢复已签发给此设备的权益；换机需重新激活。备份不包含密码、登录会话或设备私钥。'),field('本机离线许可或许可备份',offlineText),offlineActions);
  section.append(heading,notice,failure,summary,switches,form,keyPanel,actions,deviceList,offline,node('p','lp-note','月付 / 年付购买暂未开放。注册和试用不会扣款，也不会自动续费。'));
  pane.insertBefore(section,pane.querySelector('.lp-license-card'));
  async function task(action) {
    if(busy)return;if(isDemo()){notice.textContent='演示模式不会读取真实账户、发送验证码或开启试用。';return;}
    busy=true;failure.textContent='';controls();
    try{await action();render();}
    catch(error){failure.textContent=error.message||'账户操作未完成，原有授权保留';toast(failure.textContent,'error');try{status=await client.run('status');render();}catch{}}
    finally{busy=false;controls();}
  }
  function controls() {
    const configured=!!context.supported&&status?.configured===true&&!isDemo(),logged=!!status?.authenticated,pending=!!status?.recoveryKey;
    for(const control of section.querySelectorAll('input,button,select,textarea'))control.disabled=busy||!configured;
    for(const [value,control] of Object.entries(modes))control.setAttribute('aria-pressed',String(value===mode));
    switches.hidden=form.hidden=!configured||logged;keyPanel.hidden=!pending;actions.hidden=!configured;
    typeField.hidden=mode!=='recover';codeField.hidden=codeButton.hidden=mode==='login'||mode==='recover'&&recoveryType.value==='key';recoveryField.hidden=mode!=='recover'||recoveryType.value!=='key';
    code.required=!codeField.hidden;recovery.required=!recoveryField.hidden;password.autocomplete=mode==='login'?'current-password':'new-password';submit.textContent=mode==='login'?'登录':mode==='register'?'注册账户':'重设密码并登录';
    codeButton.disabled=busy||!configured||metadata?.emailConfigured!==true;
    const licenses=status?.licenseConfigured!==false;
    trialButton.hidden=activateButton.hidden=refreshButton.hidden=syncButton.hidden=!licenses;
    trialButton.disabled=busy||!licenses||!logged||pending||!/^\d+\.\d+\.\d+$/.test(status?.version||'');activateButton.disabled=busy||!logged||pending;accountButton.disabled=busy||!logged;logoutButton.disabled=busy||!logged||pending;
    refreshButton.disabled=busy||!configured;syncButton.disabled=busy||!status?.hasCredential;ackButton.disabled=busy||!pending||!acknowledged.checked;
    exportButton.hidden=typeof context.exportFile!=='function';exportButton.disabled=busy||!configured||!logged||pending||metadata?.accountExportSupported!==true;
    offline.hidden=!configured||!licenses;importButton.disabled=busy||!configured||!offlineText.value.trim();backupButton.disabled=busy||!configured||!status?.hasCredential;
    section.setAttribute('aria-busy',String(busy));
  }
  function render() {
    summary.replaceChildren();deviceList.replaceChildren();keyValue.value=status?.recoveryKey||'';keyValue.type=keyVisible?'text':'password';
    if(!context.supported){notice.textContent='账户与试用需要新版原生平板端，现有免费功能可继续使用。';controls();return;}
    if(isDemo()){notice.textContent='演示模式不会读取真实账户、发送验证码或开启试用。';controls();return;}
    if(!status?.configured){notice.textContent='官方授权服务尚未配置，当前未开放账户注册、试用或购买。';controls();return;}
    const add=(label,value)=>summary.append(node('dt','',label),node('dd','',value));
    add('登录状态',status.authenticated?(status.account?.email||'已登录'):'尚未登录或登录已过期');
    add('本机 Pro',status.localLicense?.canUsePro?'当前版本可用':status.localLicense?.error||'当前版本未取得可用许可');
    if(status.localLicense?.subscriptionUntil)add('本机订阅有效至',new Date(status.localLicense.subscriptionUntil).toLocaleString('zh-CN'));
    if(status.localLicense?.access==='trial'&&status.localLicense.trialUntil)add('试用截止',new Date(status.localLicense.trialUntil).toLocaleString('zh-CN'));
    if(status.account?.entitlement?.subscription?.continuousPaidMonths!==undefined)add('计入回退的连续订阅',status.account.entitlement.subscription.continuousPaidMonths+' 个自然月');
    if(status.authenticated&&status.localLicense?.subjectId&&status.account?.id!==status.localLicense.subjectId)add('账户提示','本机许可属于之前激活的账户。切换登录不会转移许可；更换授权账户需先在原账户解绑。');
    if(status.localLicense?.fallbackFeatureVersion)add('永久回退许可','Pro '+status.localLicense.fallbackFeatureVersion+'（含修复补丁及更早版本）');
    if(status.account?.entitlement?.subscription?.active&&status.account.entitlement.subscription.endsAt)add('账户订阅有效至',new Date(status.account.entitlement.subscription.endsAt).toLocaleString('zh-CN'));
    if(status.account?.entitlement?.manualSubscription?.active)add('订阅来源','后台授予（非付款）');
    if(status.account){add('已用设备',status.account.seatsUsed+' / '+status.account.seatLimit);const right=status.account.entitlement;if(right?.subscription?.plan)add('订阅方式',right.subscription.plan==='annual'?'年付':'月付');if(right?.subscription?.continuousSince)add('连续覆盖起点',new Date(right.subscription.continuousSince).toLocaleDateString('zh-CN'));
      for(const device of status.account.devices.filter(value=>value.state==='active')){const row=node('div','lp-account-device');row.append(node('span','',device.name+(device.id===status.deviceId?' · 本机':'')),button('解绑',async()=>{if(!window.confirm('解绑“'+device.name+'”？该设备联网确认后不能继续使用 Pro，本机配置不会删除。'))return;await client.run('release',{deviceId:device.id});status=await client.run('account');context.changed?.();}));deviceList.append(row);}}
    controls();
  }
  async function open() {
    if(!context.supported||isDemo()){render();return;}
    return task(async()=>{
      status=await client.run('status');render();
      if(!status.configured)return;
      metadata=await client.run('metadata');
      if(status.authenticated)status=await client.run('account');
      if(status.hasCredential&&status.licenseConfigured!==false&&(status.authenticated||Date.parse(status.refreshAfter)<=Date.now())&&Date.now()-lastAutomaticAttempt>=60000){lastAutomaticAttempt=Date.now();status=await client.run('refresh');context.changed?.();}
      if(await activateGranted())return;
      notice.textContent=metadata.emailConfigured?(status.licenseConfigured===false?'账户注册、登录和找回已开放。Pro 激活与购买尚未开放。':'登录后可主动试用、管理设备和恢复已购许可。'):'邮件服务未就绪；暂不能注册或用邮箱找回。已有账户仍可登录或使用恢复密钥。';
    });
  }
  root.querySelector('[data-pref="license"]').addEventListener('click',()=>void open());
  let syncBusy=false,syncStamp='',attemptStamp='',lastSyncAttempt=0;
  async function syncConnected() {
    const target=context.connectedTarget?.();if(!context.supported||syncBusy||!target||isDemo())return;syncBusy=true;
    try {
      const current=await client.run('status');if(!current.configured||!current.hasCredential)return;
      const bundle=await client.run('bundle');if(!bundle||context.connectedTarget?.()!==target)return;
      const stamp=JSON.stringify([target.id,target.address,target.token,bundle]);if(stamp===syncStamp||stamp===attemptStamp&&Date.now()-lastSyncAttempt<30000)return;
      attemptStamp=stamp;lastSyncAttempt=Date.now();await context.synchronize(bundle,target);syncStamp=stamp;context.changed?.();
    }catch(error){if(!pane.hidden)notice.textContent='本机许可已保留，电脑授权同步未确认：'+error.message;}
    finally{syncBusy=false;}
  }
  render();return {open,refresh:open,syncConnected};
};
