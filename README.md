# SimpleTransfer

Peer-to-peer file transfer desktop app with end-to-end encryption over WebRTC DataChannels.

Downloads and setup notes: [simpletransfer.patchcraft.dev](https://simpletransfer.patchcraft.dev/)

Files stream directly between devices without server storage. In Local LAN mode, the desktop app runs an embedded self-signed HTTPS signaling server and discovers other SimpleTransfer desktop instances on the local network. For internet transfers, both peers can point the app (or a browser) at a self-hosted HTTPS signaling relay.

## Capabilities

- Bi-directional drag-and-drop transfers over ordered WebRTC DataChannels with flow control (`bufferedAmountLowThreshold`).
- End-to-end encryption using ephemeral ECDH P-256 key agreement, HKDF-SHA-256 over the canonical sorted public-key transcript, and AES-256-GCM with a unique 96-bit CSPRNG IV and header AAD (`fileId` + `chunkIndex`) per 64 KB chunk.
- Transcript-bound 4-group verification code (SAS) so peers can detect active signaling interception out of band.
- Streaming SHA-256 integrity checks on both sender and receiver; desktop downloads stream to a `.part` file and are committed only after the checksum matches.
- Explicit Accept/Decline prompts for incoming files by default, with an optional auto-accept toggle and configurable download directory.
- Pairing via 6-digit room PIN, share link, scannable QR code, or LAN Nearby Devices discovery.

## Quick Start

Install dependencies:

```bash
npm install
```

Run the Electron desktop app:

```bash
npm start
```

Run the standalone signaling relay and web client (for internet hosting):

```bash
npm run web
```

Run syntax checks and automated tests:

```bash
npm run check
npm test
```

## Local LAN vs. Internet Mode

In **Local LAN** mode (default in the desktop app):

1. The embedded server generates and caches a local ECDSA P-256 self-signed TLS certificate covering `localhost` and local IPv4 addresses so browsers have a secure context for Web Crypto.
2. WebRTC runs offline with no external STUN servers.
3. Another desktop app on the same network can select the host under **Nearby devices** or paste the share link; a phone or browser can scan the QR code and accept the one-time local certificate prompt.

In **Remote Server (Internet)** mode:

1. Host `server.js` (or the included `Dockerfile`) behind HTTPS — see [DEPLOYMENT.md](DEPLOYMENT.md).
2. Open **Settings** in the desktop app, switch to **Remote Server (Internet)**, and enter your relay URL (for example, `https://transfer.example.com`).
3. Configure STUN or TURN servers in Settings if peers sit behind symmetric NATs or strict firewalls.

## Security Model

```text
Device A                                           Device B
  | 1. Generate ephemeral ECDH P-256 keypair         | 1. Generate ephemeral ECDH P-256 keypair
  | 2. Exchange public keys via signaling relay      |
  |-------------------> (WSS) ---------------------->|
  |<------------------- (WSS) -----------------------|
  | 3. Derive AES-256-GCM key (HKDF-SHA-256)         | 3. Derive AES-256-GCM key (HKDF-SHA-256)
  |    Compute 4-group SAS over shared secret + keys |    Compute 4-group SAS over shared secret + keys
  | 4. Establish WebRTC DataChannels (SCTP / DTLS)   |
  |==================================================|
  | 5. Send file-offer -> wait for file-accept       |
  | 6. Stream 64 KB chunks encrypted with            | 6. Decrypt with AES-256-GCM + verify AAD
  |    AES-256-GCM (random IV + header AAD)          |    Write sequentially to .part file
  | 7. Send file-complete with streaming SHA-256     | 7. Verify SHA-256, rename .part to target
```

The signaling server only relays room membership, public keys, SDP offers/answers, and ICE candidates. Comparing the 4-group verification code out of band confirms that the relay did not substitute either peer's ECDH public key.

## Desktop Installers & Verification

Signed desktop installers for macOS Universal (`.dmg`), Windows (`x64` `.exe`), and Linux (`.AppImage`, `.deb`, `.rpm`, `.snap`) are published on [GitHub Releases](https://github.com/cook0001/SimpleTransfer/releases) with `SHA256SUMS.txt`, detached GPG signatures (`*.asc`), and `KEYS.asc`.

Verify Linux release signatures:

```bash
gpg --import KEYS.asc
gpg --verify SHA256SUMS.txt.asc SHA256SUMS.txt
sha256sum -c --ignore-missing SHA256SUMS.txt
```

To package installers from source on your host OS, run `npm run dist:mac:universal`, `npm run dist:win`, `npm run dist:linux`, or `npm run dist:snap`.

## Support

If SimpleTransfer is useful to you, you can support the project on [GitHub Sponsors](https://github.com/sponsors/cook0001) or [Ko-fi](https://ko-fi.com/patchcraft).

## License

SimpleTransfer is dual-licensed:

- **Open Source (CPAL-1.0):** Licensed under the [Common Public Attribution License Version 1.0 (CPAL-1.0)](LICENSE). Distributions and External Deployments (including network services) of Covered Code or Modifications must make corresponding Source Code available under CPAL-1.0, preserve Exhibit A notices, and display Exhibit B attribution (`Powered by SimpleTransfer (PatchCraft)`, `Copyright (c) 2026 Daniel Cook (cook0001). All Rights Reserved.`, `https://github.com/cook0001/SimpleTransfer`).
- **Commercial License:** Closed-source forks, white-labeling, OEM bundling, and attribution waivers are available under a Commercial License from Daniel Cook (d/b/a PatchCraft). See [COMMERCIAL-LICENSE.md](COMMERCIAL-LICENSE.md) and [patchcraft.dev/licensing/](https://patchcraft.dev/licensing/).

See [NOTICE](NOTICE) (including 17 U.S.C. § 1202 Copyright Management Information notice), [TRADEMARKS.md](TRADEMARKS.md), and [DISCLAIMER.md](DISCLAIMER.md) for trademark boundaries and domain-specific safety/operational disclaimers.
