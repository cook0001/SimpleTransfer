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

const K_SHA256 = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/**
 * Incremental FIPS 180-4 SHA-256 hasher so multi-GB files hash in O(1) memory.
 */
export class StreamingSha256 {
  constructor() {
    this.h = new Uint32Array([
      0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
      0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ]);
    this.w = new Uint32Array(64);
    this.block = new Uint8Array(64);
    this.blockLen = 0;
    this.totalBytes = 0n;
    this.finalized = false;
  }

  update(input) {
    if (this.finalized) throw new Error('Hasher already finalized');
    const data = input instanceof Uint8Array ? input : new Uint8Array(input);
    let offset = 0;
    this.totalBytes += BigInt(data.byteLength);

    if (this.blockLen > 0) {
      const needed = 64 - this.blockLen;
      if (data.byteLength < needed) {
        this.block.set(data, this.blockLen);
        this.blockLen += data.byteLength;
        return this;
      }
      this.block.set(data.subarray(0, needed), this.blockLen);
      this.compress(this.block, 0);
      this.blockLen = 0;
      offset = needed;
    }

    while (offset + 64 <= data.byteLength) {
      this.compress(data, offset);
      offset += 64;
    }

    if (offset < data.byteLength) {
      const remaining = data.subarray(offset);
      this.block.set(remaining, 0);
      this.blockLen = remaining.byteLength;
    }
    return this;
  }

