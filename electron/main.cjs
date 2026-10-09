const { app, BrowserWindow, ipcMain, shell, dialog, Notification } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const os = require('os');
const dgram = require('dgram');

let mainWindow = null;
let serverInstance = null;
let serverPort = 3000;
let primaryIp = '127.0.0.1';
let localIps = [];
let downloadDir = path.join(app.getPath('downloads'), 'SimpleTransfer');

// Map of active file write streams: fileId -> { writeStream, hash, targetPath, size, receivedBytes }
const activeStreams = new Map();

// Ensure downloads directory exists
function ensureDownloadDir() {
  if (!fs.existsSync(downloadDir)) {
    fs.mkdirSync(downloadDir, { recursive: true });
  }
}

// Generates a collision-safe filename in downloadDir
function getSafeFilePath(originalName) {
  ensureDownloadDir();
  // Strip dangerous path separators
  const baseName = path.basename(originalName).replace(/[<>:"/\\|?*]/g, '_');
  let targetPath = path.join(downloadDir, baseName);

  if (!fs.existsSync(targetPath)) {
    return targetPath;
  }

  const ext = path.extname(baseName);
  const nameWithoutExt = path.basename(baseName, ext);
  let counter = 1;
  while (fs.existsSync(targetPath)) {
    targetPath = path.join(downloadDir, `${nameWithoutExt} (${counter})${ext}`);
    counter++;
  }
  return targetPath;
}

// Start embedded server
async function bootServer() {
  try {
    const { startServer } = await import('../server.js');
    const result = await startServer(3000);
    serverPort = result.port;
    primaryIp = result.primaryIp || '127.0.0.1';
    localIps = result.ips;
    console.log(`[Electron Main] Embedded server ready on port ${serverPort} (Primary LAN IP: ${primaryIp})`);
  } catch (err) {
    console.error('[Electron Main] Failed to boot embedded server:', err);
  }
}

// Start UDP auto-discovery beacon (AirDrop / LocalSend style)
let udpSocket = null;
const UDP_PORT = 41235;

function setupLocalDiscovery() {
  try {
    udpSocket = dgram.createSocket({ type: 'udp4', reuseAddr: true });

    udpSocket.on('error', (err) => {
      console.warn('[UDP Discovery] Socket error:', err.message);
    });

    udpSocket.on('message', (msg, rinfo) => {
      try {
        const payload = JSON.parse(msg.toString());
        if (payload.app === 'SimpleTransfer' && payload.port !== serverPort) {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('discovered-peer', {
              ...payload,
              address: rinfo.address,
            });
          }
        }
      } catch {
        // ignore non-json packets
      }
    });

    udpSocket.bind(UDP_PORT, () => {
      try {
        udpSocket.setBroadcast(true);
        // Broadcast presence every 8 seconds
        setInterval(() => {
          if (udpSocket && mainWindow && !mainWindow.isDestroyed()) {
            const message = JSON.stringify({
              app: 'SimpleTransfer',
              port: serverPort,
              hostname: os.hostname(),
              platform: process.platform,
            });
            udpSocket.send(message, 0, message.length, UDP_PORT, '255.255.255.255');
          }
        }, 8000);
      } catch (err) {
        console.warn('[UDP Discovery] Broadcast setup failed:', err.message);
      }
    });
  } catch (err) {
    console.warn('[UDP Discovery] Could not initialize:', err.message);
  }
}

function createWindow() {
  const iconPath = path.join(__dirname, '../resources/icon.png');

  mainWindow = new BrowserWindow({
    width: 1120,
    height: 820,
    minWidth: 720,
    minHeight: 600,
    title: 'SimpleTransfer',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false, // Prevent OS from throttling transfers in background!
    },
    backgroundColor: '#0f172a',
    autoHideMenuBar: true,
  });

  mainWindow.loadURL(`http://localhost:${serverPort}`);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// IPC Handlers
function setupIpcHandlers() {
  // 1. Direct-to-Disk Stream Handling: Start
  ipcMain.handle('start-incoming-file', async (_event, meta) => {
    const { fileId, name, size } = meta;
    const targetPath = getSafeFilePath(name);
    const writeStream = fs.createWriteStream(targetPath, { flags: 'w' });
    const hash = crypto.createHash('sha256');

    activeStreams.set(fileId, {
      writeStream,
      hash,
      targetPath,
      size,
      name,
      receivedBytes: 0,
    });

    console.log(`[Stream] Started writing incoming file: ${name} -> ${targetPath}`);
    return { fileId, targetPath };
  });

  // 2. Direct-to-Disk Stream Handling: Write Chunk
  ipcMain.handle('write-incoming-chunk', async (_event, { fileId, chunkIndex, data }) => {
    const item = activeStreams.get(fileId);
    if (!item) {
      throw new Error(`Active stream not found for file ${fileId}`);
    }

    const buffer = Buffer.from(data);
    item.hash.update(buffer);
    item.receivedBytes += buffer.length;

    // Handle backpressure
    const canContinue = item.writeStream.write(buffer);
    if (!canContinue) {
      await new Promise((resolve) => item.writeStream.once('drain', resolve));
    }

    return { success: true, writtenBytes: item.receivedBytes };
  });

  // 3. Direct-to-Disk Stream Handling: Finish & Verify Checksum
  ipcMain.handle('finish-incoming-file', async (_event, { fileId, expectedSha256 }) => {
    const item = activeStreams.get(fileId);
    if (!item) {
      throw new Error(`Active stream not found for file ${fileId}`);
    }

    await new Promise((resolve, reject) => {
      item.writeStream.end((err) => (err ? reject(err) : resolve()));
    });

    const computedSha256 = item.hash.digest('hex');
    let verified = true;
    if (expectedSha256) {
      verified = computedSha256.toLowerCase() === expectedSha256.toLowerCase();
    }

    const savedPath = item.targetPath;
    const fileName = item.name;
    activeStreams.delete(fileId);

    console.log(`[Stream] Finished incoming file: ${fileName} (Verified: ${verified})`);

    // Desktop Notification
    try {
      if (Notification.isSupported()) {
        new Notification({
          title: 'File Received Successfully ⚡',
          body: `${fileName} saved to ${path.basename(downloadDir)}`,
          icon: path.join(__dirname, '../resources/icon.png'),
        }).show();
      }
    } catch (e) {
      console.warn('Could not display notification:', e.message);
    }

    return {
      success: true,
      savedPath,
      verified,
      sha256: computedSha256,
    };
  });

  // 4. Cancel & Cleanup incomplete file
  ipcMain.handle('cancel-incoming-file', async (_event, { fileId }) => {
    const item = activeStreams.get(fileId);
    if (!item) return { success: true };

    try {
      item.writeStream.destroy();
      if (fs.existsSync(item.targetPath)) {
        fs.unlinkSync(item.targetPath);
      }
    } catch (err) {
      console.warn(`[Stream] Failed to clean up cancelled file:`, err.message);
    }

    activeStreams.delete(fileId);
    return { success: true };
  });

  // 5. Open file in native OS File Manager
  ipcMain.handle('show-item-in-folder', async (_event, filePath) => {
    if (filePath && fs.existsSync(filePath)) {
      shell.showItemInFolder(filePath);
      return true;
    }
    return false;
  });

  // 6. Open Downloads directory in native file manager
  ipcMain.handle('open-downloads-folder', async () => {
    ensureDownloadDir();
    await shell.openPath(downloadDir);
    return true;
  });

  // 7. Get current download directory
  ipcMain.handle('get-download-folder', async () => {
    ensureDownloadDir();
    return downloadDir;
  });

  // 8. Select custom download folder
  ipcMain.handle('select-download-folder', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Select SimpleTransfer Download Location',
      defaultPath: downloadDir,
      properties: ['openDirectory', 'createDirectory'],
    });

    if (!result.canceled && result.filePaths.length > 0) {
      downloadDir = result.filePaths[0];
      return downloadDir;
    }
    return downloadDir;
  });

  // 9. Server and network details
  ipcMain.handle('get-server-info', async () => {
    return {
      port: serverPort,
      primaryIp,
      localIps,
      downloadDir,
      networkUrl: `http://${primaryIp}:${serverPort}`,
    };
  });

  // 10. External link launcher
  ipcMain.handle('open-external', async (_event, url) => {
    if (url && (url.startsWith('https://') || url.startsWith('http://'))) {
      shell.openExternal(url);
    }
  });

  // 11. Generic notification
  ipcMain.handle('show-notification', async (_event, { title, body }) => {
    if (Notification.isSupported()) {
      new Notification({ title, body }).show();
    }
  });
}

// App lifecycle
app.whenReady().then(async () => {
  ensureDownloadDir();
  await bootServer();
  setupIpcHandlers();
  setupLocalDiscovery();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (udpSocket) {
    try {
      udpSocket.close();
    } catch {}
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
