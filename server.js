import express from 'express';
import { createServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import path from 'path';
import { fileURLToPath } from 'url';
import os from 'os';
import dgram from 'dgram';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const server = createServer(app);
const wss = new WebSocketServer({ server });

const PORT = process.env.PORT || 3000;

// Serve static frontend assets
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json());

// Ephemeral room state: roomCode -> Set of ws clients
const rooms = new Map();

// Helper to generate a 6-digit room code
function generateRoomCode() {
  let code;
  let attempts = 0;
  do {
    code = Math.floor(100000 + Math.random() * 900000).toString();
    attempts++;
  } while (rooms.has(code) && attempts < 100);
  return code;
}

// REST endpoints
app.get('/api/create-room', (req, res) => {
  const code = generateRoomCode();
  res.json({ success: true, roomCode: code });
});

app.get('/api/room/:code/status', (req, res) => {
  const { code } = req.params;
  const room = rooms.get(code);
  const peerCount = room ? room.size : 0;
  res.json({
    exists: !!room,
    peerCount,
    isFull: peerCount >= 2
  });
});

app.get('/api/network-info', async (req, res) => {
  const primaryIp = await getPrimaryIp();
  const allIps = getLocalIpAddresses();
  const address = server.address();
  const currentPort = (address && typeof address === 'object') ? address.port : PORT;
  res.json({
    success: true,
    port: currentPort,
    primaryIp,
    allIps,
    hostname: os.hostname(),
    networkUrl: `http://${primaryIp}:${currentPort}`,
  });
});

// WebSocket signaling
wss.on('connection', (ws, req) => {
  let currentRoom = null;
  let peerId = null;
  let peerInfo = null;

  ws.isAlive = true;
  ws.on('pong', () => {
    ws.isAlive = true;
  });

  ws.on('message', (raw) => {
    let data;
    try {
      data = JSON.parse(raw.toString());
    } catch (err) {
      console.error('Failed to parse WebSocket message:', err);
      return;
    }

    switch (data.type) {
      case 'join-room': {
        const { roomCode, peerId: id, info } = data;
        if (!roomCode || !id) {
          ws.send(JSON.stringify({ type: 'error', message: 'Missing roomCode or peerId' }));
          return;
        }

        if (!rooms.has(roomCode)) {
          rooms.set(roomCode, new Map());
        }

        const room = rooms.get(roomCode);

        if (room.size >= 2 && !room.has(id)) {
          ws.send(JSON.stringify({ type: 'room-full', roomCode }));
          return;
        }

        currentRoom = roomCode;
        peerId = id;
        peerInfo = info || {};
        ws.peerId = id;
        ws.peerInfo = peerInfo;

        room.set(id, ws);

        const otherPeers = [];
        room.forEach((client, otherId) => {
          if (otherId !== id && client.readyState === WebSocket.OPEN) {
            otherPeers.push({ id: otherId, info: client.peerInfo });
          }
        });

        // Acknowledge join to current client
        ws.send(JSON.stringify({
          type: 'joined-room',
          roomCode,
          peerId: id,
          isInitiator: room.size === 1,
          otherPeers
        }));

        // Notify other peer in the room
        room.forEach((client, otherId) => {
          if (otherId !== id && client.readyState === WebSocket.OPEN) {
            client.send(JSON.stringify({
              type: 'peer-joined',
              peerId: id,
              info: peerInfo
            }));
          }
        });
        break;
      }

      case 'signal': {
        // Relay WebRTC signaling (offer, answer, candidate, ecdh-public-key)
        if (!currentRoom || !rooms.has(currentRoom)) return;
        const room = rooms.get(currentRoom);

        room.forEach((client, otherId) => {
          if (otherId !== peerId && client.readyState === WebSocket.OPEN) {
            client.send(JSON.stringify({
              type: 'signal',
              senderId: peerId,
              data: data.data
            }));
          }
        });
        break;
      }

      case 'leave-room': {
        cleanup();
        break;
      }
    }
  });

  function cleanup() {
    if (currentRoom && rooms.has(currentRoom)) {
      const room = rooms.get(currentRoom);
      room.delete(peerId);

      // Notify remaining peer
      room.forEach((client) => {
        if (client.readyState === WebSocket.OPEN) {
          client.send(JSON.stringify({
            type: 'peer-left',
            peerId
          }));
        }
      });

      if (room.size === 0) {
        rooms.delete(currentRoom);
      }
      currentRoom = null;
      peerId = null;
    }
  }

  ws.on('close', cleanup);
  ws.on('error', cleanup);
});

