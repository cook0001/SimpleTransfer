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

const { app, BrowserWindow, ipcMain, session, shell, dialog, Notification } = require('electron');
const crypto = require('node:crypto');
const dgram = require('node:dgram');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const UDP_PORT = 41235;
const DISCOVERY_INTERVAL_MS = 5000;
const PEER_TTL_MS = 16000;
const FILE_ID_RE = /^[a-f0-9]{16}$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;
const CERT_FP_RE = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;

let mainWindow = null;
let serverInstance = null;
let serverPort = 3000;
let serverProtocol = 'https';
let primaryIp = '127.0.0.1';
let localIps = [];
let localCertFingerprint = null;

let fileHelpers = null;
let downloadDir = null;
let settingsPath = null;

const instanceId = crypto.randomBytes(8).toString('hex');
const activeStreams = new Map();
const savedFiles = new Set();
const discoveredPeers = new Map();
const trustedPeerFingerprints = new Map(); // "host:port" -> SHA-256 cert fingerprint
const trustedHostFingerprints = new Map(); // "host" -> Set<SHA-256 cert fingerprint>

let udpSocket = null;
let discoveryInterval = null;

function loadSettings() {
  settingsPath = path.join(app.getPath('userData'), 'settings.json');
  downloadDir = path.join(app.getPath('downloads'), 'SimpleTransfer');
  try {
    if (fs.existsSync(settingsPath)) {
      const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      if (parsed && typeof parsed.downloadDir === 'string' && path.isAbsolute(parsed.downloadDir)) {
        downloadDir = parsed.downloadDir;
      }
    }
  } catch {
    // Keep default download directory if settings file is unreadable
  }
}

function saveSettings() {
  if (!settingsPath) return;
  try {
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    fs.writeFileSync(settingsPath, JSON.stringify({ downloadDir }, null, 2), { mode: 0o600 });
  } catch (err) {
    console.warn('Could not save settings:', err.message);
  }
}

function ensureDownloadDir() {
  if (!fs.existsSync(downloadDir)) {
    fs.mkdirSync(downloadDir, { recursive: true });
  }
}

function cleanupPartFile(partPath) {
  try {
    if (partPath && fs.existsSync(partPath)) {
      fs.unlinkSync(partPath);
    }
  } catch {
    // Best-effort cleanup
  }
}

function cleanupAllActiveStreams() {
  for (const [fileId, item] of activeStreams.entries()) {
    try {
      item.writeStream.destroy();
    } catch {}
    cleanupPartFile(item.partPath);
    activeStreams.delete(fileId);
  }
}

async function bootServer() {
  fileHelpers = await import('../lib/files.js');
  const { startServer, getLocalIpAddresses, getPrimaryIp } = await import('../server.js');
  const { loadOrCreateLocalCert } = await import('../lib/tls.js');

  const detectedPrimary = await getPrimaryIp();
  const detectedIps = getLocalIpAddresses();
  const certDir = path.join(app.getPath('userData'), 'tls');
  const tls = loadOrCreateLocalCert(certDir, [detectedPrimary, ...detectedIps]);
  localCertFingerprint = tls.fingerprint256;

  serverInstance = await startServer(3000, { tls, localMode: true });
  serverPort = serverInstance.port;
  serverProtocol = serverInstance.protocol;
  primaryIp = serverInstance.primaryIp || detectedPrimary || '127.0.0.1';
  localIps = serverInstance.ips;
}

function getActiveDiscoveredPeersList() {
  const now = Date.now();
  const list = [];
  for (const [id, peer] of discoveredPeers.entries()) {
    if (now - peer.lastSeen > PEER_TTL_MS) {
      discoveredPeers.delete(id);
    } else {
      list.push({
        instanceId: peer.instanceId,
        hostname: peer.hostname,
        address: peer.address,
        port: peer.port,
        protocol: peer.protocol,
        certFingerprint: peer.certFingerprint,
        platform: peer.platform,
      });
    }
  }
  return list;
}

function broadcastPeersToRenderer() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('discovered-peers', getActiveDiscoveredPeersList());
  }
}

