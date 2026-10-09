/**
 * SimpleTransfer Crypto Module
 * Military-grade End-to-End Encryption (E2EE) using Web Crypto API.
 * Uses ECDH (P-256) for zero-knowledge key agreement, HKDF for key derivation,
 * and AES-256-GCM for authenticated chunk-level encryption.
 */

export class CryptoManager {
  constructor() {
    this.keyPair = null;
    this.sharedAesKey = null;
    this.fingerprint = null;
    this.isReady = false;
  }

  /**
   * Generates an ephemeral ECDH P-256 key pair for this session
   */
  async init() {
    this.keyPair = await window.crypto.subtle.generateKey(
      {
        name: 'ECDH',
        namedCurve: 'P-256',
      },
      false, // non-extractable private key for maximum security
      ['deriveKey', 'deriveBits']
    );
    this.isReady = true;
  }

  /**
   * Exports the public key to a raw ArrayBuffer then base64 for transmission
   */
  async getPublicKeyBase64() {
    if (!this.keyPair) await this.init();
    const raw = await window.crypto.subtle.exportKey('raw', this.keyPair.publicKey);
    return this.arrayBufferToBase64(raw);
  }

  /**
   * Imports the peer's public key from base64
   */
  async importPeerPublicKey(base64Key) {
    const raw = this.base64ToArrayBuffer(base64Key);
    return await window.crypto.subtle.importKey(
      'raw',
      raw,
      {
        name: 'ECDH',
        namedCurve: 'P-256',
      },
      true,
      []
    );
  }

  /**
   * Derives a shared AES-256-GCM key from local private key + peer public key.
   * Optionally mixes in the room secret/PIN for dual-factor key derivation.
   */
  async establishSharedKey(peerPublicKeyBase64, roomSalt = '') {
    const peerPublicKey = await this.importPeerPublicKey(peerPublicKeyBase64);

    // Derive 256 bits of shared secret via ECDH
    const sharedSecretBits = await window.crypto.subtle.deriveBits(
      {
        name: 'ECDH',
        public: peerPublicKey,
      },
      this.keyPair.privateKey,
      256
    );

    // Import shared bits as HKDF key material
    const hkdfKey = await window.crypto.subtle.importKey(
      'raw',
      sharedSecretBits,
      { name: 'HKDF' },
      false,
      ['deriveKey']
    );

    // Prepare salt and info
    const encoder = new TextEncoder();
    const salt = encoder.encode(roomSalt || 'SimpleTransfer-E2EE-Salt-v1');
    const info = encoder.encode('AES-256-GCM-File-Channel');

    // Derive the final AES-256-GCM key
    this.sharedAesKey = await window.crypto.subtle.deriveKey(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: salt,
        info: info,
      },
      hkdfKey,
      {
        name: 'AES-GCM',
        length: 256,
      },
      false,
      ['encrypt', 'decrypt']
    );

    // Compute a visual verification security fingerprint (SAS - Short Authentication String)
    const hashBuffer = await window.crypto.subtle.digest('SHA-256', sharedSecretBits);
    this.fingerprint = this.generateSecurityNumber(hashBuffer);

    return this.fingerprint;
  }

  /**
   * Generates a 4-group numeric security code (like Signal / WhatsApp)
   */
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
   * Encrypts a chunk of data with AES-256-GCM.
   * Generates a unique 12-byte IV for every chunk.
   * Returns a single ArrayBuffer: [12 bytes IV] + [AES-GCM Ciphertext with 16-byte Tag]
   */
  async encryptChunk(chunkBuffer) {
    if (!this.sharedAesKey) {
      throw new Error('Encryption key not established');
    }

    const iv = window.crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await window.crypto.subtle.encrypt(
      {
        name: 'AES-GCM',
        iv: iv,
      },
      this.sharedAesKey,
      chunkBuffer
    );

    const packed = new Uint8Array(12 + ciphertext.byteLength);
    packed.set(iv, 0);
    packed.set(new Uint8Array(ciphertext), 12);
    return packed.buffer;
  }

  /**
   * Decrypts a chunk formatted as: [12 bytes IV] + [Ciphertext + Tag]
   * Returns the decrypted ArrayBuffer.
   */
  async decryptChunk(packedBuffer) {
    if (!this.sharedAesKey) {
      throw new Error('Encryption key not established');
    }

    const packedArray = new Uint8Array(packedBuffer);
    if (packedArray.byteLength < 28) {
      // 12 bytes IV + at least 16 bytes GCM tag
      throw new Error('Corrupted or invalid encrypted chunk length');
    }

    const iv = packedArray.slice(0, 12);
    const ciphertext = packedArray.slice(12);

    return await window.crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: iv,
      },
      this.sharedAesKey,
      ciphertext
    );
  }

  /**
   * Computes SHA-256 hex string of a File or ArrayBuffer
   */
  async computeFileSHA256(file) {
    const buffer = await file.arrayBuffer();
    const digest = await window.crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }

  // Utilities
  arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let i = 0; i < bytes.byteLength; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return window.btoa(binary);
  }

  base64ToArrayBuffer(base64) {
    const binary = window.atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes.buffer;
  }
}
