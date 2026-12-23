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

import { StreamingSha256, randomHex } from './crypto.js';

const HEADER_BYTES = 20; // 16-byte ASCII fileId + 4-byte uint32 BE chunkIndex
const FILE_ID_RE = /^[a-f0-9]{16}$/;
const SHA256_RE = /^[a-f0-9]{64}$/i;

export const DEFAULT_INTERNET_ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

export class TransferEngine {
  constructor(cryptoManager, options = {}) {
    this.crypto = cryptoManager;
    this.options = {
      chunkSize: 64 * 1024,
      maxBufferSize: 256 * 1024,
      lowWaterMark: 64 * 1024,
      autoAccept: false,
      iceServers: [],
      ...options,
    };

    this.peerConnection = null;
    this.controlChannel = null;
    this.dataChannel = null;
    this.pendingIceCandidates = [];
    this.drainWaiters = new Set();

    this.isInitiator = false;
    this.isConnected = false;
    this.channelsReady = false;

    this.onSignal = () => {};
    this.onConnectionStateChange = () => {};
    this.onIncomingOffer = () => {};
    this.onTransferStart = () => {};
    this.onTransferProgress = () => {};
    this.onTransferComplete = () => {};
    this.onTransferError = () => {};
    this.onTransferCancel = () => {};

    this.outgoingTransfers = new Map();
    this.incomingTransfers = new Map();

    this.textEncoder = new TextEncoder();
    this.textDecoder = new TextDecoder();
  }

  setAutoAccept(enabled) {
    this.options.autoAccept = Boolean(enabled);
  }

  setIceServers(iceServers) {
    this.options.iceServers = Array.isArray(iceServers) ? iceServers : [];
  }

  initPeerConnection(isInitiator) {
    this.isInitiator = Boolean(isInitiator);
    if (this.peerConnection) {
      this.close();
    }

    this.pendingIceCandidates = [];
    this.channelsReady = false;
    this.peerConnection = new RTCPeerConnection({ iceServers: this.options.iceServers });

    this.peerConnection.onicecandidate = (event) => {
      if (event.candidate) {
        this.onSignal({ type: 'candidate', candidate: event.candidate });
      }
    };

    this.peerConnection.onconnectionstatechange = () => {
      if (!this.peerConnection) return;
      const state = this.peerConnection.connectionState;
      if (state === 'connected') {
        this.isConnected = true;
      } else if (state === 'disconnected' || state === 'failed' || state === 'closed') {
        this.isConnected = false;
        this.channelsReady = false;
        this.wakeAllDrainWaiters();
      }
      this.onConnectionStateChange(state);
    };

    if (this.isInitiator) {
      this.controlChannel = this.peerConnection.createDataChannel('control', { ordered: true });
      this.setupControlChannel(this.controlChannel);

      this.dataChannel = this.peerConnection.createDataChannel('data', { ordered: true });
      this.setupDataChannel(this.dataChannel);
    } else {
      this.peerConnection.ondatachannel = (event) => {
        const channel = event.channel;
        if (channel.label === 'control') {
          this.controlChannel = channel;
          this.setupControlChannel(channel);
        } else if (channel.label === 'data') {
          this.dataChannel = channel;
          this.setupDataChannel(channel);
        }
      };
    }
  }

  setupControlChannel(channel) {
    channel.onopen = () => this.checkChannelsReady();
    channel.onclose = () => {
      this.isConnected = false;
      this.channelsReady = false;
      this.wakeAllDrainWaiters();
      this.onConnectionStateChange('closed');
    };
    channel.onmessage = (event) => {
      this.handleControlMessage(event.data);
    };
  }

  setupDataChannel(channel) {
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = this.options.lowWaterMark;
    channel.onopen = () => this.checkChannelsReady();
    channel.onclose = () => {
      this.isConnected = false;
      this.channelsReady = false;
      this.wakeAllDrainWaiters();
      this.onConnectionStateChange('closed');
    };
    channel.onmessage = (event) => {
      this.enqueueDataMessage(event.data);
    };
  }

  checkChannelsReady() {
    if (
      !this.channelsReady &&
      this.controlChannel?.readyState === 'open' &&
      this.dataChannel?.readyState === 'open'
    ) {
      this.channelsReady = true;
      this.isConnected = true;
      this.onConnectionStateChange('ready');
    }
  }

