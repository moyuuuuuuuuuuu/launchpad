(function (scope) {
  'use strict';
  scope.createLaunchpadNativeExport = function ({native,callbacks,nextId,isDemo}) {
    return async function (name,text) {
      if(isDemo())throw new Error('演示模式不会导出真实账户或任务记录');
      if(typeof native?.saveFile!=='function')throw new Error('请更新原生客户端后导出文件');
      if(typeof name!=='string'||!/^launchpad-(?:account-\d{8}T\d{6}Z|(?:tasks|delegations)-history-[a-f0-9]{8})\.json$/.test(name)||typeof text!=='string')throw new Error('导出文件信息无效');
      const bytes=new TextEncoder().encode(text);if(bytes.length>2*1024*1024)throw new Error('导出文件超过 2 MB');
      JSON.parse(text);
      let binary='';for(let offset=0;offset<bytes.length;offset+=8192)binary+=String.fromCharCode(...bytes.subarray(offset,offset+8192));
      // Use the system save dialog directly. Account data never enters the transfer shelf.
      return new Promise((resolve,reject)=>{
        const id='export-'+nextId(),timer=setTimeout(()=>{callbacks.delete(id);reject(new Error('文件保存结果未确认，请检查保存位置'));},120000);
        callbacks.set(id,{timer,resolve:value=>value?.ok===true?resolve(value):reject(new Error('系统未确认文件保存')),reject});
        try{native.saveFile(id,name,btoa(binary));}catch(error){clearTimeout(timer);callbacks.delete(id);reject(error);}
      });
    };
  };
})(typeof window==='object'?window:globalThis);
