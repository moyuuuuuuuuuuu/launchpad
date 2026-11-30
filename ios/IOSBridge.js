(() => {
  let saved = window.__launchpadInitialState || '{}', sequence = 0;
  const send = (op, data = {}) => window.webkit.messageHandlers.launchpad.postMessage({op,...data});
  const pending = new Map();
  window.IOSProof = {
    resolve(id, value, error) { const call = pending.get(id); if (!call) return; pending.delete(id); clearTimeout(call.timer); error ? call.reject(new Error(error)) : call.resolve(!!value.valid); },
    verify(key,id,challenge,response) { return new Promise((resolve,reject) => { const callId = 'proof-' + (++sequence); const timer = setTimeout(() => { pending.delete(callId); reject(new Error('电脑身份校验超时')); },5000); pending.set(callId,{resolve,reject,timer}); send('verify',{id:callId,key,computer:id,challenge,response}); }); }
  };
  window.LaunchpadNative = {
    platform:'ios',
    loadState:() => saved,
    saveState:value => { saved = value; send('save',{value}); },
    request:(id,method,address,token,body) => send('request',{id,method,address,token,body}),
    discover:id => send('discover',{id}),
    setTheme:theme => send('theme',{theme}),
    screenPolicy:(awake,direction,dim) => send('screen',{awake,direction,dim}),
    backgroundApp:() => {},
  };
  const install = () => {
    if (window.LaunchpadConnection) window.LaunchpadConnection.verifyIdentity = async (key,id,challenge,response) => { try { return await window.IOSProof.verify(key,id,challenge,response); } catch { return false; } };
    const hint = document.querySelector('.lp-screenhint'); if (hint) hint.textContent = 'iPhone / iPad 支持前台常亮和屏保调暗，手动方向切换需要系统允许旋转。';
  };
  document.addEventListener('DOMContentLoaded',install,{once:true});
})();
