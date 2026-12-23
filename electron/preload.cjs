// SPDX-License-Identifier: CPAL-1.0
// Copyright (c) 2026 Daniel Cook (cook0001), d/b/a PatchCraft. All Rights Reserved.
//
// The contents of this file are subject to the Common Public Attribution License
// Version 1.0 (the "License"); you may not use this file except in compliance
// with the License. You may obtain a copy of the License at
// https://opensource.org/license/CPAL-1.0. The License is based on the Mozilla
// Public License Version 1.1 but Sections 14 and 15 have been added to cover use
// of software over a computer network and provide for limited attribution for
// the Original Developer. In addition, Exhibit A has been modified to be
// consistent with Exhibit B.
//
// Software distributed under the License is distributed on an "AS IS" basis,
// WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for
// the specific language governing rights and limitations under the License.
//
// The Original Code is SimpleTransfer.
// The Initial Developer of the Original Code is Daniel Cook (cook0001).
// Commercial dual-licensing is available at https://patchcraft.dev/licensing/.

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