function setupLocalDiscovery() {
  try {
    udpSocket = dgram.createSocket({ type: 'udp4', reuseAddr: true });

    udpSocket.on('error', (err) => {
      console.warn('[LAN Discovery] Socket error:', err.message);
    });

    udpSocket.on('message', (msg, rinfo) => {
      if (msg.length > 1024) return;
      let payload;
      try {
        payload = JSON.parse(msg.toString('utf8'));
      } catch {
        return;
      }

      if (
        !payload ||
        payload.app !== 'SimpleTransfer' ||
        payload.v !== 2 ||
        typeof payload.instanceId !== 'string' ||
        payload.instanceId === instanceId ||
        !/^[a-f0-9]{16}$/.test(payload.instanceId) ||
        !Number.isInteger(payload.port) ||
        payload.port < 1 ||
        payload.port > 65535 ||
        typeof payload.certFingerprint !== 'string' ||
        !CERT_FP_RE.test(payload.certFingerprint)
      ) {
        return;
      }

      const hostname = typeof payload.hostname === 'string'
        ? payload.hostname.replace(/[\r\n\t]/g, ' ').trim().slice(0, 64)
        : rinfo.address;

      discoveredPeers.set(payload.instanceId, {
        instanceId: payload.instanceId,
        hostname: hostname || rinfo.address,
        address: rinfo.address,
        port: payload.port,
        protocol: 'https',
        certFingerprint: payload.certFingerprint,
        platform: typeof payload.platform === 'string' ? payload.platform.slice(0, 24) : '',
        lastSeen: Date.now(),
      });

      broadcastPeersToRenderer();
    });

    udpSocket.bind(UDP_PORT, () => {
      try {
        udpSocket.setBroadcast(true);
        const sendBeacon = () => {
          if (!udpSocket || !localCertFingerprint) return;
          const message = Buffer.from(
            JSON.stringify({
              app: 'SimpleTransfer',
              v: 2,
              instanceId,
              port: serverPort,
              hostname: os.hostname().slice(0, 64),
              platform: process.platform,
              certFingerprint: localCertFingerprint,
            })
          );
          udpSocket.send(message, 0, message.length, UDP_PORT, '255.255.255.255', () => {});
          broadcastPeersToRenderer();
        };

        sendBeacon();
        discoveryInterval = setInterval(sendBeacon, DISCOVERY_INTERVAL_MS);
        discoveryInterval.unref();
      } catch (err) {
        console.warn('[LAN Discovery] Broadcast setup failed:', err.message);
      }
    });
  } catch (err) {
    console.warn('[LAN Discovery] Initialization failed:', err.message);
  }
}

function getPresentedCertFingerprint(certificate) {
  try {
    if (certificate && typeof certificate.data === 'string') {
      return new crypto.X509Certificate(certificate.data).fingerprint256;
    }
  } catch {
    return null;
  }
  return null;
}

// Pin self-signed certificates strictly to our own local server or user-selected LAN peers
app.on('certificate-error', (event, _webContents, url, _error, certificate, callback) => {
  try {
    const parsed = new URL(url);
    const presentedFp = getPresentedCertFingerprint(certificate);
    if (!presentedFp) {
      callback(false);
      return;
    }

    const isLocalOrigin =
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') &&
      Number(parsed.port || 443) === serverPort;

    if (isLocalOrigin && localCertFingerprint && presentedFp === localCertFingerprint) {
      event.preventDefault();
      callback(true);
      return;
    }

    const hostKey = `${parsed.hostname}:${Number(parsed.port || 443)}`;
    const expectedFp = trustedPeerFingerprints.get(hostKey);
    if (expectedFp && presentedFp === expectedFp) {
      event.preventDefault();
      callback(true);
      return;
    }
  } catch {
    // Reject on parse failure
  }
  callback(false);
});

