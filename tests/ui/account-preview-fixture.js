(() => {
  const root=document.querySelector('#lp-dark'),state={},notice=document.createElement('p');notice.textContent='隔离账户界面预览 · 所有状态仅在内存模拟，不发送邮件、不扣款、不保存真实配置。请勿输入真实密码。';notice.style.cssText='padding:12px 16px;border-bottom:1px solid var(--card-border);margin:0;color:var(--lp-sub);background:var(--lp-bg)';
  root.prepend(notice);root.querySelector('.lp-homeview').hidden=true;root.dataset.view='preferences';for(const page of root.querySelectorAll('.lp-page'))page.hidden=!page.classList.contains('lp-preferencesview');
  window.createLaunchpadLicensing({root,state,device:()=>null,api:async()=>({configured:false}),save(){},isDemo:()=>false,toast(){}});
  for(const pane of root.querySelectorAll('[data-pref-pane]'))pane.hidden=pane.dataset.prefPane!=='license';
  for(const tab of root.querySelectorAll('[data-pref]'))tab.setAttribute('aria-pressed',String(tab.dataset.pref==='license'));
  let status={configured:true,version:'1.0.0',authenticated:false,deviceId:'d_'+'a'.repeat(64),account:null,localLicense:{canUsePro:false,access:'free'},hasCredential:false,refreshAfter:'2099-01-01T00:00:00.000Z'};
  const account={id:'acct_'+'b'.repeat(32),email:'preview@example.test',seatLimit:3,seatsUsed:1,devices:[{id:status.deviceId,name:'示例平板 · 此设备',state:'active'}],entitlement:{subscription:{plan:'monthly',continuousSince:'2027-01-10T00:00:00.000Z',continuousPaidMonths:3}}};
  const client={async run(operation,input){
    if(operation==='metadata')return {emailConfigured:true,accountExportSupported:true};if(operation==='code')return {challengeId:'preview-only'};
    if(['login','register','recover'].includes(operation))status={...status,authenticated:true,account:{...account,email:input.email||account.email},recoveryKey:operation==='login'?null:'P'.repeat(43)};
    if(operation==='ackRecovery')status.recoveryKey=null;
    if(['trial','activate','refresh'].includes(operation))status={...status,hasCredential:true,localLicense:{canUsePro:true,access:'trial',trialUntil:'2027-01-17T00:00:00.000Z'}};
    if(operation==='import')status={...status,hasCredential:true,localLicense:{canUsePro:true,access:'fallback',fallbackFeatureVersion:'1.0'}};
    if(operation==='backup')return {text:'{"type":"launchpad-license-backup","previewOnly":true}'};
    if(operation==='logout')status={...status,authenticated:false,account:null,remoteConfirmed:true};
    if(operation==='release'){account.seatsUsed=0;account.devices=[];status.localLicense={canUsePro:false,access:'revoked'};}
    return structuredClone(status);
  }};
  const ui=window.createLaunchpadAccountPane({root,client,supported:true,isDemo:()=>false,toast(){},copy:async()=>{},synchronize:async()=>{throw new Error('隔离预览没有真实电脑');}});
  void ui.open().then(()=>{root.querySelector('[aria-label="账户邮箱"]').value='preview@example.test';root.querySelector('[aria-label="账户密码"]').value='preview-password-only';});
})();
