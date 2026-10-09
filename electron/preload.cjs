const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  isElectron: true,

  // Direct-to-Disk Stream Handling
  startIncomingFile: (meta) => ipcRenderer.invoke('start-incoming-file', meta),
  writeIncomingChunk: (data) => ipcRenderer.invoke('write-incoming-chunk', data),
  finishIncomingFile: (data) => ipcRenderer.invoke('finish-incoming-file', data),
  cancelIncomingFile: (data) => ipcRenderer.invoke('cancel-incoming-file', data),

  // Native System & Folder Integration
  showItemInFolder: (path) => ipcRenderer.invoke('show-item-in-folder', path),
  openDownloadsFolder: () => ipcRenderer.invoke('open-downloads-folder'),
  getDownloadFolder: () => ipcRenderer.invoke('get-download-folder'),
  selectDownloadFolder: () => ipcRenderer.invoke('select-download-folder'),

  // Server & Connection info
  getServerInfo: () => ipcRenderer.invoke('get-server-info'),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  showNotification: (options) => ipcRenderer.invoke('show-notification', options),

  // Network Peer Discovery
  onDiscoveredPeer: (callback) => {
    ipcRenderer.on('discovered-peer', (_event, peer) => callback(peer));
  }
});
