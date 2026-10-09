import { CryptoManager } from './crypto.js';
import { TransferEngine } from './transfer.js';
import { QRCodeGenerator } from './qrcode.js';
import { sounds } from './sounds.js';

class SimpleTransferApp {
  constructor() {
    this.crypto = new CryptoManager();
    this.transfer = new TransferEngine(this.crypto);

    this.peerId = 'p_' + Math.random().toString(36).substring(2, 9);
    this.roomCode = null;
    this.roomKey = null; // Secret salt from URL hash
    this.ws = null;
    this.isInitiator = false;
    this.connectedPeer = null;
    this.primaryIp = null;
    this.serverPort = null;
    this.networkUrl = null;

    this.initDOMElements();
    this.initTheme();
    this.initAudio();
    this.initEvents();
    this.initTransferCallbacks();
    this.fetchNetworkInfo();
    this.checkUrlForRoom();
  }

  initDOMElements() {
    // Rooms & Navigation
    this.welcomeSection = document.getElementById('welcomeSection');
    this.roomSection = document.getElementById('roomSection');
    this.createRoomBtn = document.getElementById('createRoomBtn');
    this.joinForm = document.getElementById('joinForm');
    this.roomInput = document.getElementById('roomInput');
    this.leaveRoomBtn = document.getElementById('leaveRoomBtn');

    // Room info bar
    this.roomCodeDisplay = document.getElementById('roomCodeDisplay');
    this.copyPinBtn = document.getElementById('copyPinBtn');
    this.copyLinkBtn = document.getElementById('copyLinkBtn');
    this.showQrBtn = document.getElementById('showQrBtn');
    this.securityBadgeBtn = document.getElementById('securityBadgeBtn');
    this.securityCodeText = document.getElementById('securityCodeText');
    this.deviceIpBtn = document.getElementById('deviceIpBtn');
    this.deviceIpText = document.getElementById('deviceIpText');

    // Peer & status
    this.peerStatusCard = document.getElementById('peerStatusCard');
    this.peerStatusDot = document.getElementById('peerStatusDot');
    this.peerStatusText = document.getElementById('peerStatusText');
    this.peerDeviceText = document.getElementById('peerDeviceText');

    // Drag and Drop
    this.dropZone = document.getElementById('dropZone');
    this.fileInput = document.getElementById('fileInput');
    this.selectFilesBtn = document.getElementById('selectFilesBtn');
    this.fullscreenDropOverlay = document.getElementById('fullscreenDropOverlay');

    // Queues
    this.outgoingList = document.getElementById('outgoingList');
    this.incomingList = document.getElementById('incomingList');
    this.emptyOutgoingMsg = document.getElementById('emptyOutgoingMsg');
    this.emptyIncomingMsg = document.getElementById('emptyIncomingMsg');

    // Modals
    this.qrModal = document.getElementById('qrModal');
    this.closeQrBtn = document.getElementById('closeQrBtn');
    this.qrContainer = document.getElementById('qrContainer');
    this.qrLinkInput = document.getElementById('qrLinkInput');

    this.securityModal = document.getElementById('securityModal');
    this.closeSecurityBtn = document.getElementById('closeSecurityBtn');
    this.securityNumberModal = document.getElementById('securityNumberModal');

    // Preferences
    this.themeToggleBtn = document.getElementById('themeToggleBtn');
    this.soundToggleBtn = document.getElementById('soundToggleBtn');
    this.autoDownloadCheckbox = document.getElementById('autoDownloadCheckbox');
    this.openFolderBtn = document.getElementById('openFolderBtn');

    // Toast container
    this.toastContainer = document.getElementById('toastContainer');
  }

