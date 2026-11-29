const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  isElectron: true,

  startIncomingFile: (meta) => ipcRenderer.invoke('start-incoming-file', meta),
  writeIncomingChunk: (data) => ipcRenderer.invoke('write-incoming-chunk', data),
  finishIncomingFile: (data) => ipcRenderer.invoke('finish-incoming-file', data),
  cancelIncomingFile: (data) => ipcRenderer.invoke('cancel-incoming-file', data),

  showItemInFolder: (filePath) => ipcRenderer.invoke('show-item-in-folder', filePath),
  openDownloadsFolder: () => ipcRenderer.invoke('open-downloads-folder'),
  getDownloadFolder: () => ipcRenderer.invoke('get-download-folder'),
  selectDownloadFolder: () => ipcRenderer.invoke('select-download-folder'),

  getServerInfo: () => ipcRenderer.invoke('get-server-info'),
  getDiscoveredPeers: () => ipcRenderer.invoke('get-discovered-peers'),
  trustPeerCert: (peer) => ipcRenderer.invoke('trust-peer-cert', peer),

  onDiscoveredPeers: (callback) => {
    const handler = (_event, peers) => callback(peers);
    ipcRenderer.on('discovered-peers', handler);
    return () => ipcRenderer.removeListener('discovered-peers', handler);
  },
});
