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
import crypto from 'node:crypto';
import test from 'node:test';
import { CryptoManager } from '../public/js/crypto.js';
import { TransferEngine } from '../public/js/transfer.js';

function createChannelPair() {
  const a = {
    readyState: 'open',
    bufferedAmount: 0,
    bufferedAmountLowThreshold: 0,
    onmessage: null,
    onopen: null,
    onclose: null,
    addEventListener() {},
    removeEventListener() {},
    close() {
      this.readyState = 'closed';
    },
    send(payload) {
      queueMicrotask(() => {
        if (b.readyState === 'open' && b.onmessage) {
          b.onmessage({ data: payload });
        }
      });
    },
  };

  const b = {
    readyState: 'open',
    bufferedAmount: 0,
    bufferedAmountLowThreshold: 0,
    onmessage: null,
    onopen: null,
    onclose: null,
    addEventListener() {},
    removeEventListener() {},
    close() {
      this.readyState = 'closed';
    },
    send(payload) {
      queueMicrotask(() => {
        if (a.readyState === 'open' && a.onmessage) {
          a.onmessage({ data: payload });
        }
      });
    },
  };

  return [a, b];
}

async function createConnectedPair(optionsB = {}) {
  const cryptoA = new CryptoManager();
  const cryptoB = new CryptoManager();
  await cryptoA.init();
  await cryptoB.init();

  const pubA = await cryptoA.getPublicKeyBase64();
  const pubB = await cryptoB.getPublicKeyBase64();
  await cryptoA.establishSharedKey(pubB, '777888');
  await cryptoB.establishSharedKey(pubA, '777888');

  const engineA = new TransferEngine(cryptoA);
  const engineB = new TransferEngine(cryptoB, optionsB);

  const [ctrlA, ctrlB] = createChannelPair();
  const [dataA, dataB] = createChannelPair();

  engineA.controlChannel = ctrlA;
  engineA.dataChannel = dataA;
  engineA.setupControlChannel(ctrlA);
  engineA.setupDataChannel(dataA);
  engineA.isConnected = true;

  engineB.controlChannel = ctrlB;
  engineB.dataChannel = dataB;
  engineB.setupControlChannel(ctrlB);
  engineB.setupDataChannel(dataB);
  engineB.isConnected = true;

  return { engineA, engineB, dataA, ctrlA };
}

function makeMockFile(name, bytes, type = 'application/octet-stream') {
  return {
    name,
    size: bytes.byteLength,
    type,
    slice(start, end) {
      const sub = bytes.subarray(start, end);
      return {
        async arrayBuffer() {
          return sub.buffer.slice(sub.byteOffset, sub.byteOffset + sub.byteLength);
        },
      };
    },
  };
}

test('TransferEngine completes multi-chunk encrypted transfer with offer/accept and SHA-256 verification', async () => {
  const { engineA, engineB } = await createConnectedPair({ autoAccept: false });
  const payload = crypto.randomBytes(210_000); // > 3 x 64KB chunks
  const file = makeMockFile('archive.bin', payload);

  const completed = new Promise((resolve, reject) => {
    engineB.onIncomingOffer = (offer) => {
      assert.equal(offer.name, 'archive.bin');
      assert.equal(offer.size, payload.byteLength);
      engineB.acceptIncomingFile(offer.fileId);
    };
    engineB.onTransferComplete = (result) => resolve(result);
    engineB.onTransferError = (err) => reject(new Error(err.error));
    engineA.onTransferError = (err) => reject(new Error(err.error));
  });

  await engineA.sendFile(file);
  const result = await completed;

  assert.equal(result.verified, true);
  assert.equal(result.name, 'archive.bin');
  assert.equal(result.size, payload.byteLength);
  const receivedBytes = Buffer.from(await result.blob.arrayBuffer());
  assert.deepEqual(receivedBytes, payload);
});

test('TransferEngine handles zero-byte files cleanly', async () => {
  const { engineA, engineB } = await createConnectedPair({ autoAccept: true });
  const file = makeMockFile('empty.txt', new Uint8Array(0), 'text/plain');

  const completed = new Promise((resolve, reject) => {
    engineB.onTransferComplete = (result) => resolve(result);
    engineB.onTransferError = (err) => reject(new Error(err.error));
  });

  await engineA.sendFile(file);
  const result = await completed;

  assert.equal(result.verified, true);
  assert.equal(result.size, 0);
  assert.equal(result.blob.size, 0);
});

test('TransferEngine honors explicit file decline and sends zero data chunks', async () => {
  const { engineA, engineB, dataA } = await createConnectedPair({ autoAccept: false });
  let sentBinaryChunks = 0;
  const origSend = dataA.send.bind(dataA);
  dataA.send = (buf) => {
    sentBinaryChunks += 1;
    origSend(buf);
  };

  const declined = new Promise((resolve) => {
    engineB.onIncomingOffer = (offer) => {
      engineB.rejectIncomingFile(offer.fileId);
    };
    engineA.onTransferCancel = (info) => resolve(info);
  });

  await engineA.sendFile(makeMockFile('unwanted.iso', crypto.randomBytes(4096)));
  const info = await declined;

  assert.equal(info.reason, 'declined');
  assert.equal(sentBinaryChunks, 0);
});

test('TransferEngine rejects corrupted SHA-256 on file-complete', async () => {
  const { engineA, engineB, ctrlA } = await createConnectedPair({ autoAccept: true });

  // Tamper with outgoing file-complete hash to simulate corruption
  const origCtrlSend = ctrlA.send.bind(ctrlA);
  ctrlA.send = (raw) => {
    const parsed = JSON.parse(raw);
    if (parsed.type === 'file-complete') {
      parsed.sha256 = '0'.repeat(64);
      origCtrlSend(JSON.stringify(parsed));
      return;
    }
    origCtrlSend(raw);
  };

  const errorPromise = new Promise((resolve) => {
    engineB.onTransferError = (err) => resolve(err);
  });

  await engineA.sendFile(makeMockFile('doc.txt', new TextEncoder().encode('hello world')));
  const err = await errorPromise;
  assert.match(err.error, /SHA-256/i);
});