function createWindow() {
  const iconPath = path.join(__dirname, '../resources/icon.png');
  const localOrigin = `${serverProtocol}://127.0.0.1:${serverPort}`;

  mainWindow = new BrowserWindow({
    width: 1040,
    height: 780,
    minWidth: 720,
    minHeight: 580,
    title: 'SimpleTransfer',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      backgroundThrottling: false,
    },
    backgroundColor: '#111318',
    autoHideMenuBar: true,
  });

  mainWindow.loadURL(localOrigin);

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    try {
      const target = new URL(targetUrl);
      if (target.origin !== localOrigin) {
        event.preventDefault();
      }
    } catch {
      event.preventDefault();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function setupIpcHandlers() {
  ipcMain.handle('start-incoming-file', async (_event, meta) => {
    if (!meta || typeof meta !== 'object') {
      throw new Error('Invalid file metadata');
    }
    const { fileId, name, size } = meta;
    if (typeof fileId !== 'string' || !FILE_ID_RE.test(fileId)) {
      throw new Error('Invalid fileId');
    }
    if (typeof name !== 'string' || !name.trim()) {
      throw new Error('Invalid filename');
    }
    if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) {
      throw new Error('Invalid file size');
    }
    if (activeStreams.has(fileId)) {
      throw new Error('File stream already active');
    }

    ensureDownloadDir();
    const partPath = fileHelpers.getPartFilePath(downloadDir, fileId);
    const writeStream = fs.createWriteStream(partPath, { flags: 'wx', mode: 0o600 });
    const hash = crypto.createHash('sha256');

    await new Promise((resolve, reject) => {
      writeStream.once('open', resolve);
      writeStream.once('error', reject);
    });

    activeStreams.set(fileId, {
      writeStream,
      hash,
      partPath,
      name: fileHelpers.sanitizeFilename(name),
      size,
      expectedChunkIndex: 0,
      receivedBytes: 0,
    });

    return { fileId };
  });

  ipcMain.handle('write-incoming-chunk', async (_event, payload) => {
    const { fileId, chunkIndex, data } = payload || {};
    const item = activeStreams.get(fileId);
    if (!item) {
      throw new Error('Active stream not found');
    }
    if (!Number.isInteger(chunkIndex) || chunkIndex !== item.expectedChunkIndex) {
      throw new Error(`Out-of-order chunk ${chunkIndex} (expected ${item.expectedChunkIndex})`);
    }

    const buffer = Buffer.from(data);
    if (item.receivedBytes + buffer.length > item.size) {
      throw new Error('Received bytes exceed declared file size');
    }

    item.hash.update(buffer);
    item.receivedBytes += buffer.length;
    item.expectedChunkIndex += 1;

    const canContinue = item.writeStream.write(buffer);
    if (!canContinue) {
      await new Promise((resolve, reject) => {
        const onDrain = () => {
          item.writeStream.off('error', onError);
          resolve();
        };
        const onError = (err) => {
          item.writeStream.off('drain', onDrain);
          reject(err);
        };
        item.writeStream.once('drain', onDrain);
        item.writeStream.once('error', onError);
      });
    }

    return { success: true, writtenBytes: item.receivedBytes };
  });

  ipcMain.handle('finish-incoming-file', async (_event, { fileId, expectedSha256 } = {}) => {
    const item = activeStreams.get(fileId);
    if (!item) {
      throw new Error('Active stream not found');
    }
    activeStreams.delete(fileId);

    try {
      await new Promise((resolve, reject) => {
        item.writeStream.end((err) => (err ? reject(err) : resolve()));
      });

      const computedSha256 = item.hash.digest('hex');
      const hasValidHash = typeof expectedSha256 === 'string' && SHA256_HEX_RE.test(expectedSha256);
      const verified =
        hasValidHash &&
        item.receivedBytes === item.size &&
        computedSha256.toLowerCase() === expectedSha256.toLowerCase();

      if (!verified) {
        cleanupPartFile(item.partPath);
        return {
          success: false,
          verified: false,
          savedPath: null,
          sha256: computedSha256,
        };
      }

      const finalPath = fileHelpers.resolveUniqueTargetPath(downloadDir, item.name);
      fs.renameSync(item.partPath, finalPath);
      savedFiles.add(finalPath);

      try {
        if (Notification.isSupported()) {
          new Notification({
            title: 'File Received',
            body: `${path.basename(finalPath)} saved to ${path.basename(downloadDir)}`,
            icon: path.join(__dirname, '../resources/icon.png'),
          }).show();
        }
      } catch {
        // Notifications are optional on headless/restricted desktops
      }

      return {
        success: true,
        verified: true,
        savedPath: finalPath,
        sha256: computedSha256,
      };
    } catch (err) {
      try {
        item.writeStream.destroy();
      } catch {}
      cleanupPartFile(item.partPath);
      throw err;
    }
  });

  ipcMain.handle('cancel-incoming-file', async (_event, { fileId } = {}) => {
    const item = activeStreams.get(fileId);
    if (!item) return { success: true };
    activeStreams.delete(fileId);

    try {
      item.writeStream.destroy();
    } catch {}
    cleanupPartFile(item.partPath);
    return { success: true };
  });

  ipcMain.handle('show-item-in-folder', async (_event, filePath) => {
    if (
      typeof filePath === 'string' &&
      savedFiles.has(filePath) &&
      fs.existsSync(filePath)
    ) {
      shell.showItemInFolder(filePath);
      return true;
    }
    return false;
  });

  ipcMain.handle('open-downloads-folder', async () => {
    ensureDownloadDir();
    await shell.openPath(downloadDir);
    return true;
  });

  ipcMain.handle('get-download-folder', async () => {
    ensureDownloadDir();
    return downloadDir;
  });

  ipcMain.handle('select-download-folder', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Download Folder',
      defaultPath: downloadDir,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (!result.canceled && result.filePaths.length > 0) {
      downloadDir = result.filePaths[0];
      saveSettings();
    }
    return downloadDir;
  });

  ipcMain.handle('get-server-info', async () => ({
    protocol: serverProtocol,
    port: serverPort,
    primaryIp,
    localIps,
    downloadDir,
    certFingerprint: localCertFingerprint,
    networkUrl: `${serverProtocol}://${primaryIp}:${serverPort}`,
  }));

  ipcMain.handle('get-discovered-peers', async () => getActiveDiscoveredPeersList());

  ipcMain.handle('trust-peer-cert', async (_event, peer) => {
    if (!peer || typeof peer !== 'object') {
      throw new Error('Invalid peer descriptor');
    }
    const { host, port, certFingerprint } = peer;
    const numericPort = Number(port);
    if (
      typeof host !== 'string' ||
      net.isIP(host) === 0 ||
      !Number.isInteger(numericPort) ||
      numericPort < 1 ||
      numericPort > 65535 ||
      typeof certFingerprint !== 'string' ||
      !CERT_FP_RE.test(certFingerprint.toUpperCase())
    ) {
      throw new Error('Invalid LAN peer certificate pin');
    }

    const fp = certFingerprint.toUpperCase();
    const key = `${host}:${numericPort}`;
    trustedPeerFingerprints.set(key, fp);
    if (!trustedHostFingerprints.has(host)) {
      trustedHostFingerprints.set(host, new Set());
    }
    trustedHostFingerprints.get(host).add(fp);
    return { ok: true };
  });
}

