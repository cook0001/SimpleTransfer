# SimpleTransfer 🔒⚡

> **Secure, Zero-Knowledge Bi-Directional Drag & Drop File Transfer App**  
> Built with WebRTC DataChannels, Web Crypto API (AES-256-GCM + ECDH P-256), and Node.js.

---

## ✨ Features

- **Drag & Drop Interface**: Effortlessly drag and drop files of any size directly into your browser or onto the active transfer zone.
- **Bi-Directional Transfer**: Both connected peers can send and receive multiple files at the same time.
- **Military-Grade End-to-End Encryption (E2EE)**:
  - **Payload Encryption**: **AES-256-GCM** with a unique 96-bit CSPRNG IV for every 64KB chunk.
  - **Key Exchange**: **ECDH (Elliptic Curve Diffie-Hellman P-256)** key agreement.
  - **Key Derivation**: **HKDF (SHA-256)** mixing ephemeral secrets with URL fragment zero-knowledge salts.
  - **Integrity Verification**: Automatic client-side **SHA-256** file checksum computation and verification.
  - **Wire Security**: Standard WebRTC **DTLS 1.3 / SRTP** transport encryption.
- **Zero Server Storage**: Files stream directly from device to device (browser-to-browser). The Node.js signaling server only exchanges WebRTC connection metadata and never sees or stores any file data.
- **Backpressure & Large File Support**: High-performance stream chunking with `bufferedAmountLowThreshold` flow control. Handles multi-gigabyte files seamlessly without browser memory exhaustion.
- **Instant Pairing**:
  - 6-digit numeric room PIN for quick manual pairing.
  - 1-click shareable URL with zero-knowledge cryptographic key fragment.
  - Crisp client-side QR Code modal to connect mobile devices instantly.
- **Visual Cryptographic Fingerprint (SAS)**: 4-group security code (like Signal / WhatsApp) allowing peers to visually confirm MITM immunity.
- **Modern Responsive Design**: Dark and Light themes, glassmorphism, real-time transfer speed (MB/s) and ETA, audio cues synthesized via Web Audio API.

---

## 🚀 Quick Start

### 1. Install Dependencies
```bash
npm install
```

### 2. Run Desktop App (Electron)
```bash
npm start
# or
npm run dev
```

### 3. Run Web / Headless Server (Optional)
If you want to run purely in a browser without the native Electron shell:
```bash
npm run web
```
- **Local Access:** [http://localhost:3000](http://localhost:3000)
- **Local Wi-Fi Devices:** `http://<your-computer-ip>:3000`

---

## 📦 Building the Snap Package

To build the native Linux **Snap** package:

```bash
npm run dist:snap
```

The resulting package will be generated at:
```bash
release/simple-transfer_1.0.0_amd64.snap
```

### Install the Snap locally:
```bash
sudo snap install --dangerous release/simple-transfer_1.0.0_amd64.snap
```

To connect optional plugs (e.g., removable USB storage access):
```bash
sudo snap connect simple-transfer:removable-media
```

---

## 🔒 Security Architecture

```
[ Device A (Browser) ]                                  [ Device B (Browser) ]
       │                                                         │
       │ 1. Generate Ephemeral ECDH Keypair                      │ 1. Generate Ephemeral ECDH Keypair
       │                                                         │
       │ 2. Exchange Public Keys via Signaling                   │
       ├─────────────────▶ (WebSocket Relay) ───────────────────▶│
       │◀───────────────── (WebSocket Relay) ────────────────────┤
       │                                                         │
       │ 3. Derive Shared AES-256-GCM Key (HKDF + Salt)          │ 3. Derive Shared AES-256-GCM Key (HKDF + Salt)
       │                                                         │
       │ 4. Direct WebRTC P2P DataChannel (DTLS 1.3)             │
       │=========================================================│
       │                                                         │
       │ 5. Slice file into 64KB chunks                          │
       │    Encrypt chunk with AES-256-GCM (Unique IV)           │
       ├───────────────── P2P Binary Stream ────────────────────▶│
       │                                                         │ 6. Decrypt chunk with AES-256-GCM
       │                                                         │    Reassemble Blob
       │                                                         │    Verify SHA-256 Checksum
       │                                                         │    Trigger Download
```

---

## 🛠️ Tech Stack

- **Frontend**: Native HTML5, Modern CSS (Glassmorphism, CSS Custom Properties, Theme detection), Vanilla ES Modules.
- **Cryptography**: Web Crypto API (`crypto.subtle`) — zero external cryptographic dependencies.
- **Networking**: WebRTC DataChannels (`RTCDataChannel`), WebSockets (`ws`).
- **Backend**: Node.js & Express (minimal ephemeral signaling and static hosting).
