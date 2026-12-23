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

import assert from 'node:assert/strict';
import test from 'node:test';
import { WebSocket } from 'ws';
import { createAppServer } from '../server.js';

function connectWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const queue = [];
    const waiters = [];

    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (waiters.length > 0) {
        waiters.shift()(msg);
      } else {
        queue.push(msg);
      }
    });

    ws.nextMessage = () =>
      new Promise((res, rej) => {
        if (queue.length > 0) return res(queue.shift());
        const timer = setTimeout(() => rej(new Error('Timed out waiting for WS message')), 3000);
        waiters.push((msg) => {
          clearTimeout(timer);
          res(msg);
        });
      });

    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

test('HTTP endpoints enforce security headers, room creation, and hide network-info in relay mode', async () => {
  const appServer = createAppServer({ localMode: false });
  const { port, close } = await appServer.listen(0, '127.0.0.1');

  try {
    const healthRes = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(healthRes.headers.get('x-frame-options'), 'DENY');
    assert.equal(healthRes.headers.get('x-powered-by'), null);
    const csp = healthRes.headers.get('content-security-policy');
    assert.ok(csp.includes("script-src 'self'"));
    assert.ok(!csp.includes('unsafe-inline'));

    const netInfoRes = await fetch(`http://127.0.0.1:${port}/api/network-info`);
    assert.equal(netInfoRes.status, 404);

    const qrRes = await fetch(`http://127.0.0.1:${port}/vendor/qrcode.mjs`);
    assert.equal(qrRes.status, 200);
    assert.ok((await qrRes.text()).includes('export default qrcode'));

    const roomRes = await fetch(`http://127.0.0.1:${port}/api/create-room`);
    assert.equal(roomRes.status, 200);
    const roomData = await roomRes.json();
    assert.equal(roomData.success, true);
    assert.match(roomData.roomCode, /^\d{6}$/);

    const badStatusRes = await fetch(`http://127.0.0.1:${port}/api/room/invalid/status`);
    assert.equal(badStatusRes.status, 400);
  } finally {
    await close();
  }
});

test('WebSocket signaling enforces validation, blocks slot hijacking, caps rooms at 2, and promotes initiator', async () => {
  const appServer = createAppServer({ localMode: false });
  const { port, close } = await appServer.listen(0, '127.0.0.1');
  const wsUrl = `ws://127.0.0.1:${port}/ws`;

  const ws1 = await connectWs(wsUrl);
  const ws2 = await connectWs(wsUrl);
  const ws3 = await connectWs(wsUrl);

  try {
    // Reject bad room code
    ws1.send(JSON.stringify({ type: 'join-room', roomCode: 'abc', peerId: 'peer_11111111' }));
    const errMsg = await ws1.nextMessage();
    assert.equal(errMsg.type, 'error');

    // Peer 1 joins cleanly as initiator
    ws1.send(JSON.stringify({ type: 'join-room', roomCode: '654321', peerId: 'peer_11111111', info: { device: 'Mac' } }));
    const joined1 = await ws1.nextMessage();
    assert.equal(joined1.type, 'joined-room');
    assert.equal(joined1.isInitiator, true);
    assert.deepEqual(joined1.otherPeers, []);

    // Peer 2 cannot hijack Peer 1's peerId
    ws2.send(JSON.stringify({ type: 'join-room', roomCode: '654321', peerId: 'peer_11111111' }));
    const hijackErr = await ws2.nextMessage();
    assert.equal(hijackErr.type, 'error');

    // Peer 2 joins with unique peerId
    ws2.send(JSON.stringify({ type: 'join-room', roomCode: '654321', peerId: 'peer_22222222', info: { device: 'Linux' } }));
    const [joined2, peerJoined1] = await Promise.all([ws2.nextMessage(), ws1.nextMessage()]);
    assert.equal(joined2.type, 'joined-room');
    assert.equal(joined2.isInitiator, false);
    assert.equal(joined2.otherPeers.length, 1);
    assert.equal(peerJoined1.type, 'peer-joined');
    assert.equal(peerJoined1.peerId, 'peer_22222222');

    // Status API reports 2 peers and isFull = true
    const statusRes = await fetch(`http://127.0.0.1:${port}/api/room/654321/status`);
    const status = await statusRes.json();
    assert.equal(status.peerCount, 2);
    assert.equal(status.isFull, true);

    // Peer 3 gets room-full
    ws3.send(JSON.stringify({ type: 'join-room', roomCode: '654321', peerId: 'peer_33333333' }));
    const fullMsg = await ws3.nextMessage();
    assert.equal(fullMsg.type, 'room-full');

    // Signal relay works for valid public-key and rejects unknown signal types
    ws1.send(JSON.stringify({ type: 'signal', data: { type: 'evil-type', payload: 1 } }));
    const badSig = await ws1.nextMessage();
    assert.equal(badSig.type, 'error');

    ws1.send(JSON.stringify({ type: 'signal', data: { type: 'public-key', key: 'QUFB' } }));
    const relayed = await ws2.nextMessage();
    assert.equal(relayed.type, 'signal');
    assert.equal(relayed.senderId, 'peer_11111111');
    assert.equal(relayed.data.key, 'QUFB');

    // Initiator leaves -> Peer 2 is promoted to initiator
    ws1.send(JSON.stringify({ type: 'leave-room' }));
    const leftMsg = await ws2.nextMessage();
    assert.equal(leftMsg.type, 'peer-left');
    assert.equal(leftMsg.promotedInitiator, true);
  } finally {
    ws1.close();
    ws2.close();
    ws3.close();
    await close();
  }
});