function setupCertificatePinning() {
  session.defaultSession.setCertificateVerifyProc((request, callback) => {
    const presentedFp = getPresentedCertFingerprint(request.certificate);
    if (presentedFp) {
      if (
        (request.hostname === '127.0.0.1' || request.hostname === 'localhost') &&
        localCertFingerprint &&
        presentedFp === localCertFingerprint
      ) {
        callback(0);
        return;
      }
      const hostSet = trustedHostFingerprints.get(request.hostname);
      if (hostSet && hostSet.has(presentedFp)) {
        callback(0);
        return;
      }
    }
    callback(-3);
  });
}

async function shutdownServices() {
  cleanupAllActiveStreams();

  if (discoveryInterval) {
    clearInterval(discoveryInterval);
    discoveryInterval = null;
  }
  if (udpSocket) {
    try {
      udpSocket.close();
    } catch {}
    udpSocket = null;
  }
  if (serverInstance) {
    const inst = serverInstance;
    serverInstance = null;
    await inst.close().catch(() => {});
  }
}

app.whenReady().then(async () => {
  loadSettings();
  ensureDownloadDir();
  await bootServer();
  setupCertificatePinning();
  setupIpcHandlers();
  setupLocalDiscovery();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('before-quit', () => {
  shutdownServices();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    shutdownServices().finally(() => app.quit());
  }
});