  async createOffer() {
    const offer = await this.peerConnection.createOffer();
    await this.peerConnection.setLocalDescription(offer);
    return offer;
  }

  async handleOffer(offer) {
    await this.peerConnection.setRemoteDescription(new RTCSessionDescription(offer));
    await this.flushPendingIceCandidates();
    const answer = await this.peerConnection.createAnswer();
    await this.peerConnection.setLocalDescription(answer);
    return answer;
  }

  async handleAnswer(answer) {
    await this.peerConnection.setRemoteDescription(new RTCSessionDescription(answer));
    await this.flushPendingIceCandidates();
  }

  async addIceCandidate(candidate) {
    if (!this.peerConnection || !candidate) return;
    if (!this.peerConnection.remoteDescription) {
      this.pendingIceCandidates.push(candidate);
      return;
    }
    await this.peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
  }

  async flushPendingIceCandidates() {
    if (!this.peerConnection || !this.peerConnection.remoteDescription) return;
    const queued = this.pendingIceCandidates;
    this.pendingIceCandidates = [];
    for (const candidate of queued) {
      try {
        await this.peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
      } catch (err) {
        console.warn('Failed to add queued ICE candidate:', err);
      }
    }
  }

  async handleControlMessage(rawText) {
    let msg;
    try {
      msg = JSON.parse(rawText);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    switch (msg.type) {
      case 'file-offer':
        await this.handleFileOffer(msg);
        break;
      case 'file-accept':
        this.handleFileAccept(msg.fileId);
        break;
      case 'file-reject':
        this.handleFileReject(msg.fileId);
        break;
      case 'file-complete':
        await this.handleFileCompleteControl(msg);
        break;
      case 'file-cancel':
        await this.handleIncomingCancel(msg.fileId);
        break;
      case 'file-ack':
        break;
    }
  }

  async handleFileOffer(meta) {
    const { fileId, name, size, mimeType, totalChunks } = meta;
    if (
      typeof fileId !== 'string' ||
      !FILE_ID_RE.test(fileId) ||
      typeof name !== 'string' ||
      !name.trim() ||
      typeof size !== 'number' ||
      !Number.isFinite(size) ||
      size < 0 ||
      typeof totalChunks !== 'number' ||
      !Number.isInteger(totalChunks) ||
      totalChunks < 0
    ) {
      return;
    }

    if (this.incomingTransfers.has(fileId)) return;

    const transfer = {
      fileId,
      name: name.slice(0, 255),
      size,
      mimeType: typeof mimeType === 'string' ? mimeType.slice(0, 128) : 'application/octet-stream',
      totalChunks,
      status: 'pending',
      expectedChunkIndex: 0,
      receivedChunks: 0,
      receivedBytes: 0,
      chunks: null,
      writableStream: null,
      usingElectronDisk: false,
      hasher: null,
      writeQueue: Promise.resolve(),
      startTime: 0,
      lastSpeedUpdate: 0,
      lastLoadedBytes: 0,
      speed: 0,
      aborted: false,
    };

    this.incomingTransfers.set(fileId, transfer);

    const offerInfo = {
      fileId: transfer.fileId,
      direction: 'incoming',
      name: transfer.name,
      size: transfer.size,
      mimeType: transfer.mimeType,
      autoAccepted: this.options.autoAccept,
    };

    this.onIncomingOffer(offerInfo);

    if (this.options.autoAccept) {
      await this.acceptIncomingFile(fileId);
    }
  }

  async acceptIncomingFile(fileId, { writableStream = null } = {}) {
    const transfer = this.incomingTransfers.get(fileId);
    if (!transfer || transfer.status !== 'pending' || transfer.aborted) return;

    try {
      if (typeof window !== 'undefined' && window.electronAPI) {
        await window.electronAPI.startIncomingFile({
          fileId: transfer.fileId,
          name: transfer.name,
          size: transfer.size,
        });
        transfer.usingElectronDisk = true;
      } else if (writableStream) {
        transfer.writableStream = writableStream;
        transfer.hasher = new StreamingSha256();
      } else {
        transfer.chunks = new Array(transfer.totalChunks);
        transfer.hasher = new StreamingSha256();
      }

      transfer.status = 'transferring';
      transfer.startTime = Date.now();
      transfer.lastSpeedUpdate = transfer.startTime;

      this.onTransferStart({
        fileId: transfer.fileId,
        direction: 'incoming',
        name: transfer.name,
        size: transfer.size,
        mimeType: transfer.mimeType,
      });

      this.sendControlMessage({ type: 'file-accept', fileId: transfer.fileId });
    } catch (err) {
      transfer.aborted = true;
      this.incomingTransfers.delete(fileId);
      this.sendControlMessage({ type: 'file-reject', fileId });
      this.onTransferError({
        fileId,
        direction: 'incoming',
        error: `Could not start receiving file: ${err.message}`,
      });
    }
  }

  rejectIncomingFile(fileId) {
    const transfer = this.incomingTransfers.get(fileId);
    if (!transfer) return;
    transfer.aborted = true;
    this.incomingTransfers.delete(fileId);
    this.sendControlMessage({ type: 'file-reject', fileId });
    this.onTransferCancel({ fileId, direction: 'incoming', reason: 'declined' });
  }

  enqueueDataMessage(arrayBuffer) {
    if (!(arrayBuffer instanceof ArrayBuffer) || arrayBuffer.byteLength < HEADER_BYTES + 28) {
      this.onTransferError({
        fileId: null,
        direction: 'incoming',
        error: 'Received malformed encrypted frame',
      });
      return;
    }

    const header = new Uint8Array(arrayBuffer, 0, HEADER_BYTES);
    const fileId = this.textDecoder.decode(header.subarray(0, 16)).replace(/\0/g, '');
    const chunkIndex = new DataView(arrayBuffer, 16, 4).getUint32(0, false);

    const transfer = this.incomingTransfers.get(fileId);
    if (!transfer || transfer.aborted || transfer.status !== 'transferring') return;

    // Serialize decryption and disk/stream writes per file to preserve strict chunk ordering
    transfer.writeQueue = transfer.writeQueue.then(() =>
      this.processIncomingChunk(transfer, header, chunkIndex, arrayBuffer)
    );
  }

  async processIncomingChunk(transfer, header, chunkIndex, arrayBuffer) {
    if (transfer.aborted) return;

    try {
      if (chunkIndex !== transfer.expectedChunkIndex) {
        throw new Error(`Unexpected chunk index ${chunkIndex} (expected ${transfer.expectedChunkIndex})`);
      }

      const encryptedSlice = new Uint8Array(arrayBuffer, HEADER_BYTES);
      const decryptedBuffer = await this.crypto.decryptChunk(encryptedSlice, header);
      const decryptedBytes = new Uint8Array(decryptedBuffer);

      if (transfer.aborted) return;

      if (transfer.receivedBytes + decryptedBytes.byteLength > transfer.size) {
        throw new Error('Incoming payload exceeds declared file size');
      }

      if (transfer.usingElectronDisk) {
        await window.electronAPI.writeIncomingChunk({
          fileId: transfer.fileId,
          chunkIndex,
          data: decryptedBuffer,
        });
      } else if (transfer.writableStream) {
        transfer.hasher.update(decryptedBytes);
        await transfer.writableStream.write(decryptedBytes);
      } else {
        transfer.hasher.update(decryptedBytes);
        transfer.chunks[chunkIndex] = decryptedBuffer;
      }

      transfer.expectedChunkIndex += 1;
      transfer.receivedChunks += 1;
      transfer.receivedBytes += decryptedBytes.byteLength;

      const now = Date.now();
      const elapsed = (now - transfer.lastSpeedUpdate) / 1000;
      if (elapsed >= 0.4 || transfer.receivedChunks === transfer.totalChunks) {
        const deltaBytes = transfer.receivedBytes - transfer.lastLoadedBytes;
        transfer.speed = elapsed > 0 ? deltaBytes / elapsed : 0;
        transfer.lastSpeedUpdate = now;
        transfer.lastLoadedBytes = transfer.receivedBytes;
      }

      const percent = transfer.size === 0
        ? 100
        : Math.min(100, Math.round((transfer.receivedBytes / transfer.size) * 100));
      const remainingBytes = Math.max(0, transfer.size - transfer.receivedBytes);
      const eta = transfer.speed > 0 ? Math.ceil(remainingBytes / transfer.speed) : 0;

      this.onTransferProgress({
        fileId: transfer.fileId,
        direction: 'incoming',
        loaded: transfer.receivedBytes,
        total: transfer.size,
        percent,
        speed: transfer.speed,
        eta,
      });
    } catch (err) {
      await this.abortIncomingWithError(transfer, `Chunk verification failed: ${err.message}`);
    }
  }

  async handleFileCompleteControl(msg) {
    const { fileId, sha256 } = msg;
    const transfer = this.incomingTransfers.get(fileId);
    if (!transfer || transfer.aborted || transfer.status !== 'transferring') return;

    await transfer.writeQueue;
    if (transfer.aborted) return;

    if (
      transfer.receivedChunks !== transfer.totalChunks ||
      transfer.receivedBytes !== transfer.size
    ) {
      await this.abortIncomingWithError(
        transfer,
        'Incomplete file received before completion signal'
      );
      return;
    }

    if (typeof sha256 !== 'string' || !SHA256_RE.test(sha256)) {
      await this.abortIncomingWithError(transfer, 'Missing or invalid SHA-256 digest from sender');
      return;
    }

    await this.finalizeIncomingTransfer(transfer, sha256.toLowerCase());
  }

  async finalizeIncomingTransfer(transfer, expectedSha256) {
    const { fileId } = transfer;
    try {
      let savedPath = null;
      let blob = null;
      let url = null;
      let streamedToDisk = false;
      const duration = Math.max(0.01, (Date.now() - transfer.startTime) / 1000);

      if (transfer.usingElectronDisk) {
        const result = await window.electronAPI.finishIncomingFile({
          fileId,
          expectedSha256,
        });
        if (!result.verified) {
          throw new Error('SHA-256 checksum mismatch; partial file discarded');
        }
        savedPath = result.savedPath;
      } else if (transfer.writableStream) {
        const computed = transfer.hasher.digestHex();
        if (computed !== expectedSha256) {
          await transfer.writableStream.abort().catch(() => {});
          throw new Error('SHA-256 checksum mismatch; file discarded');
        }
        await transfer.writableStream.close();
        streamedToDisk = true;
      } else {
        const computed = transfer.hasher.digestHex();
        if (computed !== expectedSha256) {
          throw new Error('SHA-256 checksum mismatch; file discarded');
        }
        blob = new Blob(transfer.chunks || [], { type: transfer.mimeType });
        url = URL.createObjectURL(blob);
      }

      this.incomingTransfers.delete(fileId);
      this.onTransferComplete({
        fileId,
        direction: 'incoming',
        name: transfer.name,
        size: transfer.size,
        mimeType: transfer.mimeType,
        blob,
        url,
        savedPath,
        streamedToDisk,
        duration,
        verified: true,
      });

      this.sendControlMessage({ type: 'file-ack', fileId });
    } catch (err) {
      await this.abortIncomingWithError(transfer, err.message);
    }
  }

  async abortIncomingWithError(transfer, message) {
    if (transfer.aborted) return;
    transfer.aborted = true;
    this.incomingTransfers.delete(transfer.fileId);

    if (transfer.usingElectronDisk && typeof window !== 'undefined' && window.electronAPI) {
      await window.electronAPI.cancelIncomingFile({ fileId: transfer.fileId }).catch(() => {});
    }
    if (transfer.writableStream) {
      await transfer.writableStream.abort().catch(() => {});
    }

    this.sendControlMessage({ type: 'file-cancel', fileId: transfer.fileId });
    this.onTransferError({
      fileId: transfer.fileId,
      direction: 'incoming',
      error: message,
    });
  }

  async sendFile(file) {
    if (
      !this.isConnected ||
      !this.controlChannel ||
      this.controlChannel.readyState !== 'open' ||
      !this.dataChannel ||
      this.dataChannel.readyState !== 'open'
    ) {
      throw new Error('Peer connection is not ready');
    }

    const fileId = randomHex(8); // Exact 16-byte ASCII hex ID
    const chunkSize = this.options.chunkSize;
    const totalChunks = file.size === 0 ? 0 : Math.ceil(file.size / chunkSize);

    const transfer = {
      fileId,
      file,
      name: file.name,
      size: file.size,
      mimeType: file.type || 'application/octet-stream',
      totalChunks,
      status: 'awaiting-accept',
      sentBytes: 0,
      sentChunks: 0,
      startTime: 0,
      lastSpeedUpdate: 0,
      lastLoadedBytes: 0,
      speed: 0,
      aborted: false,
    };

    this.outgoingTransfers.set(fileId, transfer);

    this.onTransferStart({
      fileId,
      direction: 'outgoing',
      name: transfer.name,
      size: transfer.size,
      mimeType: transfer.mimeType,
      status: 'awaiting-accept',
    });

    this.sendControlMessage({
      type: 'file-offer',
      fileId,
      name: transfer.name,
      size: transfer.size,
      mimeType: transfer.mimeType,
      totalChunks,
    });

    return fileId;
  }

  handleFileAccept(fileId) {
    const transfer = this.outgoingTransfers.get(fileId);
    if (!transfer || transfer.aborted || transfer.status !== 'awaiting-accept') return;

    transfer.status = 'transferring';
    transfer.startTime = Date.now();
    transfer.lastSpeedUpdate = transfer.startTime;

    this.streamFileChunks(transfer).catch((err) => {
      if (!transfer.aborted) {
        transfer.aborted = true;
        this.outgoingTransfers.delete(fileId);
        this.sendControlMessage({ type: 'file-cancel', fileId });
        this.onTransferError({
          fileId,
          direction: 'outgoing',
          error: `Send failed: ${err.message}`,
        });
      }
    });
  }

  handleFileReject(fileId) {
    const transfer = this.outgoingTransfers.get(fileId);
    if (!transfer) return;
    transfer.aborted = true;
    this.outgoingTransfers.delete(fileId);
    this.onTransferCancel({ fileId, direction: 'outgoing', reason: 'declined' });
  }

  async streamFileChunks(transfer) {
    const { fileId, file, totalChunks } = transfer;
    const chunkSize = this.options.chunkSize;
    const hasher = new StreamingSha256();
    const fixedIdBytes = this.textEncoder.encode(fileId);

    for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
      if (transfer.aborted) return;

      if (!this.dataChannel || this.dataChannel.readyState !== 'open') {
        throw new Error('Data channel closed during transfer');
      }

      if (this.dataChannel.bufferedAmount > this.options.maxBufferSize) {
        await this.waitForBufferDrain(transfer);
      }

      if (transfer.aborted) return;

      const start = chunkIndex * chunkSize;
      const end = Math.min(start + chunkSize, file.size);
      const chunkBuffer = await file.slice(start, end).arrayBuffer();
      const chunkBytes = new Uint8Array(chunkBuffer);
      hasher.update(chunkBytes);

      const header = new Uint8Array(HEADER_BYTES);
      header.set(fixedIdBytes, 0);
      new DataView(header.buffer).setUint32(16, chunkIndex, false);

      const encryptedPackedBuffer = await this.crypto.encryptChunk(chunkBytes, header);
      if (transfer.aborted) return;

      const packet = new Uint8Array(HEADER_BYTES + encryptedPackedBuffer.byteLength);
      packet.set(header, 0);
      packet.set(new Uint8Array(encryptedPackedBuffer), HEADER_BYTES);

      if (!this.dataChannel || this.dataChannel.readyState !== 'open') {
        throw new Error('Data channel closed during transfer');
      }

      this.dataChannel.send(packet.buffer);

      transfer.sentBytes += chunkBytes.byteLength;
      transfer.sentChunks += 1;

      const now = Date.now();
      const elapsed = (now - transfer.lastSpeedUpdate) / 1000;
      if (elapsed >= 0.4 || chunkIndex === totalChunks - 1) {
        const deltaBytes = transfer.sentBytes - transfer.lastLoadedBytes;
        transfer.speed = elapsed > 0 ? deltaBytes / elapsed : 0;
        transfer.lastSpeedUpdate = now;
        transfer.lastLoadedBytes = transfer.sentBytes;
      }

      const percent = file.size === 0
        ? 100
        : Math.min(100, Math.round((transfer.sentBytes / file.size) * 100));
      const remainingBytes = Math.max(0, file.size - transfer.sentBytes);
      const eta = transfer.speed > 0 ? Math.ceil(remainingBytes / transfer.speed) : 0;

      this.onTransferProgress({
        fileId,
        direction: 'outgoing',
        loaded: transfer.sentBytes,
        total: file.size,
        percent,
        speed: transfer.speed,
        eta,
      });

      if (chunkIndex % 8 === 0) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }

    if (transfer.aborted) return;

    const sha256 = hasher.digestHex();
    this.sendControlMessage({ type: 'file-complete', fileId, sha256 });

    const duration = Math.max(0.01, (Date.now() - transfer.startTime) / 1000);
    this.outgoingTransfers.delete(fileId);
    this.onTransferComplete({
      fileId,
      direction: 'outgoing',
      name: transfer.name,
      size: transfer.size,
      duration,
      verified: true,
    });
  }

