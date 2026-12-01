const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('avHost', {
  onTask: callback => ipcRenderer.on('av:task', (_, task) => callback(task)),
  reply: (id, result, error) => ipcRenderer.send('av:reply', id, result, error),
  microphone: (id, pcm) => ipcRenderer.send('av:microphone', id, pcm),
  camera: (id, rgba) => ipcRenderer.send('av:camera', id, rgba),
  onSpeaker: callback => ipcRenderer.on('av:speaker', (_, id, pcm) => callback(id, pcm)),
});
