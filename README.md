# SimpleTransfer

Peer-to-peer file transfer desktop app with end-to-end encryption over WebRTC DataChannels.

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

## Desktop Installers & Signing

Pre-built standalone desktop installers are produced by [release.yml](.github/workflows/release.yml) for tagged releases (`v*`), along with `SHA256SUMS.txt`, detached GPG signatures (`*.asc`), and the public signing key (`KEYS.asc`):

- macOS Universal (`arm64` + `x64`, Developer ID signed, Hardened Runtime, Apple notarized and stapled): `SimpleTransfer-<version>-mac-universal.dmg`
- Windows (`x64` NSIS installer): `SimpleTransfer-<version>-win-x64.exe`
- Linux (`x64`, GPG-signed packages and detached `.asc` signatures): `SimpleTransfer-<version>-linux-x86_64.AppImage`, `SimpleTransfer-<version>-linux-amd64.deb`, `SimpleTransfer-<version>-linux-x86_64.rpm`, and `core24` `.snap`

Build and sign installers locally on the target OS:

```bash
npm run dist:mac:universal   # macOS Universal .dmg (Developer ID codesigned via keychain or CSC_LINK)
npm run dist:win             # Windows x64 NSIS .exe
npm run dist:linux           # Linux x64 AppImage, .deb, .rpm
npm run sign:linux           # GPG-sign Linux installers (rpmsign + detached .asc + KEYS.asc)
npm run dist:snap            # Linux core24 .snap
```

Verify Linux release signatures:

```bash
gpg --import KEYS.asc
gpg --verify SHA256SUMS.txt.asc SHA256SUMS.txt
sha256sum -c --ignore-missing SHA256SUMS.txt
```

CI signing secrets used by [release.yml](.github/workflows/release.yml):

- macOS codesigning: `CSC_LINK` (base64 Developer ID Application `.p12`), `CSC_KEY_PASSWORD`, and optional notarization secrets `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`.
- Linux GPG signing: `GPG_PRIVATE_KEY` (or `LAUNCHPAD_GPG_KEY`) and optional `GPG_PASSPHRASE` (or `LAUNCHPAD_GPG_PASSPHRASE`).

Alternatively, pack the unpacked directory on Linux with `npm run pack` and build the `core24` Snap directly with `snapcraft` using `snap/snapcraft.yaml`.

To install a locally built Snap and grant optional removable-media access:

```bash
sudo snap install --dangerous release/simple-transfer_1.0.0_amd64.snap
sudo snap connect simple-transfer:removable-media
```

## Support

Optional support is welcome via [GitHub Sponsors](https://github.com/sponsors/cook0001) or [Ko-fi](https://ko-fi.com/patchcraft).

## License

BSD-3-Clause. See [LICENSE](LICENSE).