  initTheme() {
    const saved = localStorage.getItem('theme-preference');
    if (saved) {
      document.documentElement.setAttribute('data-theme', saved);
    } else {
      const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      document.documentElement.setAttribute('data-theme', prefersDark ? 'dark' : 'light');
    }

    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
      if (!localStorage.getItem('theme-preference')) {
        document.documentElement.setAttribute('data-theme', e.matches ? 'dark' : 'light');
      }
    });

    this.themeToggleBtn.addEventListener('click', () => {
      const current = document.documentElement.getAttribute('data-theme') || 'dark';
      const next = current === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      localStorage.setItem('theme-preference', next);
      this.showToast(`Switched to ${next} theme`, 'info');
    });
  }

  initAudio() {
    this.updateSoundBtn();
    this.soundToggleBtn.addEventListener('click', () => {
      const isMuted = sounds.toggleMute();
      this.updateSoundBtn();
      this.showToast(isMuted ? 'Sound muted' : 'Sound enabled', 'info');
    });
  }

  updateSoundBtn() {
    this.soundToggleBtn.innerHTML = sounds.isMuted
      ? `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 5L6 9H2v6h4l5 4V5z"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>`
      : `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07"></path></svg>`;
  }

  getDeviceDescription() {
    const ua = navigator.userAgent;
    let os = 'Unknown OS';
    if (ua.includes('Win')) os = 'Windows';
    if (ua.includes('Mac')) os = 'macOS';
    if (ua.includes('Linux')) os = 'Linux';
    if (ua.includes('Android')) os = 'Android';
    if (ua.includes('iPhone') || ua.includes('iPad')) os = 'iOS';

    let browser = 'Browser';
    if (ua.includes('Chrome')) browser = 'Chrome';
    if (ua.includes('Firefox')) browser = 'Firefox';
    if (ua.includes('Safari') && !ua.includes('Chrome')) browser = 'Safari';
    if (ua.includes('Edg')) browser = 'Edge';

    return `${os} • ${browser}`;
  }

  initEvents() {
    // Room creation
    this.createRoomBtn.addEventListener('click', () => this.handleCreateRoom());

    // Room join
    this.joinForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const code = this.roomInput.value.trim();
      if (/^\d{6}$/.test(code)) {
        this.joinRoom(code);
      } else {
        this.showToast('Please enter a valid 6-digit room code', 'error');
      }
    });

    this.leaveRoomBtn.addEventListener('click', () => this.leaveRoom());

    // Copy 6-digit PIN
    if (this.copyPinBtn) {
      this.copyPinBtn.addEventListener('click', () => {
        if (this.roomCode) {
          navigator.clipboard.writeText(this.roomCode).then(() => {
            this.showToast(`PIN ${this.roomCode} copied to clipboard!`, 'success');
          }).catch(() => {
            prompt('Room PIN:', this.roomCode);
          });
        }
      });
    }

    // Copy link
    this.copyLinkBtn.addEventListener('click', () => {
      const url = this.getShareUrl();
      navigator.clipboard.writeText(url).then(() => {
        this.showToast('Share link copied to clipboard!', 'success');
      }).catch(() => {
        prompt('Copy room link:', url);
      });
    });

    // QR Code modal
    this.showQrBtn.addEventListener('click', () => this.openQrModal());
    this.closeQrBtn.addEventListener('click', () => (this.qrModal.hidden = true));
    this.qrModal.addEventListener('click', (e) => {
      if (e.target === this.qrModal) this.qrModal.hidden = true;
    });

    // Security Code modal
    this.securityBadgeBtn.addEventListener('click', () => (this.securityModal.hidden = false));
    this.closeSecurityBtn.addEventListener('click', () => (this.securityModal.hidden = true));
    this.securityModal.addEventListener('click', (e) => {
      if (e.target === this.securityModal) this.securityModal.hidden = true;
    });

    // File input selection
    this.selectFilesBtn.addEventListener('click', () => this.fileInput.click());
    this.dropZone.addEventListener('click', (e) => {
      if (e.target !== this.selectFilesBtn && !this.selectFilesBtn.contains(e.target)) {
        this.fileInput.click();
      }
    });

    this.fileInput.addEventListener('change', (e) => {
      const files = Array.from(e.target.files);
      if (files.length > 0) {
        this.handleFilesToSend(files);
      }
      this.fileInput.value = '';
    });

    // Drag and Drop (Zone & Window-wide)
    ['dragenter', 'dragover'].forEach((eventName) => {
      window.addEventListener(eventName, (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (this.transfer.isConnected) {
          this.fullscreenDropOverlay.classList.add('active');
        }
      });
    });

    ['dragleave', 'drop'].forEach((eventName) => {
      this.fullscreenDropOverlay.addEventListener(eventName, (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.fullscreenDropOverlay.classList.remove('active');
      });
    });

    window.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.fullscreenDropOverlay.classList.remove('active');
      if (!this.transfer.isConnected) {
        this.showToast('Connect with a peer first before sending files', 'warning');
        return;
      }
      if (e.dataTransfer?.files?.length) {
        this.handleFilesToSend(Array.from(e.dataTransfer.files));
      }
    });

    // Electron-specific integrations
    if (window.electronAPI && this.openFolderBtn) {
      this.openFolderBtn.style.display = 'inline-flex';
      this.openFolderBtn.addEventListener('click', () => {
        window.electronAPI.openDownloadsFolder();
      });

      window.electronAPI.onDiscoveredPeer((peer) => {
        if (this.welcomeSection && !this.welcomeSection.hidden) {
          this.showToast(`Found peer "${peer.hostname}" on your local network!`, 'info');
        }
      });
    }

    // Dynamic Device IP click to copy
    if (this.deviceIpBtn) {
      this.deviceIpBtn.addEventListener('click', () => {
        const urlToCopy = this.networkUrl || (this.primaryIp ? `http://${this.primaryIp}:${this.serverPort || '3000'}` : window.location.origin);
        navigator.clipboard.writeText(urlToCopy).then(() => {
          this.showToast(`Copied LAN access link: ${urlToCopy}`, 'success');
        }).catch(() => {
          this.showToast(`LAN address: ${urlToCopy}`, 'info');
        });
      });
    }
  }

  initTransferCallbacks() {
    this.transfer.onSignal = (signalData) => {
      this.sendWsMessage({
        type: 'signal',
        data: signalData,
      });
    };

    this.transfer.onConnectionStateChange = (state) => {
      this.updatePeerStatusUI(state);
    };

    this.transfer.onTransferStart = (item) => {
      this.renderTransferCard(item);
      if (item.direction === 'outgoing') {
        sounds.playSend();
      }
    };

    this.transfer.onTransferProgress = (progress) => {
      this.updateTransferProgress(progress);
    };

    this.transfer.onTransferComplete = (result) => {
      this.handleTransferComplete(result);
      sounds.playSuccess();
    };

    this.transfer.onTransferError = (err) => {
      this.showToast(err.error || 'Transfer encountered an error', 'error');
    };

    this.transfer.onTransferCancel = ({ fileId, direction }) => {
      const card = document.getElementById(`transfer-${fileId}`);
      if (card) {
        card.querySelector('.status-text').textContent = 'Cancelled';
        card.classList.add('cancelled');
      }
      this.showToast('Transfer cancelled', 'info');
    };
  }

  async checkUrlForRoom() {
    const hash = window.location.hash.substring(1);
    if (!hash) return;

    const params = new URLSearchParams(hash);
    const room = params.get('room');
    const key = params.get('key');

    if (room && /^\d{6}$/.test(room)) {
      this.roomKey = key || '';
      await this.joinRoom(room);
    }
  }

  async handleCreateRoom() {
    try {
      this.createRoomBtn.disabled = true;
      this.createRoomBtn.textContent = 'Generating Room...';

      const res = await fetch('/api/create-room');
      const data = await res.json();
      if (!data.success) throw new Error('Could not create room');

      // Generate random 128-bit key for zero-knowledge hash
      const randomKeyBytes = window.crypto.getRandomValues(new Uint8Array(16));
      this.roomKey = Array.from(randomKeyBytes).map(b => b.toString(16).padStart(2, '0')).join('');

      await this.joinRoom(data.roomCode, true);
    } catch (err) {
      this.showToast('Failed to create room: ' + err.message, 'error');
    } finally {
      this.createRoomBtn.disabled = false;
      this.createRoomBtn.textContent = 'Create Transfer Room';
    }
  }

  async joinRoom(code, isCreator = false) {
    this.roomCode = code;
    this.isInitiator = isCreator;

    // Update URL hash with room and key
    const hashParams = new URLSearchParams();
    hashParams.set('room', code);
    if (this.roomKey) {
      hashParams.set('key', this.roomKey);
    }
    window.history.replaceState(null, '', '#' + hashParams.toString());

    // Switch view
    this.welcomeSection.hidden = true;
    this.roomSection.hidden = false;
    this.roomCodeDisplay.textContent = `${code.slice(0, 3)} ${code.slice(3)}`;

    // Init crypto keypair
    await this.crypto.init();

    // Connect WebSocket
    this.connectWebSocket();
  }

  leaveRoom() {
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.transfer.close();
    this.roomCode = null;
    this.roomKey = null;
    this.connectedPeer = null;

    window.history.replaceState(null, '', window.location.pathname);

    this.welcomeSection.hidden = false;
    this.roomSection.hidden = true;
    this.outgoingList.innerHTML = '';
    this.incomingList.innerHTML = '';
    this.emptyOutgoingMsg.hidden = false;
    this.emptyIncomingMsg.hidden = false;

    this.updatePeerStatusUI('idle');
  }

  connectWebSocket() {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws`;

    this.ws = new WebSocket(wsUrl);

    this.ws.onopen = () => {
      this.sendWsMessage({
        type: 'join-room',
        roomCode: this.roomCode,
        peerId: this.peerId,
        info: {
          device: this.getDeviceDescription(),
        },
      });
    };

    this.ws.onmessage = async (event) => {
      try {
        const msg = JSON.parse(event.data);
        await this.handleWsMessage(msg);
      } catch (err) {
        console.error('Error handling WebSocket message:', err);
      }
    };

    this.ws.onclose = () => {
      if (this.roomCode) {
        this.updatePeerStatusUI('disconnected');
      }
    };

    this.ws.onerror = (err) => {
      console.error('WebSocket error:', err);
      this.showToast('Signaling server connection error', 'error');
    };
  }

  async handleWsMessage(msg) {
    switch (msg.type) {
      case 'joined-room': {
        this.isInitiator = msg.isInitiator;
        if (msg.otherPeers && msg.otherPeers.length > 0) {
          // A peer is already waiting
          this.connectedPeer = msg.otherPeers[0];
          this.transfer.initPeerConnection(false);
          await this.exchangePublicKey();
          sounds.playJoin();
        } else {
          // Waiting for a peer
          this.updatePeerStatusUI('waiting');
          this.transfer.initPeerConnection(true);
        }
        break;
      }

      case 'peer-joined': {
        this.connectedPeer = { id: msg.peerId, info: msg.info };
        sounds.playJoin();
        this.showToast(`Peer joined: ${msg.info?.device || 'New device'}`, 'info');
        this.updatePeerStatusUI('negotiating');

        // Initiator sends public key first
        await this.exchangePublicKey();
        break;
      }

      case 'peer-left': {
        this.showToast('Peer disconnected', 'warning');
        this.connectedPeer = null;
        this.transfer.close();
        this.updatePeerStatusUI('waiting');
        break;
      }

      case 'room-full': {
        this.showToast('Room is full (maximum 2 devices)', 'error');
        this.leaveRoom();
        break;
      }

      case 'signal': {
        await this.handleSignalingData(msg.data);
        break;
      }
    }
  }

  async exchangePublicKey() {
    const myPubKeyBase64 = await this.crypto.getPublicKeyBase64();
    this.sendWsMessage({
      type: 'signal',
      data: {
        type: 'public-key',
        key: myPubKeyBase64,
      },
    });
  }

  async handleSignalingData(data) {
    if (data.type === 'public-key') {
      // Derive shared AES-256-GCM key from peer's ECDH public key
      this.fingerprint = await this.crypto.establishSharedKey(data.key, this.roomKey || this.roomCode);
      this.securityCodeText.textContent = this.fingerprint;
      this.securityNumberModal.textContent = this.fingerprint;

      // If we haven't sent our public key yet, reply with it
      if (!this.isInitiator) {
        await this.exchangePublicKey();
      }

      // If we are initiator, we can now create the WebRTC offer
      if (this.isInitiator) {
        const offer = await this.transfer.createOffer();
        this.sendWsMessage({
          type: 'signal',
          data: { type: 'offer', offer },
        });
      }
    } else if (data.type === 'offer') {
      const answer = await this.transfer.handleOffer(data.offer);
      this.sendWsMessage({
        type: 'signal',
        data: { type: 'answer', answer },
      });
    } else if (data.type === 'answer') {
      await this.transfer.handleAnswer(data.answer);
    } else if (data.type === 'candidate') {
      await this.transfer.addIceCandidate(data.candidate);
    }
  }

  sendWsMessage(msg) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  updatePeerStatusUI(state) {
    switch (state) {
      case 'idle':
        this.peerStatusDot.className = 'status-dot';
        this.peerStatusText.textContent = 'Disconnected';
        this.peerDeviceText.textContent = '';
        this.dropZone.classList.add('disabled');
        break;

      case 'waiting':
        this.peerStatusDot.className = 'status-dot pulse-waiting';
        this.peerStatusText.textContent = 'Waiting for peer to join...';
        this.peerDeviceText.textContent = 'Share the 6-digit code or link';
        this.dropZone.classList.add('disabled');
        break;

      case 'negotiating':
        this.peerStatusDot.className = 'status-dot pulse-connecting';
        this.peerStatusText.textContent = 'Establishing secure P2P channel...';
        this.peerDeviceText.textContent = 'ECDH Key Agreement & DTLS Handshake';
        this.dropZone.classList.add('disabled');
        break;

      case 'ready':
      case 'connected':
        this.peerStatusDot.className = 'status-dot connected';
        this.peerStatusText.textContent = 'Connected (Encrypted P2P Active)';
        this.peerDeviceText.textContent = this.connectedPeer?.info?.device
          ? `Peer: ${this.connectedPeer.info.device}`
          : 'Peer connected';
        this.dropZone.classList.remove('disabled');
        this.showToast('Secure P2P tunnel established!', 'success');
        break;

      case 'disconnected':
      case 'failed':
      case 'closed':
        this.peerStatusDot.className = 'status-dot disconnected';
        this.peerStatusText.textContent = 'Peer disconnected';
        this.peerDeviceText.textContent = 'Waiting for reconnection...';
        this.dropZone.classList.add('disabled');
        break;
    }
  }

  async handleFilesToSend(files) {
    if (!this.transfer.isConnected) {
      this.showToast('Cannot send: Not connected to a peer', 'error');
      return;
    }

    for (const file of files) {
      try {
        await this.transfer.sendFile(file);
      } catch (err) {
        this.showToast(`Failed to send ${file.name}: ${err.message}`, 'error');
      }
    }
  }

  renderTransferCard(item) {
    const isOut = item.direction === 'outgoing';
    const container = isOut ? this.outgoingList : this.incomingList;
    const emptyMsg = isOut ? this.emptyOutgoingMsg : this.emptyIncomingMsg;
    emptyMsg.hidden = true;

    const formattedSize = this.formatBytes(item.size);

    const card = document.createElement('div');
    card.id = `transfer-${item.fileId}`;
    card.className = 'transfer-card';
    card.innerHTML = `
      <div class="card-icon">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          ${isOut ? '<path d="M12 19V5M5 12l7-7 7 7"/>' : '<path d="M12 5v14M19 12l-7 7-7-7"/>'}
        </svg>
      </div>
      <div class="card-content">
        <div class="card-header-row">
          <div class="card-title-col">
            <span class="file-name" title="${item.name}">${this.truncateMiddle(item.name, 26)}</span>
            <span class="file-size">${formattedSize}</span>
          </div>
          <div class="card-actions-col">
            <span class="transfer-percent">0%</span>
            <button class="btn-cancel" title="Cancel Transfer" aria-label="Cancel">✕</button>
          </div>
        </div>
        <div class="progress-bar-track">
          <div class="progress-bar-fill" style="width: 0%"></div>
        </div>
        <div class="card-footer-row">
          <span class="status-text">${isOut ? 'Encrypting & Sending...' : 'Receiving & Decrypting...'}</span>
          <span class="speed-eta-text">Calculating speed...</span>
        </div>
      </div>
    `;

    card.querySelector('.btn-cancel').addEventListener('click', () => {
      this.transfer.cancelTransfer(item.fileId);
    });

    container.prepend(card);
  }

  updateTransferProgress({ fileId, loaded, total, percent, speed, eta }) {
    const card = document.getElementById(`transfer-${fileId}`);
    if (!card) return;

    card.querySelector('.progress-bar-fill').style.width = `${percent}%`;
    card.querySelector('.transfer-percent').textContent = `${percent}%`;

    const speedFormatted = this.formatSpeed(speed);
    const etaFormatted = eta > 0 ? `${eta}s left` : '';
    card.querySelector('.speed-eta-text').textContent = `${speedFormatted} ${etaFormatted ? '• ' + etaFormatted : ''}`;
  }

  handleTransferComplete(result) {
    const card = document.getElementById(`transfer-${result.fileId}`);
    if (!card) return;

    const fill = card.querySelector('.progress-bar-fill');
    fill.style.width = '100%';
    fill.classList.add('complete');

    card.querySelector('.transfer-percent').textContent = '100%';
    const durationText = result.duration ? ` in ${result.duration.toFixed(1)}s` : '';

    if (result.direction === 'outgoing') {
      card.querySelector('.status-text').innerHTML = `
        <span class="badge-success">✓ Sent & Encrypted${durationText}</span>
      `;
      card.querySelector('.speed-eta-text').textContent = 'Verified via AES-256-GCM';
      card.querySelector('.btn-cancel').remove();
      if (window.electronAPI && result.savedPath) {
        card.querySelector('.status-text').innerHTML = `
          <span class="badge-success">✓ Saved directly to disk${durationText}</span>
        `;
        card.querySelector('.speed-eta-text').textContent = 'Streamed directly • Verified SHA-256';

        const actionsCol = card.querySelector('.card-actions-col');
        actionsCol.innerHTML = `
          <button class="btn-download btn-show-folder" title="Open file in folder">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
            Show in Folder
          </button>
        `;

        actionsCol.querySelector('.btn-show-folder').addEventListener('click', () => {
          window.electronAPI.showItemInFolder(result.savedPath);
        });

        this.showToast(`Saved to Downloads: ${result.name}`, 'success');
      } else {
        card.querySelector('.status-text').innerHTML = `
          <span class="badge-success">✓ Verified SHA-256${durationText}</span>
        `;
        card.querySelector('.speed-eta-text').textContent = 'Decrypted & Integrity Intact';

        const actionsCol = card.querySelector('.card-actions-col');
        actionsCol.innerHTML = `
          <a class="btn-download" href="${result.url}" download="${result.name}" title="Save file">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
            Download
          </a>
        `;

        // Auto-download if checkbox is checked
        if (this.autoDownloadCheckbox?.checked) {
          const autoLink = document.createElement('a');
          autoLink.href = result.url;
          autoLink.download = result.name;
          document.body.appendChild(autoLink);
          autoLink.click();
          autoLink.remove();
        }

        this.showToast(`Received: ${result.name}`, 'success');
      }
    }
  }

  async fetchNetworkInfo() {
    try {
      if (window.electronAPI) {
        const info = await window.electronAPI.getServerInfo();
        this.primaryIp = info.primaryIp;
        this.serverPort = info.port;
        this.networkUrl = info.networkUrl;
      } else {
        const res = await fetch('/api/network-info');
        const data = await res.json();
        if (data.success) {
          this.primaryIp = data.primaryIp;
          this.serverPort = data.port;
          this.networkUrl = data.networkUrl;
        }
      }

      if (this.deviceIpText && this.primaryIp) {
        const portStr = (this.serverPort && this.serverPort !== 80) ? `:${this.serverPort}` : '';
        this.deviceIpText.textContent = `LAN: ${this.primaryIp}${portStr}`;
        if (this.deviceIpBtn) {
          this.deviceIpBtn.title = `Device dynamic IP is ${this.primaryIp}. Click to copy LAN access URL.`;
        }
      }
    } catch (err) {
      console.warn('Could not determine dynamic device IP:', err);
      if (this.deviceIpText) {
        this.deviceIpText.textContent = window.location.host;
      }
    }
  }

  openQrModal() {
    const url = this.getShareUrl();
    this.qrContainer.innerHTML = QRCodeGenerator.generateSVG(url, 220);
    this.qrLinkInput.value = url;
    this.qrModal.hidden = false;
  }

  getShareUrl() {
    let host = window.location.host;
    // When running locally / in Electron, substitute the dynamically detected IP of this device
    if (this.primaryIp && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')) {
      const port = this.serverPort || window.location.port || '3000';
      host = `${this.primaryIp}:${port}`;
    }

    const protocol = window.location.protocol;
    const baseUrl = `${protocol}//${host}`;
    const params = new URLSearchParams();
    params.set('room', this.roomCode);
    if (this.roomKey) {
      params.set('key', this.roomKey);
    }
    return `${baseUrl}/#${params.toString()}`;
  }

  showToast(message, type = 'info') {
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.textContent = message;

    this.toastContainer.appendChild(toast);
    setTimeout(() => {
      toast.classList.add('visible');
    }, 10);

    setTimeout(() => {
      toast.classList.remove('visible');
      setTimeout(() => toast.remove(), 300);
    }, 3500);
  }

  formatBytes(bytes) {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
  }

  formatSpeed(bytesPerSec) {
    if (!bytesPerSec || bytesPerSec <= 0) return '0 KB/s';
    if (bytesPerSec < 1024 * 1024) {
      return (bytesPerSec / 1024).toFixed(1) + ' KB/s';
    }
    return (bytesPerSec / (1024 * 1024)).toFixed(1) + ' MB/s';
  }

  truncateMiddle(str, maxLen = 24) {
    if (str.length <= maxLen) return str;
    const half = Math.floor((maxLen - 3) / 2);
    return str.substring(0, half) + '...' + str.substring(str.length - half);
  }
}

// Instantiate once DOM loads
window.addEventListener('DOMContentLoaded', () => {
  new SimpleTransferApp();
});