// Heartbeat interval to prune stale connections
const interval = setInterval(() => {
  wss.clients.forEach((ws) => {
    if (ws.isAlive === false) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  });
}, 30000);

wss.on('close', () => clearInterval(interval));

// Fallback helper to rank network interfaces dynamically
export function getFallbackIp() {
  const interfaces = os.networkInterfaces();
  const candidates = [];
  for (const [name, addrs] of Object.entries(interfaces)) {
    for (const addr of addrs || []) {
      if (addr.family === 'IPv4' && !addr.internal) {
        // deprioritize virtual/docker/bridge/vpn interfaces
        const isVirtual = /docker|veth|br-|virbr|vmnet|vbox|tailscale|tun|tap/i.test(name);
        // prioritize wireless / ethernet physical adapters
        const isPhysical = /^(en|eth|wl|wi-fi|wlan)/i.test(name);
        const score = isPhysical ? 2 : (isVirtual ? 0 : 1);
        candidates.push({ ip: addr.address, name, score });
      }
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0] ? candidates[0].ip : '127.0.0.1';
}

// Queries kernel routing table to dynamically get the device's outbound LAN IP
export function getPrimaryIp() {
  return new Promise((resolve) => {
    try {
      const socket = dgram.createSocket('udp4');
      socket.connect(80, '8.8.8.8', () => {
        try {
          const addr = socket.address().address;
          socket.close();
          if (addr && addr !== '127.0.0.1' && addr !== '0.0.0.0') {
            return resolve(addr);
          }
        } catch {}
        resolve(getFallbackIp());
      });
      socket.on('error', () => {
        try { socket.close(); } catch {}
        resolve(getFallbackIp());
      });
      setTimeout(() => {
        try { socket.close(); } catch {}
        resolve(getFallbackIp());
      }, 350);
    } catch {
      resolve(getFallbackIp());
    }
  });
}

// Helper to get all local network IP addresses
export function getLocalIpAddresses() {
  const interfaces = os.networkInterfaces();
  const addresses = [];
  for (const name of Object.keys(interfaces)) {
    for (const net of interfaces[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        addresses.push(net.address);
      }
    }
  }
  return addresses;
}

export function startServer(preferredPort = PORT) {
  return new Promise((resolve, reject) => {
    function tryListen(portToTry) {
      const listener = server.listen(portToTry, '0.0.0.0', async () => {
        const address = server.address();
        const actualPort = typeof address === 'string' ? portToTry : address.port;
        const primaryIp = await getPrimaryIp();
        const ips = getLocalIpAddresses();
        console.log(`\n======================================================`);
        console.log(`🚀 SimpleTransfer (AeroDrop P2P) Server running!`);
        console.log(`🔒 End-to-End Encrypted File Transfer`);
        console.log(`------------------------------------------------------`);
        console.log(`Local Access:   http://localhost:${actualPort}`);
        console.log(`Network Access: http://${primaryIp}:${actualPort}`);
        console.log(`======================================================\n`);
        resolve({ server, port: actualPort, primaryIp, getLocalIpAddresses, ips });
      });

      listener.once('error', (err) => {
        if (err.code === 'EADDRINUSE' && portToTry !== 0) {
          console.warn(`Port ${portToTry} is in use, trying an ephemeral open port...`);
          tryListen(0);
        } else {
          reject(err);
        }
      });
    }

    tryListen(preferredPort);
  });
}

// Auto-start if invoked directly via CLI (e.g. "node server.js")
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  startServer(PORT).catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}

