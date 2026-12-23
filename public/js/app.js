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

import { CryptoManager, isCryptoAvailable, randomHex } from './crypto.js';
import { DEFAULT_INTERNET_ICE_SERVERS, TransferEngine } from './transfer.js';
import { renderQrToSvgElement } from './qrcode.js';
import { sounds } from './sounds.js';

const SETTINGS_KEY = 'simpletransfer-settings-v2';
const ROOM_CODE_RE = /^\d{6}$/;

function createSvgIcon(paths, size = 17) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  for (const spec of paths) {
    const el = document.createElementNS(ns, spec.tag);
    for (const [k, v] of Object.entries(spec.attrs)) {
      el.setAttribute(k, String(v));
    }
    svg.appendChild(el);
  }
  return svg;
}

function parseIceServersInput(rawText) {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return [];

  if (trimmed.startsWith('[')) {
    const parsed = JSON.parse(trimmed);
    if (!Array.isArray(parsed)) {
      throw new Error('ICE server JSON must be an array');
    }
    return parsed.filter((entry) => entry && typeof entry === 'object' && entry.urls);
  }

  return trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((url) => ({ urls: url }));
}

function formatIceServersForTextarea(iceServers) {
  if (!Array.isArray(iceServers) || iceServers.length === 0) return '';
  const hasCredentials = iceServers.some((s) => s.username || s.credential || Array.isArray(s.urls));
  if (hasCredentials) {
    return JSON.stringify(iceServers, null, 2);
  }
  return iceServers.map((s) => s.urls).filter(Boolean).join('\n');
}

function validateSignalingOrigin(rawUrl) {
  const parsed = new URL(rawUrl.trim());
  const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocal)) {
    throw new Error('Remote signaling server must use https:// (or http://localhost)');
  }
  return parsed.origin;
}

function parseJoinInput(rawInput) {
  const cleaned = String(rawInput || '').trim();
  const digitsOnly = cleaned.replace(/\s+/g, '');
  if (ROOM_CODE_RE.test(digitsOnly)) {
    return { roomCode: digitsOnly, origin: null, certFingerprint: null };
  }

  try {
    const parsed = new URL(cleaned);
    const hash = parsed.hash.startsWith('#') ? parsed.hash.slice(1) : parsed.hash;
    const hashParams = new URLSearchParams(hash);
    const roomCode = (hashParams.get('room') || parsed.searchParams.get('room') || '').trim();
    const certFingerprint = (hashParams.get('fp') || '').trim() || null;

    if (!ROOM_CODE_RE.test(roomCode)) {
      return null;
    }

    const origin = validateSignalingOrigin(parsed.origin);
    return { roomCode, origin, certFingerprint };
  } catch {
    return null;
  }
}

class SimpleTransferApp {
  constructor() {
    this.isElectron = Boolean(window.electronAPI?.isElectron);
    this.crypto = new CryptoManager();
    this.transfer = new TransferEngine(this.crypto);

    this.peerId = `p_${randomHex(8)}`;
    this.roomCode = null;
    this.activeOrigin = null;
    this.activeTargetPeer = null; // Selected discovered LAN peer
    this.ws = null;
    this.isInitiator = false;
    this.sentPublicKey = false;
    this.establishedKey = false;
    this.connectedPeer = null;

    this.localServerInfo = null;
    this.createdBlobUrls = new Set();
    this.settings = this.loadSettings();

    this.initDOMElements();
    this.checkSecureContext();
    this.initTheme();
    this.initAudio();
    this.initEvents();
    this.initTransferCallbacks();
    this.applySettingsToUI();
    this.bootstrapEnvironment();
  }

  loadSettings() {
    const defaults = {
      mode: this.isElectron ? 'local' : 'remote',
      remoteUrl: this.isElectron ? '' : window.location.origin,
      iceServers: DEFAULT_INTERNET_ICE_SERVERS,
      autoAccept: false,
    };

    try {
      const stored = JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null');
      if (!stored || typeof stored !== 'object') return defaults;
      return {
        mode: this.isElectron && stored.mode === 'remote' ? 'remote' : defaults.mode,
        remoteUrl: typeof stored.remoteUrl === 'string' ? stored.remoteUrl : defaults.remoteUrl,
        iceServers: Array.isArray(stored.iceServers) ? stored.iceServers : defaults.iceServers,
        autoAccept: Boolean(stored.autoAccept),
      };
    } catch {
      return defaults;
    }
  }