  waitForBufferDrain(transfer) {
    return new Promise((resolve) => {
      if (!this.dataChannel || this.dataChannel.readyState !== 'open' || transfer.aborted) {
        resolve();
        return;
      }
      const finish = () => {
        this.drainWaiters.delete(finish);
        this.dataChannel?.removeEventListener('bufferedamountlow', finish);
        resolve();
      };
      this.drainWaiters.add(finish);
      this.dataChannel.addEventListener('bufferedamountlow', finish, { once: true });
    });
  }

  wakeAllDrainWaiters() {
    for (const finish of [...this.drainWaiters]) {
      finish();
    }
  }

  cancelTransfer(fileId) {
    const outTransfer = this.outgoingTransfers.get(fileId);
    if (outTransfer) {
      outTransfer.aborted = true;
      this.outgoingTransfers.delete(fileId);
      this.wakeAllDrainWaiters();
      this.sendControlMessage({ type: 'file-cancel', fileId });
      this.onTransferCancel({ fileId, direction: 'outgoing', reason: 'cancelled' });
      return;
    }

    const inTransfer = this.incomingTransfers.get(fileId);
    if (inTransfer) {
      inTransfer.aborted = true;
      this.incomingTransfers.delete(fileId);
      if (inTransfer.usingElectronDisk && typeof window !== 'undefined' && window.electronAPI) {
        window.electronAPI.cancelIncomingFile({ fileId }).catch(() => {});
      }
      if (inTransfer.writableStream) {
        inTransfer.writableStream.abort().catch(() => {});
      }
      this.sendControlMessage({ type: 'file-cancel', fileId });
      this.onTransferCancel({ fileId, direction: 'incoming', reason: 'cancelled' });
    }
  }