  compress(buf, offset) {
    const w = this.w;
    for (let i = 0; i < 16; i++) {
      const j = offset + i * 4;
      w[i] = ((buf[j] << 24) | (buf[j + 1] << 16) | (buf[j + 2] << 8) | buf[j + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let [a, b, c, d, e, f, g, h] = this.h;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K_SHA256[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    this.h[0] = (this.h[0] + a) >>> 0;
    this.h[1] = (this.h[1] + b) >>> 0;
    this.h[2] = (this.h[2] + c) >>> 0;
    this.h[3] = (this.h[3] + d) >>> 0;
    this.h[4] = (this.h[4] + e) >>> 0;
    this.h[5] = (this.h[5] + f) >>> 0;
    this.h[6] = (this.h[6] + g) >>> 0;
    this.h[7] = (this.h[7] + h) >>> 0;
  }

  digestHex() {
    if (this.finalized) throw new Error('Hasher already finalized');
    this.finalized = true;

    const totalBits = this.totalBytes * 8n;
    this.block[this.blockLen++] = 0x80;

    if (this.blockLen > 56) {
      this.block.fill(0, this.blockLen, 64);
      this.compress(this.block, 0);
      this.blockLen = 0;
    }

    this.block.fill(0, this.blockLen, 56);
    const view = new DataView(this.block.buffer, this.block.byteOffset, 64);
    view.setBigUint64(56, totalBits, false);
    this.compress(this.block, 0);

    let hex = '';
    for (let i = 0; i < 8; i++) {
      hex += this.h[i].toString(16).padStart(8, '0');
    }
    return hex;
  }
}

export function isCryptoAvailable() {
  return Boolean(globalThis.crypto && globalThis.crypto.subtle);
}

export function randomHex(byteLength) {
  const bytes = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function compareBytes(a, b) {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

function concatBytes(...arrays) {
  const total = arrays.reduce((sum, arr) => sum + arr.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const arr of arrays) {
    out.set(arr, offset);
    offset += arr.byteLength;
  }
  return out;
}

export class CryptoManager {
  constructor() {
    this.keyPair = null;
    this.localPublicKeyRaw = null;
    this.sharedAesKey = null;
    this.fingerprint = null;
    this.isReady = false;
  }

  reset() {
    this.keyPair = null;
    this.localPublicKeyRaw = null;
    this.sharedAesKey = null;
    this.fingerprint = null;
    this.isReady = false;
  }

  async init() {
    if (!isCryptoAvailable()) {
      throw new Error('Web Crypto API requires HTTPS or localhost.');
    }
    this.sharedAesKey = null;
    this.fingerprint = null;
    this.keyPair = await globalThis.crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      ['deriveKey', 'deriveBits']
    );
    const raw = await globalThis.crypto.subtle.exportKey('raw', this.keyPair.publicKey);
    this.localPublicKeyRaw = new Uint8Array(raw);
    this.isReady = true;
  }

  async getPublicKeyBase64() {
    if (!this.keyPair || !this.localPublicKeyRaw) {
      await this.init();
    }
    return this.bytesToBase64(this.localPublicKeyRaw);
  }

  async importPeerPublicKey(base64Key) {
    const rawBytes = this.base64ToBytes(base64Key);
    if (rawBytes.byteLength !== 65 || rawBytes[0] !== 0x04) {
      throw new Error('Invalid peer ECDH P-256 public key');
    }
    const key = await globalThis.crypto.subtle.importKey(
      'raw',
      rawBytes,
      { name: 'ECDH', namedCurve: 'P-256' },
      true,
      []
    );
    return { key, rawBytes };
  }

  /**
   * Derives a shared AES-256-GCM key and a transcript-bound 4-group SAS code.
   * Sorting both public keys guarantees identical HKDF salt and SAS regardless
   * of whether peers paired via 6-digit PIN, QR code, or link.
   */
  async establishSharedKey(peerPublicKeyBase64, roomCode) {
    if (!this.keyPair || !this.localPublicKeyRaw) {
      throw new Error('Local ECDH keypair not initialized');
    }
    const { key: peerPublicKey, rawBytes: peerPubRaw } = await this.importPeerPublicKey(peerPublicKeyBase64);

    const sharedSecretBits = await globalThis.crypto.subtle.deriveBits(
      { name: 'ECDH', public: peerPublicKey },
      this.keyPair.privateKey,
      256
    );

    const ordered = compareBytes(this.localPublicKeyRaw, peerPubRaw) <= 0
      ? [this.localPublicKeyRaw, peerPubRaw]
      : [peerPubRaw, this.localPublicKeyRaw];

    const encoder = new TextEncoder();
    const roomBytes = encoder.encode(String(roomCode || ''));

    const saltInput = concatBytes(
      encoder.encode('SimpleTransfer-v2-salt:'),
      roomBytes,
      ordered[0],
      ordered[1]
    );
    const salt = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', saltInput));
    const info = encoder.encode('SimpleTransfer-v2-AES-256-GCM');

    const hkdfKey = await globalThis.crypto.subtle.importKey(
      'raw',
      sharedSecretBits,
      { name: 'HKDF' },
      false,
      ['deriveKey']
    );

    this.sharedAesKey = await globalThis.crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt, info },
      hkdfKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );

    const sasInput = concatBytes(
      encoder.encode('SimpleTransfer-v2-sas:'),
      new Uint8Array(sharedSecretBits),
      roomBytes,
      ordered[0],
      ordered[1]
    );
    const sasDigest = await globalThis.crypto.subtle.digest('SHA-256', sasInput);
    this.fingerprint = this.generateSecurityNumber(sasDigest);
    return this.fingerprint;
  }

  generateSecurityNumber(arrayBuffer) {
    const view = new DataView(arrayBuffer);
    const groups = [];
    for (let i = 0; i < 4; i++) {
      const val = view.getUint16(i * 2, false) % 10000;
      groups.push(val.toString().padStart(4, '0'));
    }
    return groups.join(' - ');
  }

  /**
   * Encrypts a chunk with AES-256-GCM, binding optional AAD (fileId + chunkIndex).
   * Output layout: [12-byte IV][Ciphertext + 16-byte auth tag]
   */
  async encryptChunk(chunkBuffer, aad = null) {
    if (!this.sharedAesKey) {
      throw new Error('Encryption key not established');
    }

    const iv = new Uint8Array(12);
    globalThis.crypto.getRandomValues(iv);

    const params = { name: 'AES-GCM', iv };
    if (aad) params.additionalData = aad;

    const ciphertext = await globalThis.crypto.subtle.encrypt(
      params,
      this.sharedAesKey,
      chunkBuffer
    );

    const packed = new Uint8Array(12 + ciphertext.byteLength);
    packed.set(iv, 0);
    packed.set(new Uint8Array(ciphertext), 12);
    return packed.buffer;
  }

  async decryptChunk(packedBuffer, aad = null) {
    if (!this.sharedAesKey) {
      throw new Error('Encryption key not established');
    }

    const packedArray = packedBuffer instanceof Uint8Array
      ? packedBuffer
      : new Uint8Array(packedBuffer);

    if (packedArray.byteLength < 28) {
      throw new Error('Invalid encrypted chunk length');
    }

    const iv = packedArray.subarray(0, 12);
    const ciphertext = packedArray.subarray(12);
    const params = { name: 'AES-GCM', iv };
    if (aad) params.additionalData = aad;

    return await globalThis.crypto.subtle.decrypt(params, this.sharedAesKey, ciphertext);
  }

  bytesToBase64(bytes) {
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
    }
    let binary = '';
    for (let i = 0; i < bytes.byteLength; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
  }

  base64ToBytes(base64) {
    if (typeof Buffer !== 'undefined') {
      const buf = Buffer.from(base64, 'base64');
      return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    }
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }
}