  saveSettings() {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings));
    } catch {
      // Ignore storage quota errors
    }
  }

  initDOMElements() {
    this.insecureContextBanner = document.getElementById('insecureContextBanner');

    this.modeBtn = document.getElementById('modeBtn');
    this.modeBtnText = document.getElementById('modeBtnText');
    this.settingsBtn = document.getElementById('settingsBtn');
    this.soundToggleBtn = document.getElementById('soundToggleBtn');
    this.themeToggleBtn = document.getElementById('themeToggleBtn');

    this.welcomeSection = document.getElementById('welcomeSection');
    this.roomSection = document.getElementById('roomSection');
    this.activeServerHint = document.getElementById('activeServerHint');
    this.createRoomBtn = document.getElementById('createRoomBtn');
    this.createRoomLabel = document.getElementById('createRoomLabel');
    this.joinForm = document.getElementById('joinForm');
    this.roomInput = document.getElementById('roomInput');
    this.selectedTargetBanner = document.getElementById('selectedTargetBanner');
    this.selectedTargetText = document.getElementById('selectedTargetText');
    this.clearTargetBtn = document.getElementById('clearTargetBtn');

    this.nearbySection = document.getElementById('nearbySection');
    this.nearbyList = document.getElementById('nearbyList');

    this.roomCodeDisplay = document.getElementById('roomCodeDisplay');
    this.roomOriginDisplay = document.getElementById('roomOriginDisplay');
    this.copyPinBtn = document.getElementById('copyPinBtn');
    this.copyLinkBtn = document.getElementById('copyLinkBtn');
    this.showQrBtn = document.getElementById('showQrBtn');
    this.verifyKeyBtn = document.getElementById('verifyKeyBtn');
    this.securityCodeText = document.getElementById('securityCodeText');
    this.leaveRoomBtn = document.getElementById('leaveRoomBtn');

    this.peerStatusDot = document.getElementById('peerStatusDot');
    this.peerStatusText = document.getElementById('peerStatusText');
    this.peerDeviceText = document.getElementById('peerDeviceText');
    this.autoAcceptCheckbox = document.getElementById('autoAcceptCheckbox');

    this.downloadDirBar = document.getElementById('downloadDirBar');
    this.downloadDirText = document.getElementById('downloadDirText');
    this.changeFolderBtn = document.getElementById('changeFolderBtn');
    this.openFolderBtn = document.getElementById('openFolderBtn');

    this.dropZone = document.getElementById('dropZone');
    this.fileInput = document.getElementById('fileInput');
    this.selectFilesBtn = document.getElementById('selectFilesBtn');
    this.fullscreenDropOverlay = document.getElementById('fullscreenDropOverlay');

    this.outgoingList = document.getElementById('outgoingList');
    this.incomingList = document.getElementById('incomingList');
    this.outgoingCount = document.getElementById('outgoingCount');
    this.incomingCount = document.getElementById('incomingCount');
    this.emptyOutgoingMsg = document.getElementById('emptyOutgoingMsg');
    this.emptyIncomingMsg = document.getElementById('emptyIncomingMsg');

    this.qrModal = document.getElementById('qrModal');
    this.closeQrBtn = document.getElementById('closeQrBtn');
    this.qrContainer = document.getElementById('qrContainer');
    this.qrLinkInput = document.getElementById('qrLinkInput');
    this.qrCopyBtn = document.getElementById('qrCopyBtn');
    this.qrTlsNote = document.getElementById('qrTlsNote');

    this.securityModal = document.getElementById('securityModal');
    this.closeSecurityBtn = document.getElementById('closeSecurityBtn');
    this.securityNumberModal = document.getElementById('securityNumberModal');

    this.settingsModal = document.getElementById('settingsModal');
    this.closeSettingsBtn = document.getElementById('closeSettingsBtn');
    this.settingsForm = document.getElementById('settingsForm');
    this.modeFieldGroup = document.getElementById('modeFieldGroup');
    this.modeLocalRadio = document.getElementById('modeLocalRadio');
    this.modeRemoteRadio = document.getElementById('modeRemoteRadio');
    this.remoteSettingsGroup = document.getElementById('remoteSettingsGroup');
    this.remoteUrlInput = document.getElementById('remoteUrlInput');
    this.iceSettingsGroup = document.getElementById('iceSettingsGroup');
    this.iceServersInput = document.getElementById('iceServersInput');
    this.electronFolderGroup = document.getElementById('electronFolderGroup');
    this.settingsFolderPath = document.getElementById('settingsFolderPath');
    this.settingsChangeFolderBtn = document.getElementById('settingsChangeFolderBtn');
    this.settingsOpenFolderBtn = document.getElementById('settingsOpenFolderBtn');
    this.resetSettingsBtn = document.getElementById('resetSettingsBtn');

    this.toastContainer = document.getElementById('toastContainer');
  }

  checkSecureContext() {
    if (!isCryptoAvailable()) {
      this.insecureContextBanner.hidden = false;
      this.createRoomBtn.disabled = true;
    }
  }

  initTheme() {
    this.renderThemeIcon();
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    media.addEventListener('change', (e) => {
      if (!localStorage.getItem('theme-preference')) {
        document.documentElement.setAttribute('data-theme', e.matches ? 'dark' : 'light');
        this.renderThemeIcon();
      }
    });

    this.themeToggleBtn.addEventListener('click', () => {
      const current = document.documentElement.getAttribute('data-theme') || 'dark';
      const next = current === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      localStorage.setItem('theme-preference', next);
      this.renderThemeIcon();
    });
  }

  renderThemeIcon() {
    const isDark = (document.documentElement.getAttribute('data-theme') || 'dark') === 'dark';
    this.themeToggleBtn.replaceChildren(
      isDark
        ? createSvgIcon([
            { tag: 'circle', attrs: { cx: 12, cy: 12, r: 5 } },
            { tag: 'line', attrs: { x1: 12, y1: 1, x2: 12, y2: 3 } },
            { tag: 'line', attrs: { x1: 12, y1: 21, x2: 12, y2: 23 } },
            { tag: 'line', attrs: { x1: 4.22, y1: 4.22, x2: 5.64, y2: 5.64 } },
            { tag: 'line', attrs: { x1: 18.36, y1: 18.36, x2: 19.78, y2: 19.78 } },
            { tag: 'line', attrs: { x1: 1, y1: 12, x2: 3, y2: 12 } },
            { tag: 'line', attrs: { x1: 21, y1: 12, x2: 23, y2: 12 } },
            { tag: 'line', attrs: { x1: 4.22, y1: 19.78, x2: 5.64, y2: 18.36 } },
            { tag: 'line', attrs: { x1: 18.36, y1: 5.64, x2: 19.78, y2: 4.22 } },
          ])
        : createSvgIcon([
            { tag: 'path', attrs: { d: 'M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z' } },
          ])
    );
  }

  initAudio() {
    this.renderSoundIcon();
    this.soundToggleBtn.addEventListener('click', () => {
      const muted = sounds.toggleMute();
      this.renderSoundIcon();
      this.showToast(muted ? 'Sound muted' : 'Sound enabled', 'info');
    });
  }

  renderSoundIcon() {
    this.soundToggleBtn.replaceChildren(
      sounds.isMuted
        ? createSvgIcon([
            { tag: 'polygon', attrs: { points: '11 5 6 9 2 9 2 15 6 15 11 19 11 5' } },
            { tag: 'line', attrs: { x1: 23, y1: 9, x2: 17, y2: 15 } },
            { tag: 'line', attrs: { x1: 17, y1: 9, x2: 23, y2: 15 } },
          ])
        : createSvgIcon([
            { tag: 'polygon', attrs: { points: '11 5 6 9 2 9 2 15 6 15 11 19 11 5' } },
            { tag: 'path', attrs: { d: 'M19.07 4.93a10 10 0 0 1 0 14.14' } },
            { tag: 'path', attrs: { d: 'M15.54 8.46a5 5 0 0 1 0 7.07' } },
          ])
    );
  }

  getDeviceDescription() {
    if (this.isElectron) {
      const platform = navigator.platform || '';
      if (/mac/i.test(platform)) return 'macOS Desktop';
      if (/win/i.test(platform)) return 'Windows Desktop';
      if (/linux/i.test(platform)) return 'Linux Desktop';
      return 'Desktop App';
    }

    const ua = navigator.userAgent;
    let os = 'Browser';
    if (/iPhone|iPad|iPod/i.test(ua)) os = 'iOS';
    else if (/Android/i.test(ua)) os = 'Android';
    else if (/Windows/i.test(ua)) os = 'Windows';
    else if (/Mac OS X/i.test(ua)) os = 'macOS';
    else if (/Linux/i.test(ua)) os = 'Linux';

    let browser = 'Web';
    if (/Edg\//i.test(ua)) browser = 'Edge';
    else if (/Firefox\//i.test(ua)) browser = 'Firefox';
    else if (/Chrome\//i.test(ua) || /CriOS\//i.test(ua)) browser = 'Chrome';
    else if (/Safari\//i.test(ua)) browser = 'Safari';

    return `${os} (${browser})`;
  }

  async bootstrapEnvironment() {
    if (this.isElectron) {
      try {
        this.localServerInfo = await window.electronAPI.getServerInfo();
        this.updateDownloadFolderUI(this.localServerInfo.downloadDir);
        const peers = await window.electronAPI.getDiscoveredPeers();
        this.renderNearbyPeers(peers);
        window.electronAPI.onDiscoveredPeers((list) => this.renderNearbyPeers(list));
      } catch (err) {
        console.warn('Could not load desktop server info:', err);
      }
      this.applySettingsToUI();
      return;
    }

    // Browser client checks whether the page was opened from a local server
    try {
      const res = await fetch('/api/network-info');
      if (res.ok) {
        const data = await res.json();
        if (data.success) {
          this.localServerInfo = data;
        }
      }
    } catch {
      // Remote relay intentionally returns 404 for /api/network-info
    }

    this.applySettingsToUI();
    await this.checkUrlForRoom();
  }

  updateDownloadFolderUI(dirPath) {
    if (!this.isElectron || !dirPath) return;
    this.downloadDirBar.hidden = false;
    this.electronFolderGroup.hidden = false;
    this.downloadDirText.textContent = dirPath;
    this.downloadDirText.title = dirPath;
    this.settingsFolderPath.value = dirPath;
  }

  applySettingsToUI() {
    this.autoAcceptCheckbox.checked = this.settings.autoAccept;
    this.transfer.setAutoAccept(this.settings.autoAccept);

    if (!this.isElectron) {
      this.modeFieldGroup.hidden = true;
      this.remoteSettingsGroup.hidden = true;
      this.modeBtnText.textContent = window.location.host;
      this.activeServerHint.textContent = `Connected to ${window.location.origin}.`;
      this.transfer.setIceServers(this.isLocalHostOrigin(window.location.origin) ? [] : this.settings.iceServers);
      return;
    }

    if (this.settings.mode === 'remote') {
      this.modeBtnText.textContent = 'Remote Server';
      if (this.settings.remoteUrl) {
        this.activeServerHint.textContent = `Internet relay: ${this.settings.remoteUrl}`;
      } else {
        this.activeServerHint.textContent = 'Configure a remote HTTPS signaling URL in Settings to share over the internet.';
      }
      this.transfer.setIceServers(this.settings.iceServers);
    } else {
      this.modeBtnText.textContent = 'Local LAN';
      const lanUrl = this.localServerInfo?.networkUrl || window.location.origin;
      this.activeServerHint.textContent = `Local network (${lanUrl}). Offline LAN mode with zero external requests.`;
      this.transfer.setIceServers([]);
    }
  }

  isLocalHostOrigin(origin) {
    try {
      const { hostname } = new URL(origin);
      return (
        hostname === 'localhost' ||
        hostname === '127.0.0.1' ||
        hostname.startsWith('192.168.') ||
        hostname.startsWith('10.') ||
        /^172\.(1[6-9]|2\d|3[01])\./.test(hostname)
      );
    } catch {
      return false;
    }
  }

  initEvents() {
    this.createRoomBtn.addEventListener('click', () => this.handleCreateRoom());

    this.joinForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      await this.handleJoinSubmit();
    });

    this.clearTargetBtn.addEventListener('click', () => {
      this.activeTargetPeer = null;
      this.selectedTargetBanner.hidden = true;
    });

    this.leaveRoomBtn.addEventListener('click', () => this.leaveRoom());

    this.copyPinBtn.addEventListener('click', () => {
      if (this.roomCode) {
        this.copyToClipboard(this.roomCode, `Copied PIN ${this.roomCode}`);
      }
    });

    this.copyLinkBtn.addEventListener('click', () => {
      this.copyToClipboard(this.getShareUrl(), 'Share link copied');
    });

    this.qrCopyBtn.addEventListener('click', () => {
      this.copyToClipboard(this.qrLinkInput.value, 'Share link copied');
    });

    this.showQrBtn.addEventListener('click', () => this.openQrModal());
    this.closeQrBtn.addEventListener('click', () => (this.qrModal.hidden = true));
    this.qrModal.addEventListener('click', (e) => {
      if (e.target === this.qrModal) this.qrModal.hidden = true;
    });

    this.verifyKeyBtn.addEventListener('click', () => (this.securityModal.hidden = false));
    this.closeSecurityBtn.addEventListener('click', () => (this.securityModal.hidden = true));
    this.securityModal.addEventListener('click', (e) => {
      if (e.target === this.securityModal) this.securityModal.hidden = true;
    });

    const openSettings = () => this.openSettingsModal();
    this.modeBtn.addEventListener('click', openSettings);
    this.settingsBtn.addEventListener('click', openSettings);
    this.closeSettingsBtn.addEventListener('click', () => (this.settingsModal.hidden = true));
    this.settingsModal.addEventListener('click', (e) => {
      if (e.target === this.settingsModal) this.settingsModal.hidden = true;
    });

    this.modeLocalRadio.addEventListener('change', () => this.syncSettingsModalVisibility());
    this.modeRemoteRadio.addEventListener('change', () => this.syncSettingsModalVisibility());

    this.settingsForm.addEventListener('submit', (e) => {
      e.preventDefault();
      this.handleSaveSettings();
    });

    this.resetSettingsBtn.addEventListener('click', () => {
      this.settings.mode = this.isElectron ? 'local' : 'remote';
      this.settings.remoteUrl = this.isElectron ? '' : window.location.origin;
      this.settings.iceServers = DEFAULT_INTERNET_ICE_SERVERS;
      this.saveSettings();
      this.applySettingsToUI();
      this.openSettingsModal();
      this.showToast('Settings reset to defaults', 'info');
    });

    this.autoAcceptCheckbox.addEventListener('change', () => {
      this.settings.autoAccept = this.autoAcceptCheckbox.checked;
      this.transfer.setAutoAccept(this.settings.autoAccept);
      this.saveSettings();
    });

    if (this.isElectron) {
      const pickFolder = async () => {
        const nextDir = await window.electronAPI.selectDownloadFolder();
        this.updateDownloadFolderUI(nextDir);
      };
      const openFolder = () => window.electronAPI.openDownloadsFolder();

      this.changeFolderBtn.addEventListener('click', pickFolder);
      this.openFolderBtn.addEventListener('click', openFolder);
      this.settingsChangeFolderBtn.addEventListener('click', pickFolder);
      this.settingsOpenFolderBtn.addEventListener('click', openFolder);
    }

    this.selectFilesBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!this.dropZone.classList.contains('disabled')) {
        this.fileInput.click();
      }
    });

    this.dropZone.addEventListener('click', () => {
      if (!this.dropZone.classList.contains('disabled')) {
        this.fileInput.click();
      }
    });

    this.dropZone.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && !this.dropZone.classList.contains('disabled')) {
        e.preventDefault();
        this.fileInput.click();
      }
    });

    this.fileInput.addEventListener('change', (e) => {
      const files = Array.from(e.target.files || []);
      if (files.length > 0) {
        this.handleFilesToSend(files);
      }
      this.fileInput.value = '';
    });

    let dragDepth = 0;
    window.addEventListener('dragenter', (e) => {
      e.preventDefault();
      dragDepth += 1;
      if (this.transfer.isConnected) {
        this.fullscreenDropOverlay.classList.add('active');
      }
    });

    window.addEventListener('dragover', (e) => {
      e.preventDefault();
    });

    window.addEventListener('dragleave', (e) => {
      e.preventDefault();
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) {
        this.fullscreenDropOverlay.classList.remove('active');
      }
    });

    window.addEventListener('drop', (e) => {
      e.preventDefault();
      dragDepth = 0;
      this.fullscreenDropOverlay.classList.remove('active');
      if (!this.transfer.isConnected) {
        if (this.roomCode) {
          this.showToast('Wait for a peer to connect before sending files', 'error');
        }
        return;
      }
      const files = Array.from(e.dataTransfer?.files || []);
      if (files.length > 0) {
        this.handleFilesToSend(files);
      }
    });

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        this.qrModal.hidden = true;
        this.securityModal.hidden = true;
        this.settingsModal.hidden = true;
      }
    });
  }

  openSettingsModal() {
    if (this.isElectron) {
      this.modeLocalRadio.checked = this.settings.mode === 'local';
      this.modeRemoteRadio.checked = this.settings.mode === 'remote';
      this.remoteUrlInput.value = this.settings.remoteUrl;
    }
    this.iceServersInput.value = formatIceServersForTextarea(this.settings.iceServers);
    this.syncSettingsModalVisibility();
    this.settingsModal.hidden = false;
  }

  syncSettingsModalVisibility() {
    if (!this.isElectron) return;
    const isRemote = this.modeRemoteRadio.checked;
    this.remoteSettingsGroup.hidden = !isRemote;
    this.iceSettingsGroup.hidden = !isRemote;
  }

  handleSaveSettings() {
    try {
      const nextMode = this.isElectron && this.modeRemoteRadio.checked ? 'remote' : (this.isElectron ? 'local' : 'remote');
      let nextRemoteUrl = this.settings.remoteUrl;

      if (this.isElectron && nextMode === 'remote') {
        if (!this.remoteUrlInput.value.trim()) {
          throw new Error('Enter a remote signaling server URL for internet mode');
        }
        nextRemoteUrl = validateSignalingOrigin(this.remoteUrlInput.value);
      }

      const nextIceServers = parseIceServersInput(this.iceServersInput.value);

      this.settings.mode = nextMode;
      this.settings.remoteUrl = nextRemoteUrl;
      this.settings.iceServers = nextIceServers;
      this.saveSettings();
      this.applySettingsToUI();
      this.settingsModal.hidden = true;
      this.showToast('Settings saved', 'success');
    } catch (err) {
      this.showToast(err.message, 'error');
    }
  }

  renderNearbyPeers(peers) {
    if (!this.isElectron) return;
    const list = Array.isArray(peers) ? peers : [];
    this.nearbySection.hidden = list.length === 0;
    this.nearbyList.replaceChildren();

    for (const peer of list) {
      const row = document.createElement('div');
      row.className = 'nearby-item';

      const meta = document.createElement('div');
      meta.className = 'nearby-meta';

      const host = document.createElement('span');
      host.className = 'nearby-host';
      host.textContent = peer.hostname || peer.address;

      const addr = document.createElement('span');
      addr.className = 'nearby-addr';
      addr.textContent = `${peer.address}:${peer.port}`;

      meta.append(host, addr);

      const selectBtn = document.createElement('button');
      selectBtn.type = 'button';
      selectBtn.className = 'btn btn-sm btn-secondary';
      selectBtn.textContent = 'Select';
      selectBtn.addEventListener('click', () => {
        this.activeTargetPeer = peer;
        this.selectedTargetText.textContent = `Target: ${peer.hostname} (${peer.address}:${peer.port})`;
        this.selectedTargetBanner.hidden = false;
        this.roomInput.focus();
      });

      row.append(meta, selectBtn);
      this.nearbyList.appendChild(row);
    }
  }

  initTransferCallbacks() {
    this.transfer.onSignal = (signalData) => {
      this.sendWsMessage({ type: 'signal', data: signalData });
    };

    this.transfer.onConnectionStateChange = (state) => {
      this.updatePeerStatusUI(state);
    };

    this.transfer.onIncomingOffer = (offer) => {
      this.renderIncomingOfferCard(offer);
    };

    this.transfer.onTransferStart = (item) => {
      if (item.direction === 'outgoing') {
        this.renderTransferCard(item);
        sounds.playSend();
      } else {
        this.transitionOfferCardToActive(item);
      }
    };

    this.transfer.onTransferProgress = (progress) => {
      this.updateTransferProgress(progress);
    };

    this.transfer.onTransferComplete = (result) => {
      this.handleTransferComplete(result);
      sounds.playSuccess();
    };

    this.transfer.onTransferError = ({ fileId, error }) => {
      if (fileId) {
        const card = document.getElementById(`transfer-${fileId}`);
        if (card) {
          const statusEl = card.querySelector('.status-text');
          const speedEl = card.querySelector('.speed-eta-text');
          const actionsEl = card.querySelector('.card-actions');
          if (statusEl) {
            statusEl.textContent = error || 'Transfer failed';
            statusEl.className = 'status-text status-err';
          }
          if (speedEl) speedEl.textContent = '';
          if (actionsEl) actionsEl.replaceChildren();
        }
      }
      this.showToast(error || 'Transfer failed', 'error');
    };

    this.transfer.onTransferCancel = ({ fileId, reason }) => {
      const card = document.getElementById(`transfer-${fileId}`);
      if (card) {
        card.classList.add('is-muted');
        const statusEl = card.querySelector('.status-text');
        const speedEl = card.querySelector('.speed-eta-text');
        const actionsEl = card.querySelector('.card-actions');
        if (statusEl) statusEl.textContent = reason === 'declined' ? 'Declined' : 'Cancelled';
        if (speedEl) speedEl.textContent = '';
        if (actionsEl) actionsEl.replaceChildren();
      }
      this.showToast(reason === 'declined' ? 'Transfer declined' : 'Transfer cancelled', 'info');
    };
  }

  async checkUrlForRoom() {
    const hash = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : '';
    if (!hash) return;
    const params = new URLSearchParams(hash);
    const room = params.get('room');
    if (room && ROOM_CODE_RE.test(room)) {
      await this.joinRoom(room, window.location.origin, null);
    }
  }

  getActiveSignalingOrigin() {
    if (!this.isElectron) return window.location.origin;
    if (this.settings.mode === 'remote') {
      if (!this.settings.remoteUrl) {
        throw new Error('Configure a remote signaling URL in Settings first');
      }
      return validateSignalingOrigin(this.settings.remoteUrl);
    }
    return window.location.origin;
  }

  async handleCreateRoom() {
    if (!isCryptoAvailable()) {
      this.showToast('HTTPS or localhost is required for encryption', 'error');
      return;
    }

    try {
      const origin = this.getActiveSignalingOrigin();
      this.createRoomBtn.disabled = true;
      this.createRoomLabel.textContent = 'Creating...';

      const res = await fetch(`${origin}/api/create-room`);
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Could not create room');
      }

      await this.joinRoom(data.roomCode, origin, null);
    } catch (err) {
      this.showToast(`Failed to create room: ${err.message}`, 'error');
    } finally {
      this.createRoomBtn.disabled = false;
      this.createRoomLabel.textContent = 'Create Room';
    }
  }

  async handleJoinSubmit() {
    if (!isCryptoAvailable()) {
      this.showToast('HTTPS or localhost is required for encryption', 'error');
      return;
    }

    const parsed = parseJoinInput(this.roomInput.value);
    if (!parsed) {
      this.showToast('Enter a 6-digit PIN or a valid SimpleTransfer link', 'error');
      return;
    }

    try {
      let origin = parsed.origin;
      let certFingerprint = parsed.certFingerprint;

      if (!origin && this.activeTargetPeer) {
        origin = `${this.activeTargetPeer.protocol}://${this.activeTargetPeer.address}:${this.activeTargetPeer.port}`;
        certFingerprint = this.activeTargetPeer.certFingerprint;
      }

      if (!origin) {
        origin = this.getActiveSignalingOrigin();
      }

      await this.joinRoom(parsed.roomCode, origin, certFingerprint);
    } catch (err) {
      this.showToast(err.message, 'error');
    }
  }

  async joinRoom(code, origin, certFingerprint = null) {
    if (this.isElectron && certFingerprint) {
      const parsed = new URL(origin);
      const port = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80));
      await window.electronAPI.trustPeerCert({
        host: parsed.hostname,
        port,
        certFingerprint,
      });
    }

    this.roomCode = code;
    this.activeOrigin = origin;
    this.isInitiator = false;
    this.sentPublicKey = false;
    this.establishedKey = false;
    this.connectedPeer = null;

    // Local LAN signaling stays offline (no external STUN); remote relays enable configured STUN/TURN
    const useInternetIce = !this.isLocalHostOrigin(origin);
    this.transfer.setIceServers(useInternetIce ? this.settings.iceServers : []);

    if (!this.isElectron) {
      const hashParams = new URLSearchParams();
      hashParams.set('room', code);
      window.history.replaceState(null, '', `#${hashParams.toString()}`);
    }

    this.welcomeSection.hidden = true;
    this.roomSection.hidden = false;
    this.verifyKeyBtn.hidden = true;
    this.securityNumberModal.textContent = 'Waiting for peer key exchange';
    this.roomCodeDisplay.textContent = `${code.slice(0, 3)} ${code.slice(3)}`;
    this.roomOriginDisplay.textContent = new URL(origin).host;

    await this.crypto.init();
    this.connectWebSocket(origin);
  }

  leaveRoom() {
    if (this.ws) {
      const socket = this.ws;
      this.ws = null;
      socket.onopen = null;
      socket.onmessage = null;
      socket.onclose = null;
      socket.onerror = null;
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: 'leave-room' }));
      }
      socket.close();
    }

    this.transfer.close();
    this.crypto.reset();

    for (const url of this.createdBlobUrls) {
      URL.revokeObjectURL(url);
    }
    this.createdBlobUrls.clear();

    this.roomCode = null;
    this.activeOrigin = null;
    this.isInitiator = false;
    this.sentPublicKey = false;
    this.establishedKey = false;
    this.connectedPeer = null;

    if (!this.isElectron) {
      window.history.replaceState(null, '', window.location.pathname);
    }

    this.welcomeSection.hidden = false;
    this.roomSection.hidden = true;
    this.verifyKeyBtn.hidden = true;
    this.outgoingList.replaceChildren();
    this.incomingList.replaceChildren();
    this.updateCounts();
    this.updatePeerStatusUI('idle');
  }

  connectWebSocket(origin) {
    const parsed = new URL(origin);
    const wsProtocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${wsProtocol}//${parsed.host}/ws`;

    this.ws = new WebSocket(wsUrl);

    this.ws.onopen = () => {
      this.sendWsMessage({
        type: 'join-room',
        roomCode: this.roomCode,
        peerId: this.peerId,
        info: { device: this.getDeviceDescription() },
      });
    };

    this.ws.onmessage = async (event) => {
      try {
        const msg = JSON.parse(event.data);
        await this.handleWsMessage(msg);
      } catch (err) {
        console.error('Error handling signaling message:', err);
      }
    };

    this.ws.onclose = () => {
      if (this.roomCode) {
        this.updatePeerStatusUI('disconnected');
      }
    };

    this.ws.onerror = () => {
      this.showToast('Unable to connect to signaling server', 'error');
    };
  }

  async handleWsMessage(msg) {
    switch (msg.type) {
      case 'joined-room': {
        this.isInitiator = Boolean(msg.isInitiator);
        this.sentPublicKey = false;
        this.establishedKey = false;

        if (Array.isArray(msg.otherPeers) && msg.otherPeers.length > 0) {
          this.connectedPeer = msg.otherPeers[0];
          this.updatePeerStatusUI('negotiating');
          this.transfer.initPeerConnection(this.isInitiator);
          await this.sendPublicKeyOnce();
          sounds.playJoin();
        } else {
          this.updatePeerStatusUI('waiting');
          this.transfer.initPeerConnection(true);
        }
        break;
      }

      case 'peer-joined': {
        this.connectedPeer = { id: msg.peerId, info: msg.info };
        this.sentPublicKey = false;
        this.establishedKey = false;
        sounds.playJoin();
        this.showToast(`Peer joined: ${msg.info?.device || 'Connected device'}`, 'info');
        this.updatePeerStatusUI('negotiating');
        await this.sendPublicKeyOnce();
        break;
      }

      case 'peer-left': {
        this.showToast('Peer left the room', 'info');
        this.connectedPeer = null;
        this.sentPublicKey = false;
        this.establishedKey = false;
        this.verifyKeyBtn.hidden = true;
        this.securityNumberModal.textContent = 'Waiting for peer key exchange';

        this.transfer.close();
        await this.crypto.init();
        if (msg.promotedInitiator) {
          this.isInitiator = true;
        }
        this.transfer.initPeerConnection(this.isInitiator);
        this.updatePeerStatusUI('waiting');
        break;
      }

      case 'room-full': {
        this.showToast('Room already has 2 peers', 'error');
        this.leaveRoom();
        break;
      }

      case 'error': {
        this.showToast(msg.message || 'Signaling error', 'error');
        break;
      }

      case 'signal': {
        await this.handleSignalingData(msg.data);
        break;
      }
    }
  }

  async sendPublicKeyOnce() {
    if (this.sentPublicKey) return;
    this.sentPublicKey = true;
    const key = await this.crypto.getPublicKeyBase64();
    this.sendWsMessage({
      type: 'signal',
      data: { type: 'public-key', key },
    });
  }

  async handleSignalingData(data) {
    if (!data || typeof data !== 'object') return;

    if (data.type === 'public-key') {
      if (this.establishedKey) return;
      this.establishedKey = true;

      const fingerprint = await this.crypto.establishSharedKey(data.key, this.roomCode);
      this.securityCodeText.textContent = fingerprint;
      this.securityNumberModal.textContent = fingerprint;
      this.verifyKeyBtn.hidden = false;

      await this.sendPublicKeyOnce();

      if (this.isInitiator) {
        const offer = await this.transfer.createOffer();
        this.sendWsMessage({ type: 'signal', data: { type: 'offer', offer } });
      }
    } else if (data.type === 'offer') {
      const answer = await this.transfer.handleOffer(data.offer);
      this.sendWsMessage({ type: 'signal', data: { type: 'answer', answer } });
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
        this.peerStatusDot.className = 'status-dot waiting';
        this.peerStatusText.textContent = 'Waiting for peer';
        this.peerDeviceText.textContent = 'Share the 6-digit PIN or link';
        this.dropZone.classList.add('disabled');
        break;
      case 'negotiating':
        this.peerStatusDot.className = 'status-dot connecting';
        this.peerStatusText.textContent = 'Connecting';
        this.peerDeviceText.textContent = 'Negotiating ECDH keys and WebRTC channel';
        this.dropZone.classList.add('disabled');
        break;
      case 'ready':
        this.peerStatusDot.className = 'status-dot connected';
        this.peerStatusText.textContent = 'Connected';
        this.peerDeviceText.textContent = this.connectedPeer?.info?.device
          ? `Peer: ${this.connectedPeer.info.device}`
          : 'Encrypted P2P channel active';
        this.dropZone.classList.remove('disabled');
        this.showToast('Encrypted peer connection ready', 'success');
        break;
      case 'connected':
        this.peerStatusDot.className = 'status-dot connected';
        break;
      case 'disconnected':
      case 'failed':
      case 'closed':
        this.peerStatusDot.className = 'status-dot disconnected';
        this.peerStatusText.textContent = 'Disconnected';
        this.peerDeviceText.textContent = 'Peer connection closed';
        this.dropZone.classList.add('disabled');
        break;
    }
  }

  async handleFilesToSend(files) {
    if (!this.transfer.isConnected) {
      this.showToast('Not connected to a peer', 'error');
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

  updateCounts() {
    const outLen = this.outgoingList.children.length;
    const inLen = this.incomingList.children.length;
    this.outgoingCount.textContent = String(outLen);
    this.incomingCount.textContent = String(inLen);
    this.emptyOutgoingMsg.hidden = outLen > 0;
    this.emptyIncomingMsg.hidden = inLen > 0;
  }

  buildTransferCardBase(item) {
    const card = document.createElement('div');
    card.id = `transfer-${item.fileId}`;
    card.className = 'transfer-card';

    const top = document.createElement('div');
    top.className = 'card-top';

    const fileCol = document.createElement('div');
    fileCol.className = 'card-file';

    const nameEl = document.createElement('span');
    nameEl.className = 'file-name';
    nameEl.title = item.name;
    nameEl.textContent = item.name;

    const sizeEl = document.createElement('span');
    sizeEl.className = 'file-size';
    sizeEl.textContent = this.formatBytes(item.size);

    fileCol.append(nameEl, sizeEl);

    const actionsCol = document.createElement('div');
    actionsCol.className = 'card-actions';

    top.append(fileCol, actionsCol);

    const progress = document.createElement('progress');
    progress.className = 'transfer-progress';
    progress.max = 100;
    progress.value = 0;

    const footer = document.createElement('div');
    footer.className = 'card-footer';

    const statusEl = document.createElement('span');
    statusEl.className = 'status-text';

    const speedEl = document.createElement('span');
    speedEl.className = 'speed-eta-text';

    footer.append(statusEl, speedEl);
    card.append(top, progress, footer);

    return { card, actionsCol, progress, statusEl, speedEl };
  }

  renderTransferCard(item) {
    const { card, actionsCol, statusEl, speedEl } = this.buildTransferCardBase(item);

    const percentEl = document.createElement('span');
    percentEl.className = 'transfer-percent';
    percentEl.textContent = '0%';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn btn-sm btn-ghost-danger';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', () => this.transfer.cancelTransfer(item.fileId));

    actionsCol.append(percentEl, cancelBtn);
    statusEl.textContent =
      item.status === 'awaiting-accept' ? 'Waiting for peer to accept...' : 'Sending...';
    speedEl.textContent = '';

    this.outgoingList.prepend(card);
    this.updateCounts();
  }

  renderIncomingOfferCard(offer) {
    const { card, actionsCol, progress, statusEl, speedEl } = this.buildTransferCardBase(offer);

    if (offer.autoAccepted) {
      const percentEl = document.createElement('span');
      percentEl.className = 'transfer-percent';
      percentEl.textContent = '0%';

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'btn btn-sm btn-ghost-danger';
      cancelBtn.textContent = 'Cancel';
      cancelBtn.addEventListener('click', () => this.transfer.cancelTransfer(offer.fileId));

      actionsCol.append(percentEl, cancelBtn);
      statusEl.textContent = 'Receiving...';
    } else {
      progress.hidden = true;
      statusEl.textContent = 'Incoming file offer';
      speedEl.textContent = '';

      const acceptBtn = document.createElement('button');
      acceptBtn.type = 'button';
      acceptBtn.className = 'btn btn-sm btn-primary';
      acceptBtn.textContent = 'Accept';
      acceptBtn.addEventListener('click', async () => {
        acceptBtn.disabled = true;
        declineBtn.disabled = true;
        await this.acceptIncomingWithBestSink(offer);
      });

      const declineBtn = document.createElement('button');
      declineBtn.type = 'button';
      declineBtn.className = 'btn btn-sm btn-secondary';
      declineBtn.textContent = 'Decline';
      declineBtn.addEventListener('click', () => this.transfer.rejectIncomingFile(offer.fileId));

      actionsCol.append(acceptBtn, declineBtn);
    }

    this.incomingList.prepend(card);
    this.updateCounts();
  }

  async acceptIncomingWithBestSink(offer) {
    let writableStream = null;
    if (!this.isElectron && typeof window.showSaveFilePicker === 'function') {
      try {
        const handle = await window.showSaveFilePicker({ suggestedName: offer.name });
        writableStream = await handle.createWritable();
      } catch (err) {
        if (err && err.name === 'AbortError') {
          const card = document.getElementById(`transfer-${offer.fileId}`);
          if (card) {
            card.querySelectorAll('button').forEach((b) => (b.disabled = false));
          }
          return;
        }
        writableStream = null;
      }
    }

    await this.transfer.acceptIncomingFile(offer.fileId, { writableStream });
  }

  transitionOfferCardToActive(item) {
    const card = document.getElementById(`transfer-${item.fileId}`);
    if (!card) return;

    const progress = card.querySelector('.transfer-progress');
    const actionsCol = card.querySelector('.card-actions');
    const statusEl = card.querySelector('.status-text');

    if (progress) progress.hidden = false;

    const percentEl = document.createElement('span');
    percentEl.className = 'transfer-percent';
    percentEl.textContent = '0%';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn btn-sm btn-ghost-danger';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', () => this.transfer.cancelTransfer(item.fileId));

    actionsCol.replaceChildren(percentEl, cancelBtn);
    statusEl.textContent = 'Receiving...';
  }

  updateTransferProgress({ fileId, direction, percent, speed, eta }) {
    const card = document.getElementById(`transfer-${fileId}`);
    if (!card) return;

    const progress = card.querySelector('.transfer-progress');
    const percentEl = card.querySelector('.transfer-percent');
    const statusEl = card.querySelector('.status-text');
    const speedEl = card.querySelector('.speed-eta-text');

    if (progress) progress.value = percent;
    if (percentEl) percentEl.textContent = `${percent}%`;
    if (statusEl) statusEl.textContent = direction === 'outgoing' ? 'Sending...' : 'Receiving...';

    if (speedEl) {
      const speedText = this.formatSpeed(speed);
      const etaText = eta > 0 ? ` (${eta}s left)` : '';
      speedEl.textContent = `${speedText}${etaText}`;
    }
  }

  handleTransferComplete(result) {
    const card = document.getElementById(`transfer-${result.fileId}`);
    if (!card) return;

    const progress = card.querySelector('.transfer-progress');
    const statusEl = card.querySelector('.status-text');
    const speedEl = card.querySelector('.speed-eta-text');
    const actionsCol = card.querySelector('.card-actions');

    if (progress) {
      progress.hidden = false;
      progress.value = 100;
      progress.classList.add('complete');
    }

    const durationText = result.duration ? ` in ${result.duration.toFixed(1)}s` : '';

    if (result.direction === 'outgoing') {
      statusEl.textContent = `Sent${durationText}`;
      statusEl.className = 'status-text status-ok';
      speedEl.textContent = 'Encrypted (AES-256-GCM)';
      actionsCol.replaceChildren();
      return;
    }

    // Incoming completed file
    if (this.isElectron && result.savedPath) {
      statusEl.textContent = `Saved and verified${durationText}`;
      statusEl.className = 'status-text status-ok';
      speedEl.textContent = 'SHA-256 verified';

      const showBtn = document.createElement('button');
      showBtn.type = 'button';
      showBtn.className = 'btn btn-sm btn-secondary';
      showBtn.textContent = 'Show in Folder';
      showBtn.addEventListener('click', () => window.electronAPI.showItemInFolder(result.savedPath));
      actionsCol.replaceChildren(showBtn);

      this.showToast(`Saved ${result.name}`, 'success');
      return;
    }

    if (result.streamedToDisk) {
      statusEl.textContent = `Saved and verified${durationText}`;
      statusEl.className = 'status-text status-ok';
      speedEl.textContent = 'SHA-256 verified';
      actionsCol.replaceChildren();
      this.showToast(`Saved ${result.name}`, 'success');
      return;
    }

    // Browser Blob fallback
    if (result.url) {
      this.createdBlobUrls.add(result.url);
    }
    statusEl.textContent = `Verified${durationText}`;
    statusEl.className = 'status-text status-ok';
    speedEl.textContent = 'SHA-256 verified';

    const link = document.createElement('a');
    link.className = 'btn btn-sm btn-primary';
    link.href = result.url;
    link.download = result.name;
    link.textContent = 'Save File';
    actionsCol.replaceChildren(link);

    link.click();
    this.showToast(`Received ${result.name}`, 'success');
  }

  openQrModal() {
    const url = this.getShareUrl();
    const svg = renderQrToSvgElement(url, 220);
    this.qrContainer.replaceChildren(svg);
    this.qrLinkInput.value = url;
    this.qrTlsNote.hidden = !this.isLocalHostOrigin(this.activeOrigin || window.location.origin);
    this.qrModal.hidden = false;
  }

  getShareUrl() {
    let baseOrigin = this.activeOrigin || window.location.origin;
    let certFp = null;

    if (
      this.localServerInfo &&
      (baseOrigin === window.location.origin) &&
      (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')
    ) {
      baseOrigin = this.localServerInfo.networkUrl || baseOrigin;
      certFp = this.localServerInfo.certFingerprint || null;
    }

    const params = new URLSearchParams();
    params.set('room', this.roomCode);
    if (certFp) {
      params.set('fp', certFp);
    }
    return `${baseOrigin}/#${params.toString()}`;
  }

  async copyToClipboard(text, successMessage) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        this.showToast(successMessage, 'success');
        return;
      }
      throw new Error('Clipboard API unavailable');
    } catch {
      const helper = document.createElement('textarea');
      helper.value = text;
      helper.setAttribute('readonly', '');
      helper.style.position = 'fixed';
      helper.style.opacity = '0';
      document.body.appendChild(helper);
      helper.select();
      const ok = document.execCommand('copy');
      helper.remove();
      this.showToast(ok ? successMessage : 'Select and copy the text manually', ok ? 'success' : 'info');
    }
  }

  showToast(message, type = 'info') {
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.textContent = message;
    this.toastContainer.appendChild(toast);

    requestAnimationFrame(() => toast.classList.add('visible'));

    setTimeout(() => {
      toast.classList.remove('visible');
      setTimeout(() => toast.remove(), 180);
    }, 3200);
  }

  formatBytes(bytes) {
    if (!bytes || bytes === 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
    return `${(bytes / Math.pow(1024, idx)).toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
  }

  formatSpeed(bytesPerSec) {
    if (!bytesPerSec || bytesPerSec <= 0) return '0 KB/s';
    if (bytesPerSec < 1024 * 1024) {
      return `${(bytesPerSec / 1024).toFixed(1)} KB/s`;
    }
    return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
  }
}

window.addEventListener('DOMContentLoaded', () => {
  new SimpleTransferApp();
});
