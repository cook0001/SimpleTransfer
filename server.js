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

import crypto from 'node:crypto';
import dgram from 'node:dgram';
import fs from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocket, WebSocketServer } from 'ws';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_PORT = Number(process.env.PORT) || 3000;
const ROOM_CODE_RE = /^\d{6}$/;
const PEER_ID_RE = /^[a-zA-Z0-9_-]{8,48}$/;
const ALLOWED_SIGNAL_TYPES = new Set(['public-key', 'offer', 'answer', 'candidate']);

const MAX_ROOMS = 500;
const MAX_WS_PAYLOAD = 64 * 1024;
const WS_RATE_WINDOW_MS = 10_000;
const WS_MAX_MESSAGES_PER_WINDOW = 120;
const HTTP_CREATE_WINDOW_MS = 60_000;
const HTTP_MAX_CREATES_PER_IP = 30;
const HEARTBEAT_INTERVAL_MS = 30_000;

export function getFallbackIp() {
  const interfaces = os.networkInterfaces();
  const candidates = [];
  for (const [name, addrs] of Object.entries(interfaces)) {
    for (const addr of addrs || []) {
      if (addr.family === 'IPv4' && !addr.internal) {
        const isVirtual = /docker|veth|br-|virbr|vmnet|vbox|tailscale|tun|tap|utun/i.test(name);
        const isPhysical = /^(en|eth|wl|wi-fi|wlan)/i.test(name);
        const score = isPhysical ? 2 : isVirtual ? 0 : 1;
        candidates.push({ ip: addr.address, name, score });
      }
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0] ? candidates[0].ip : '127.0.0.1';
}

export function getPrimaryIp() {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ip) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ip);
    };

    let socket;
    const timer = setTimeout(() => {
      try {
        socket?.close();
      } catch {}
      finish(getFallbackIp());
    }, 350);

    try {
      socket = dgram.createSocket('udp4');
      socket.on('error', () => {
        try {
          socket.close();
        } catch {}
        finish(getFallbackIp());
      });
      socket.connect(80, '8.8.8.8', () => {
        try {
          const addr = socket.address().address;
          socket.close();
          if (addr && addr !== '127.0.0.1' && addr !== '0.0.0.0') {
            return finish(addr);
          }
        } catch {}
        finish(getFallbackIp());
      });
    } catch {
      finish(getFallbackIp());
    }
  });
}

export function getLocalIpAddresses() {
  const interfaces = os.networkInterfaces();
  const addresses = [];
  for (const addrs of Object.values(interfaces)) {
    for (const netInfo of addrs || []) {
      if (netInfo.family === 'IPv4' && !netInfo.internal) {
        addresses.push(netInfo.address);
      }
    }
  }
  return addresses;
}

export function generateRoomCode(rooms) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const code = crypto.randomInt(100000, 1000000).toString();
    if (!rooms || !rooms.has(code)) {
      return code;
    }
  }
  throw new Error('Unable to allocate an unused room code');
}

function createRateLimiter(windowMs, maxCount) {
  const buckets = new Map();
  return function check(key) {
    const now = Date.now();
    const bucket = buckets.get(key);
    if (!bucket || now - bucket.start >= windowMs) {
      if (buckets.size > 2000) {
        for (const [k, b] of buckets) {
          if (now - b.start >= windowMs) buckets.delete(k);
        }
      }
      buckets.set(key, { start: now, count: 1 });
      return true;
    }
    bucket.count += 1;
    return bucket.count <= maxCount;
  };
}

function sanitizePeerInfo(rawInfo) {
  if (!rawInfo || typeof rawInfo !== 'object') return {};
  const device = typeof rawInfo.device === 'string'
    ? rawInfo.device.replace(/[\r\n\t]/g, ' ').trim().slice(0, 80)
    : '';
  return device ? { device } : {};
}

function isValidSignalPayload(payload) {
  if (!payload || typeof payload !== 'object') return false;
  if (!ALLOWED_SIGNAL_TYPES.has(payload.type)) return false;

  switch (payload.type) {
    case 'public-key':
      return typeof payload.key === 'string' && payload.key.length > 0 && payload.key.length <= 256;
    case 'offer':
    case 'answer':
      return (
        payload[payload.type] &&
        typeof payload[payload.type] === 'object' &&
        typeof payload[payload.type].sdp === 'string' &&
        payload[payload.type].sdp.length <= 32 * 1024
      );
    case 'candidate':
      return payload.candidate && typeof payload.candidate === 'object';
    default:
      return false;
  }
}

