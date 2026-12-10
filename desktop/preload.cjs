const { contextBridge, ipcRenderer, webUtils } = require('electron');
contextBridge.exposeInMainWorld('desktop', {
  dropFiles:files=>ipcRenderer.invoke('desktop:shareDropped',files.map(file=>webUtils.getPathForFile(file))),
  discardPrepared:id=>ipcRenderer.invoke('desktop:discardPrepared',id),
  sendFiles:(files,targets,requestId)=>ipcRenderer.invoke('desktop:sendFiles',files,targets,requestId),
  fileJob:(id,action)=>ipcRenderer.invoke('desktop:fileJob',id,action),
  shareFiles: remaining => ipcRenderer.invoke('desktop:shareFiles',remaining),
  openReceived: () => ipcRenderer.invoke('desktop:openReceived'),
  rename: name => ipcRenderer.invoke('desktop:rename',name),
  keepAvailable: value => ipcRenderer.invoke('desktop:keepAvailable', value),
  windowsService: value => ipcRenderer.invoke('desktop:windowsService', value),
  state: () => ipcRenderer.invoke('desktop:state'), renew: () => ipcRenderer.invoke('desktop:renew'), retry: () => ipcRenderer.invoke('desktop:retry'),
  revoke: id => ipcRenderer.invoke('desktop:revoke', id), autoStart: value => ipcRenderer.invoke('desktop:autoStart', value),
  copy: text => ipcRenderer.invoke('desktop:copy', text), permissions: () => ipcRenderer.invoke('desktop:permissions'), test: action => ipcRenderer.invoke('desktop:test', action)
});