  async handleIncomingCancel(fileId) {
    const inTransfer = this.incomingTransfers.get(fileId);
    if (inTransfer) {
      inTransfer.aborted = true;
      this.incomingTransfers.delete(fileId);
      if (inTransfer.usingElectronDisk && typeof window !== 'undefined' && window.electronAPI) {
        await window.electronAPI.cancelIncomingFile({ fileId }).catch(() => {});
      }
      if (inTransfer.writableStream) {
        await inTransfer.writableStream.abort().catch(() => {});
      }
      this.onTransferCancel({ fileId, direction: 'incoming', reason: 'cancelled' });
    }

    const outTransfer = this.outgoingTransfers.get(fileId);
    if (outTransfer) {
      outTransfer.aborted = true;
      this.outgoingTransfers.delete(fileId);
      this.wakeAllDrainWaiters();
      this.onTransferCancel({ fileId, direction: 'outgoing', reason: 'cancelled' });
    }
  }

  sendControlMessage(msg) {
    if (this.controlChannel && this.controlChannel.readyState === 'open') {
      this.controlChannel.send(JSON.stringify(msg));
    }
  }

  close() {
    for (const transfer of this.outgoingTransfers.values()) {
      transfer.aborted = true;
    }
    this.outgoingTransfers.clear();

    for (const transfer of this.incomingTransfers.values()) {
      transfer.aborted = true;
      if (transfer.usingElectronDisk && typeof window !== 'undefined' && window.electronAPI) {
        window.electronAPI.cancelIncomingFile({ fileId: transfer.fileId }).catch(() => {});
      }
      if (transfer.writableStream) {
        transfer.writableStream.abort().catch(() => {});
      }
    }
    this.incomingTransfers.clear();
    this.wakeAllDrainWaiters();

    if (this.controlChannel) {
      this.controlChannel.onopen = null;
      this.controlChannel.onclose = null;
      this.controlChannel.onmessage = null;
      this.controlChannel.close();
      this.controlChannel = null;
    }
    if (this.dataChannel) {
      this.dataChannel.onopen = null;
      this.dataChannel.onclose = null;
      this.dataChannel.onmessage = null;
      this.dataChannel.close();
      this.dataChannel = null;
    }
    if (this.peerConnection) {
      this.peerConnection.onicecandidate = null;
      this.peerConnection.onconnectionstatechange = null;
      this.peerConnection.ondatachannel = null;
      this.peerConnection.close();
      this.peerConnection = null;
    }
    this.pendingIceCandidates = [];
    this.isConnected = false;
    this.channelsReady = false;
  }
}
