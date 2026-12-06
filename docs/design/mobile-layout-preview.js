// Uses the real app layout and existing isolated demo. No server or OS controls.
(() => {
  const demo=document.querySelector('.lp-enterdemo');
  if(demo.disabled){const observer=new MutationObserver(()=>{if(!demo.disabled){observer.disconnect();demo.click();}});observer.observe(demo,{attributes:true,attributeFilter:['disabled']});}else demo.click();
  const note=document.createElement('p'); note.textContent='布局预览 · 示例数据，不连接真实电脑';
  note.style.cssText='margin:0;padding:8px 16px;color:var(--lp-sub);font:inherit';
  document.querySelector('#lp-dark').prepend(note);
  if(new URL(location.href).searchParams.get('largeText')==='1'){
    const style=document.createElement('style');style.textContent='#lp-dark button,#lp-dark label,#lp-dark input,#lp-dark select,#lp-dark .lp-padlabel{font-size:20px!important;line-height:1.5!important}';
    document.head.append(style);note.textContent+=' · 模拟大字号';
  }
})();