export function createAppServer(options = {}) {
  const {
    tls = null,
    localMode = false,
    heartbeatIntervalMs = HEARTBEAT_INTERVAL_MS,
    maxRooms = MAX_ROOMS,
  } = options;

  const protocol = tls ? 'https' : 'http';
  const app = express();
  app.disable('x-powered-by');

  const rooms = new Map();
  const checkCreateRate = createRateLimiter(HTTP_CREATE_WINDOW_MS, HTTP_MAX_CREATES_PER_IP);

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Content-Security-Policy',
      [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self'",
        "img-src 'self' data: blob:",
        "connect-src 'self' ws: wss: http: https:",
        "object-src 'none'",
        "frame-ancestors 'none'",
        "base-uri 'self'",
      ].join('; ')
    );
    next();
  });

  // Serve bundled zero-dependency QR encoder locally for offline and packaged usage
  const qrModulePath = path.join(__dirname, 'node_modules', 'qrcode-generator', 'dist', 'qrcode.mjs');
  app.get('/vendor/qrcode.mjs', (_req, res) => {
    res.type('application/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.sendFile(qrModulePath);
  });

  app.use(express.static(path.join(__dirname, 'public')));

  app.get('/api/health', (_req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.json({ ok: true, protocol, rooms: rooms.size });
  });

  app.get('/api/create-room', (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    if (!checkCreateRate(clientIp)) {
      return res.status(429).json({ success: false, error: 'Too many room requests' });
    }
    if (rooms.size >= maxRooms) {
      return res.status(503).json({ success: false, error: 'Server room capacity reached' });
    }
    try {
      const roomCode = generateRoomCode(rooms);
      return res.json({ success: true, roomCode });
    } catch {
      return res.status(503).json({ success: false, error: 'Unable to allocate room' });
    }
  });

  app.get('/api/room/:code/status', (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    const { code } = req.params;
    if (!ROOM_CODE_RE.test(code)) {
      return res.status(400).json({ error: 'Invalid room code' });
    }
    const room = rooms.get(code);
    const peerCount = room ? room.peers.size : 0;
    return res.json({
      exists: Boolean(room),
      peerCount,
      isFull: peerCount >= 2,
    });
  });

  app.get('/api/network-info', async (_req, res) => {
    if (!localMode) {
      return res.status(404).json({ success: false, error: 'Not available' });
    }
    const primaryIp = await getPrimaryIp();
    const allIps = getLocalIpAddresses();
    const address = server.address();
    const currentPort = address && typeof address === 'object' ? address.port : DEFAULT_PORT;
    return res.json({
      success: true,
      protocol,
      port: currentPort,
      primaryIp,
      allIps,
      networkUrl: `${protocol}://${primaryIp}:${currentPort}`,
    });
  });

  const server = tls
    ? createHttpsServer({ key: tls.key, cert: tls.cert }, app)
    : createHttpServer(app);

  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: MAX_WS_PAYLOAD,
  });

  wss.on('connection', (ws) => {
    let currentRoom = null;
    let peerId = null;
    let msgWindowStart = Date.now();
    let msgWindowCount = 0;

    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });

    function cleanup() {
      if (!currentRoom || !rooms.has(currentRoom)) return;
      const room = rooms.get(currentRoom);
      const leavingPeerId = peerId;
      const wasInitiator = room.initiatorId === leavingPeerId;

      if (room.peers.get(leavingPeerId) === ws) {
        room.peers.delete(leavingPeerId);
      }

      if (room.peers.size === 0) {
        rooms.delete(currentRoom);
      } else {
        let promotedId = null;
        if (wasInitiator) {
          promotedId = room.peers.keys().next().value;
          room.initiatorId = promotedId;
        }

        room.peers.forEach((client, otherId) => {
          if (client.readyState === WebSocket.OPEN) {
            client.send(
              JSON.stringify({
                type: 'peer-left',
                peerId: leavingPeerId,
                promotedInitiator: promotedId === otherId,
              })
            );
          }
        });
      }

      currentRoom = null;
      peerId = null;
    }

    ws.on('message', (raw) => {
      const now = Date.now();
      if (now - msgWindowStart >= WS_RATE_WINDOW_MS) {
        msgWindowStart = now;
        msgWindowCount = 1;
      } else {
        msgWindowCount += 1;
        if (msgWindowCount > WS_MAX_MESSAGES_PER_WINDOW) {
          ws.close(1008, 'Rate limit exceeded');
          return;
        }
      }

      let data;
      try {
        data = JSON.parse(raw.toString());
      } catch {
        ws.send(JSON.stringify({ type: 'error', message: 'Invalid JSON payload' }));
        return;
      }

      if (!data || typeof data !== 'object' || typeof data.type !== 'string') {
        ws.send(JSON.stringify({ type: 'error', message: 'Invalid message format' }));
        return;
      }

      switch (data.type) {
        case 'join-room': {
          const { roomCode, peerId: id, info } = data;
          if (typeof roomCode !== 'string' || !ROOM_CODE_RE.test(roomCode)) {
            ws.send(JSON.stringify({ type: 'error', message: 'Invalid room code' }));
            return;
          }
          if (typeof id !== 'string' || !PEER_ID_RE.test(id)) {
            ws.send(JSON.stringify({ type: 'error', message: 'Invalid peer ID' }));
            return;
          }

          if (currentRoom) {
            cleanup();
          }

          let room = rooms.get(roomCode);
          if (!room) {
            if (rooms.size >= maxRooms) {
              ws.send(JSON.stringify({ type: 'error', message: 'Server room capacity reached' }));
              return;
            }
            room = { peers: new Map(), initiatorId: id };
            rooms.set(roomCode, room);
          }

          if (room.peers.has(id)) {
            ws.send(JSON.stringify({ type: 'error', message: 'Peer ID already in use' }));
            return;
          }

          if (room.peers.size >= 2) {
            ws.send(JSON.stringify({ type: 'room-full', roomCode }));
            return;
          }

          const cleanInfo = sanitizePeerInfo(info);
          currentRoom = roomCode;
          peerId = id;
          ws.peerId = id;
          ws.peerInfo = cleanInfo;

          const otherPeers = [];
          room.peers.forEach((client, otherId) => {
            if (client.readyState === WebSocket.OPEN) {
              otherPeers.push({ id: otherId, info: client.peerInfo });
            }
          });

          room.peers.set(id, ws);
          if (room.peers.size === 1) {
            room.initiatorId = id;
          }

          ws.send(
            JSON.stringify({
              type: 'joined-room',
              roomCode,
              peerId: id,
              isInitiator: room.initiatorId === id,
              otherPeers,
            })
          );

          room.peers.forEach((client, otherId) => {
            if (otherId !== id && client.readyState === WebSocket.OPEN) {
              client.send(
                JSON.stringify({
                  type: 'peer-joined',
                  peerId: id,
                  info: cleanInfo,
                })
              );
            }
          });
          break;
        }

        case 'signal': {
          if (!currentRoom || !rooms.has(currentRoom)) return;
          if (!isValidSignalPayload(data.data)) {
            ws.send(JSON.stringify({ type: 'error', message: 'Invalid signaling payload' }));
            return;
          }
          const room = rooms.get(currentRoom);
          room.peers.forEach((client, otherId) => {
            if (otherId !== peerId && client.readyState === WebSocket.OPEN) {
              client.send(
                JSON.stringify({
                  type: 'signal',
                  senderId: peerId,
                  data: data.data,
                })
              );
            }
          });
          break;
        }

        case 'leave-room': {
          cleanup();
          break;
        }

        default: {
          ws.send(JSON.stringify({ type: 'error', message: 'Unknown message type' }));
        }
      }
    });

    ws.on('close', cleanup);
    ws.on('error', cleanup);
  });

  const heartbeat = setInterval(() => {
    wss.clients.forEach((ws) => {
      if (ws.isAlive === false) {
        ws.terminate();
        return;
      }
      ws.isAlive = false;
      ws.ping();
    });
  }, heartbeatIntervalMs);
  heartbeat.unref();

  wss.on('close', () => clearInterval(heartbeat));

  async function listen(preferredPort = DEFAULT_PORT, host = '0.0.0.0') {
    const attemptListen = (portToTry) =>
      new Promise((resolve, reject) => {
        const onListening = () => {
          server.off('error', onError);
          resolve();
        };
        const onError = (err) => {
          server.off('listening', onListening);
          reject(err);
        };
        server.once('listening', onListening);
        server.once('error', onError);
        server.listen(portToTry, host);
      });

    try {
      await attemptListen(preferredPort);
    } catch (err) {
      if (err.code === 'EADDRINUSE' && preferredPort !== 0) {
        await attemptListen(0);
      } else {
        throw err;
      }
    }

    const address = server.address();
    const actualPort = typeof address === 'object' && address ? address.port : preferredPort;
    const primaryIp = localMode ? await getPrimaryIp() : '127.0.0.1';
    const ips = localMode ? getLocalIpAddresses() : [];

    return {
      server,
      wss,
      protocol,
      port: actualPort,
      primaryIp,
      ips,
      close,
    };
  }

  function close() {
    clearInterval(heartbeat);
    wss.clients.forEach((client) => client.terminate());
    return new Promise((resolve) => {
      wss.close(() => {
        if (!server.listening) return resolve();
        server.close(() => resolve());
      });
    });
  }

  return { app, server, wss, rooms, protocol, listen, close };
}

export async function startServer(preferredPort = DEFAULT_PORT, options = {}) {
  const instance = createAppServer(options);
  const info = await instance.listen(preferredPort, options.host || '0.0.0.0');
  return info;
}

const isDirectEntry =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectEntry) {
  let tls = null;
  if (process.env.TLS_CERT_PATH && process.env.TLS_KEY_PATH) {
    tls = {
      cert: fs.readFileSync(process.env.TLS_CERT_PATH, 'utf8'),
      key: fs.readFileSync(process.env.TLS_KEY_PATH, 'utf8'),
    };
  }

  const localMode = process.env.LOCAL_MODE === '1';
  startServer(DEFAULT_PORT, { tls, localMode })
    .then(({ protocol, port, primaryIp, close }) => {
      console.log(`SimpleTransfer signaling server listening on ${protocol}://localhost:${port}`);
      if (localMode) {
        console.log(`LAN address: ${protocol}://${primaryIp}:${port}`);
      }
      const shutdown = () => {
        close().then(() => process.exit(0));
      };
      process.once('SIGINT', shutdown);
      process.once('SIGTERM', shutdown);
    })
    .catch((err) => {
      console.error('Failed to start server:', err);
      process.exit(1);
    });
}
