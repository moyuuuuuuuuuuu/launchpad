const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('desktop', {
  avState: () => ipcRenderer.invoke('desktop:avState'),
  disconnectAV: id => ipcRenderer.invoke('desktop:disconnectAV', id),
  installAudioDriver: () => ipcRenderer.invoke('desktop:installAudioDriver'),
  activateCamera: () => ipcRenderer.invoke('desktop:activateCamera'),
  shareFiles: () => ipcRenderer.invoke('desktop:shareFiles'),
  openReceived: () => ipcRenderer.invoke('desktop:openReceived'),
  rename: name => ipcRenderer.invoke('desktop:rename',name),
  keepAvailable: value => ipcRenderer.invoke('desktop:keepAvailable', value),
  state: () => ipcRenderer.invoke('desktop:state'), renew: () => ipcRenderer.invoke('desktop:renew'), retry: () => ipcRenderer.invoke('desktop:retry'),
  revoke: id => ipcRenderer.invoke('desktop:revoke', id), autoStart: value => ipcRenderer.invoke('desktop:autoStart', value),
  copy: text => ipcRenderer.invoke('desktop:copy', text), permissions: () => ipcRenderer.invoke('desktop:permissions'), test: action => ipcRenderer.invoke('desktop:test', action)
});
