/**
 * SimpleTransfer WebRTC & File Transfer Protocol Engine
 * Handles RTCPeerConnection, Dual DataChannels (Control & Data),
 * Backpressure-controlled chunking, encryption streaming, and SHA-256 integrity verification.
 */

export class TransferEngine {
  constructor(cryptoManager, options = {}) {
    this.crypto = cryptoManager;
    this.options = {
      chunkSize: 64 * 1024, // 64 KB chunk size
      maxBufferSize: 256 * 1024, // 256 KB before pausing (backpressure)
      lowWaterMark: 64 * 1024, // Resume threshold
      ...options,
    };

    this.peerConnection = null;
    this.controlChannel = null;
    this.dataChannel = null;

    this.isInitiator = false;
    this.isConnected = false;

    // Callbacks
    this.onSignal = () => {};
    this.onConnectionStateChange = () => {};
    this.onTransferStart = () => {};
    this.onTransferProgress = () => {};
    this.onTransferComplete = () => {};
    this.onTransferError = () => {};
    this.onTransferCancel = () => {};

    // Active transfers
    this.outgoingTransfers = new Map(); // fileId -> { file, status, aborted, ... }
    this.incomingTransfers = new Map(); // fileId -> { meta, chunks, receivedBytes, ... }

    this.rtcConfig = {
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
        { urls: 'stun:stun2.l.google.com:19302' },
        { urls: 'stun:stun.cloudflare.com:3478' },
      ],
    };
  }

  /**
   * Initializes RTCPeerConnection
   */
  initPeerConnection(isInitiator) {
    this.isInitiator = isInitiator;

    if (this.peerConnection) {
      this.close();
    }

    this.peerConnection = new RTCPeerConnection(this.rtcConfig);

    this.peerConnection.onicecandidate = (event) => {
      if (event.candidate) {
        this.onSignal({
          type: 'candidate',
          candidate: event.candidate,
        });
      }
    };

    this.peerConnection.onconnectionstatechange = () => {
      const state = this.peerConnection.connectionState;
      if (state === 'connected') {
        this.isConnected = true;
      } else if (state === 'disconnected' || state === 'failed' || state === 'closed') {
        this.isConnected = false;
      }
      this.onConnectionStateChange(state);
    };

    if (isInitiator) {
      // Create control channel
      this.controlChannel = this.peerConnection.createDataChannel('control', {
        ordered: true,
      });
      this.setupControlChannel(this.controlChannel);

      // Create data channel
      this.dataChannel = this.peerConnection.createDataChannel('data', {
        ordered: true,
      });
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
    channel.onopen = () => {
      this.checkChannelsReady();
    };
    channel.onclose = () => {
      this.onConnectionStateChange('closed');
    };
    channel.onmessage = (event) => {
      this.handleControlMessage(event.data);
    };
  }

  setupDataChannel(channel) {
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = this.options.lowWaterMark;

    channel.onopen = () => {
      this.checkChannelsReady();
    };
    channel.onclose = () => {
      this.onConnectionStateChange('closed');
    };
    channel.onmessage = (event) => {
      this.handleDataMessage(event.data);
    };
  }

  checkChannelsReady() {
    if (
      this.controlChannel?.readyState === 'open' &&
      this.dataChannel?.readyState === 'open'
    ) {
      this.onConnectionStateChange('ready');
    }
  }

  /**
   * Generates and returns an SDP Offer
   */
  async createOffer() {
    const offer = await this.peerConnection.createOffer();
    await this.peerConnection.setLocalDescription(offer);
    return offer;
  }

  /**
   * Handles an incoming SDP Offer and generates an Answer
   */
  async handleOffer(offer) {
    await this.peerConnection.setRemoteDescription(new RTCSessionDescription(offer));
    const answer = await this.peerConnection.createAnswer();
    await this.peerConnection.setLocalDescription(answer);
    return answer;
  }

  /**
   * Handles an incoming SDP Answer
   */
  async handleAnswer(answer) {
    await this.peerConnection.setRemoteDescription(new RTCSessionDescription(answer));
  }

  /**
   * Adds an ICE candidate
   */
  async addIceCandidate(candidate) {
    if (this.peerConnection) {
      await this.peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
    }
  }

  /**
   * Handle incoming JSON control packets
   */
  async handleControlMessage(rawText) {
    try {
      const msg = JSON.parse(rawText);
      switch (msg.type) {
        case 'file-meta':
          this.handleFileMeta(msg);
          break;
        case 'file-cancel':
          this.handleIncomingCancel(msg.fileId);
          break;
        case 'file-ack':
          // File completed on peer side
          break;
      }
    } catch (err) {
      console.error('Error handling control message:', err);
    }
  }

  async handleFileMeta(meta) {
    const { fileId, name, size, mimeType, totalChunks, sha256 } = meta;
    this.incomingTransfers.set(fileId, {
      fileId,
      name,
      size,
      mimeType,
      totalChunks,
      sha256,
      receivedChunks: 0,
      receivedBytes: 0,
      chunks: window.electronAPI ? null : new Array(totalChunks),
      startTime: Date.now(),
      lastSpeedUpdate: Date.now(),
      lastLoadedBytes: 0,
      speed: 0,
      aborted: false,
    });

    if (window.electronAPI) {
      try {
        await window.electronAPI.startIncomingFile({ fileId, name, size, mimeType });
      } catch (err) {
        console.error('Failed to initiate native file write stream:', err);
      }
    }

    this.onTransferStart({
      fileId,
      direction: 'incoming',
      name,
      size,
      mimeType,
    });
  }

  /**
   * Handle incoming encrypted binary chunks
   * Packet layout:
   * [16 bytes: File ID string encoded in UTF-8 padded with 0]
   * [4 bytes: chunk index uint32 BE]
   * [12 bytes: IV]
   * [Remaining: Ciphertext + 16-byte GCM Tag]
   */
  async handleDataMessage(arrayBuffer) {
    try {
      const headerLength = 16 + 4;
      if (arrayBuffer.byteLength < headerLength + 12 + 16) {
        throw new Error('Data frame too small');
      }

      // Extract file ID
      const idBytes = new Uint8Array(arrayBuffer, 0, 16);
      const fileId = new TextDecoder().decode(idBytes).replace(/\0/g, '');

      // Extract chunk index
      const dataView = new DataView(arrayBuffer, 16, 4);
      const chunkIndex = dataView.getUint32(0, false);

      const transfer = this.incomingTransfers.get(fileId);
      if (!transfer || transfer.aborted) return;

      // Extract encrypted payload (IV + ciphertext)
      const encryptedSlice = arrayBuffer.slice(headerLength);

      // Decrypt chunk with AES-256-GCM
      const decryptedChunk = await this.crypto.decryptChunk(encryptedSlice);

      if (window.electronAPI) {
        // Stream directly to disk! Never keep chunks in RAM!
        await window.electronAPI.writeIncomingChunk({
          fileId,
          chunkIndex,
          data: decryptedChunk,
        });
      } else {
        transfer.chunks[chunkIndex] = decryptedChunk;
      }

      transfer.receivedChunks++;
      transfer.receivedBytes += decryptedChunk.byteLength;

      // Calculate speed and ETA
      const now = Date.now();
      const elapsed = (now - transfer.lastSpeedUpdate) / 1000;
      if (elapsed >= 0.5 || transfer.receivedChunks === transfer.totalChunks) {
        const deltaBytes = transfer.receivedBytes - transfer.lastLoadedBytes;
        transfer.speed = deltaBytes / elapsed;
        transfer.lastSpeedUpdate = now;
        transfer.lastLoadedBytes = transfer.receivedBytes;
      }

      const percent = Math.min(100, Math.round((transfer.receivedBytes / transfer.size) * 100));
      const remainingBytes = transfer.size - transfer.receivedBytes;
      const eta = transfer.speed > 0 ? Math.ceil(remainingBytes / transfer.speed) : 0;

      this.onTransferProgress({
        fileId,
        direction: 'incoming',
        loaded: transfer.receivedBytes,
        total: transfer.size,
        percent,
        speed: transfer.speed,
        eta,
      });

      // If all chunks received, assemble and verify
      if (transfer.receivedChunks === transfer.totalChunks) {
        await this.finalizeIncomingTransfer(fileId);
      }
    } catch (err) {
      console.error('Error processing received data chunk:', err);
      this.onTransferError({
        fileId: null,
        direction: 'incoming',
        error: 'Decryption or data packet error: ' + err.message,
      });
    }
  }

  async finalizeIncomingTransfer(fileId) {
    const transfer = this.incomingTransfers.get(fileId);
    if (!transfer) return;

    try {
      let savedPath = null;
      let blob = null;
      let url = null;
      let verified = false;
      const totalDuration = (Date.now() - transfer.startTime) / 1000;

      if (window.electronAPI) {
        // Finalize native disk stream and verify checksum
        const result = await window.electronAPI.finishIncomingFile({
          fileId,
          expectedSha256: transfer.sha256,
        });
        savedPath = result.savedPath;
        verified = result.verified;
      } else {
        blob = new Blob(transfer.chunks, { type: transfer.mimeType || 'application/octet-stream' });

        // Verify SHA-256 integrity
        if (transfer.sha256) {
          const computedSha256 = await this.crypto.computeFileSHA256(blob);
          verified = computedSha256.toLowerCase() === transfer.sha256.toLowerCase();
          if (!verified) {
            throw new Error('Integrity verification failed! SHA-256 mismatch.');
          }
        }
        url = URL.createObjectURL(blob);
      }

      this.onTransferComplete({
        fileId,
        direction: 'incoming',
        name: transfer.name,
        size: transfer.size,
        mimeType: transfer.mimeType,
        blob,
        url,
        savedPath,
        duration: totalDuration,
        verified,
      });

      // Acknowledge completion to sender
      this.sendControlMessage({
        type: 'file-ack',
        fileId,
      });
    } catch (err) {
      console.error('Finalize transfer error:', err);
      this.onTransferError({
        fileId,
        direction: 'incoming',
        error: err.message,
      });
    } finally {
      this.incomingTransfers.delete(fileId);
    }
  }

  /**
   * Send a file to the peer
   */
  async sendFile(file) {
    if (!this.isConnected || !this.dataChannel || this.dataChannel.readyState !== 'open') {
      throw new Error('P2P connection is not ready');
    }

    const fileId = this.generateFileId();
    const chunkSize = this.options.chunkSize;
    const totalChunks = Math.ceil(file.size / chunkSize);

    // Compute SHA-256 ahead for tamper-proofing
    let sha256 = '';
    try {
      sha256 = await this.crypto.computeFileSHA256(file);
    } catch (err) {
      console.warn('Could not precompute SHA-256:', err);
    }

    const transfer = {
      fileId,
      name: file.name,
      size: file.size,
      mimeType: file.type || 'application/octet-stream',
      totalChunks,
      sha256,
      sentBytes: 0,
      sentChunks: 0,
      startTime: Date.now(),
      lastSpeedUpdate: Date.now(),
      lastLoadedBytes: 0,
      speed: 0,
      aborted: false,
    };

    this.outgoingTransfers.set(fileId, transfer);

    // 1. Send file metadata over control channel
    this.sendControlMessage({
      type: 'file-meta',
      fileId,
      name: file.name,
      size: file.size,
      mimeType: file.type || 'application/octet-stream',
      totalChunks,
      sha256,
    });

    this.onTransferStart({
      fileId,
      direction: 'outgoing',
      name: file.name,
      size: file.size,
      mimeType: file.type,
    });

    // 2. Stream encrypted chunks
    this.streamFileChunks(file, transfer);
    return fileId;
  }

  async streamFileChunks(file, transfer) {
    const { fileId, totalChunks } = transfer;
    const chunkSize = this.options.chunkSize;

    // Prepare fixed 16-byte buffer for fileId
    const idEncoder = new TextEncoder();
    const rawIdBytes = idEncoder.encode(fileId);
    const fixedIdBuffer = new Uint8Array(16);
    fixedIdBuffer.set(rawIdBytes.subarray(0, 16));

    for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
      if (transfer.aborted) {
        break;
      }

      // Check backpressure on RTCDataChannel
      if (this.dataChannel.bufferedAmount > this.options.maxBufferSize) {
        await this.waitForBufferDrain();
      }

      if (transfer.aborted) break;

      const start = chunkIndex * chunkSize;
      const end = Math.min(start + chunkSize, file.size);
      const chunkBlob = file.slice(start, end);
      const chunkBuffer = await chunkBlob.arrayBuffer();

      // Encrypt chunk with AES-256-GCM (returns [12-byte IV + Ciphertext + Tag])
      const encryptedPackedBuffer = await this.crypto.encryptChunk(chunkBuffer);

      // Packet: [16 bytes FileID] + [4 bytes ChunkIndex] + [Encrypted Chunk]
      const packet = new Uint8Array(20 + encryptedPackedBuffer.byteLength);
      packet.set(fixedIdBuffer, 0);
      const view = new DataView(packet.buffer, 16, 4);
      view.setUint32(0, chunkIndex, false);
      packet.set(new Uint8Array(encryptedPackedBuffer), 20);

      // Send binary chunk
      this.dataChannel.send(packet.buffer);

      transfer.sentBytes += (end - start);
      transfer.sentChunks++;

      // Speed & ETA calculation
      const now = Date.now();
      const elapsed = (now - transfer.lastSpeedUpdate) / 1000;
      if (elapsed >= 0.5 || chunkIndex === totalChunks - 1) {
        const deltaBytes = transfer.sentBytes - transfer.lastLoadedBytes;
        transfer.speed = deltaBytes / elapsed;
        transfer.lastSpeedUpdate = now;
        transfer.lastLoadedBytes = transfer.sentBytes;
      }

      const percent = Math.min(100, Math.round((transfer.sentBytes / file.size) * 100));
      const remainingBytes = file.size - transfer.sentBytes;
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

      // Small yield to keep UI silky smooth
      if (chunkIndex % 8 === 0) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }

    if (!transfer.aborted) {
      const duration = (Date.now() - transfer.startTime) / 1000;
      this.onTransferComplete({
        fileId,
        direction: 'outgoing',
        name: transfer.name,
        size: transfer.size,
        duration,
        verified: true,
      });
      this.outgoingTransfers.delete(fileId);
    }
  }

  waitForBufferDrain() {
    return new Promise((resolve) => {
      const onLow = () => {
        this.dataChannel.removeEventListener('bufferedamountlow', onLow);
        resolve();
      };
      this.dataChannel.addEventListener('bufferedamountlow', onLow);
    });
  }

  cancelTransfer(fileId) {
    if (window.electronAPI) {
      window.electronAPI.cancelIncomingFile({ fileId }).catch(() => {});
    }

    const outTransfer = this.outgoingTransfers.get(fileId);
    if (outTransfer) {
      outTransfer.aborted = true;
      this.outgoingTransfers.delete(fileId);
      this.sendControlMessage({ type: 'file-cancel', fileId });
      this.onTransferCancel({ fileId, direction: 'outgoing' });
      return;
    }

    const inTransfer = this.incomingTransfers.get(fileId);
    if (inTransfer) {
      inTransfer.aborted = true;
      this.incomingTransfers.delete(fileId);
      this.sendControlMessage({ type: 'file-cancel', fileId });
      this.onTransferCancel({ fileId, direction: 'incoming' });
    }
  }

  handleIncomingCancel(fileId) {
    if (window.electronAPI) {
      window.electronAPI.cancelIncomingFile({ fileId }).catch(() => {});
    }

    const inTransfer = this.incomingTransfers.get(fileId);
    if (inTransfer) {
      inTransfer.aborted = true;
      this.incomingTransfers.delete(fileId);
      this.onTransferCancel({ fileId, direction: 'incoming' });
    }

    const outTransfer = this.outgoingTransfers.get(fileId);
    if (outTransfer) {
      outTransfer.aborted = true;
      this.outgoingTransfers.delete(fileId);
      this.onTransferCancel({ fileId, direction: 'outgoing' });
    }
  }

  sendControlMessage(msg) {
    if (this.controlChannel && this.controlChannel.readyState === 'open') {
      this.controlChannel.send(JSON.stringify(msg));
    }
  }

  generateFileId() {
    return 'f_' + Math.random().toString(36).substring(2, 10) + Date.now().toString(36);
  }

  close() {
    if (this.controlChannel) {
      this.controlChannel.close();
      this.controlChannel = null;
    }
    if (this.dataChannel) {
      this.dataChannel.close();
      this.dataChannel = null;
    }
    if (this.peerConnection) {
      this.peerConnection.close();
      this.peerConnection = null;
    }
    this.isConnected = false;
  }
}
