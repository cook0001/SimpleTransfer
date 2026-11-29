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
