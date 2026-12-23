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
import { CryptoManager, StreamingSha256, randomHex } from '../public/js/crypto.js';

test('StreamingSha256 matches Node native SHA-256 across boundary sizes and chunk splits', () => {
  const sizes = [0, 1, 55, 56, 63, 64, 65, 128, 1024, 200_000];
  for (const size of sizes) {
    const payload = crypto.randomBytes(size);
    const expected = crypto.createHash('sha256').update(payload).digest('hex');

    const hasher = new StreamingSha256();
    // Feed in uneven chunks to exercise partial-block buffering
    let offset = 0;
    const step = size > 100 ? 137 : 13;
    while (offset < payload.length) {
      const end = Math.min(offset + step, payload.length);
      hasher.update(payload.subarray(offset, end));
      offset = end;
    }
    assert.equal(hasher.digestHex(), expected, `mismatch for size ${size}`);
  }
});

test('CryptoManager derives identical AES key and SAS for both peers with same room PIN', async () => {
  const alice = new CryptoManager();
  const bob = new CryptoManager();
  await alice.init();
  await bob.init();

  const alicePub = await alice.getPublicKeyBase64();
  const bobPub = await bob.getPublicKeyBase64();

  const sasAlice = await alice.establishSharedKey(bobPub, '482910');
  const sasBob = await bob.establishSharedKey(alicePub, '482910');

  assert.match(sasAlice, /^\d{4} - \d{4} - \d{4} - \d{4}$/);
  assert.equal(sasAlice, sasBob);

  const plaintext = new TextEncoder().encode('confidential payload over webrtc');
  const aad = new TextEncoder().encode('0123456789abcdef0000');

  const encrypted = await alice.encryptChunk(plaintext, aad);
  const decrypted = await bob.decryptChunk(encrypted, aad);
  assert.deepEqual(new Uint8Array(decrypted), plaintext);
});

test('CryptoManager rejects tampered AAD, tampered ciphertext, and detects MITM via SAS', async () => {
  const alice = new CryptoManager();
  const bob = new CryptoManager();
  const mallory = new CryptoManager();
  await Promise.all([alice.init(), bob.init(), mallory.init()]);

  const alicePub = await alice.getPublicKeyBase64();
  const bobPub = await bob.getPublicKeyBase64();
  const malloryPub = await mallory.getPublicKeyBase64();

  const sasAliceMallory = await alice.establishSharedKey(malloryPub, '123456');
  const sasBobMallory = await bob.establishSharedKey(malloryPub, '123456');
  assert.notEqual(sasAliceMallory, sasBobMallory);

  // Legitimate pair with tampered AAD / ciphertext
  await alice.init();
  await bob.init();
  await alice.establishSharedKey(await bob.getPublicKeyBase64(), '999000');
  await bob.establishSharedKey(await alice.getPublicKeyBase64(), '999000');

  const aad = new Uint8Array(20);
  aad[19] = 1;
  const wrongAad = new Uint8Array(20);
  wrongAad[19] = 2;

  const encrypted = await alice.encryptChunk(new Uint8Array([1, 2, 3, 4]), aad);
  await assert.rejects(() => bob.decryptChunk(encrypted, wrongAad));

  const corrupted = new Uint8Array(encrypted.slice(0));
  corrupted[corrupted.length - 1] ^= 0xff;
  await assert.rejects(() => bob.decryptChunk(corrupted, aad));
});

test('randomHex returns exact lowercase hex length', () => {
  const id = randomHex(8);
  assert.match(id, /^[a-f0-9]{16}$/);
});
