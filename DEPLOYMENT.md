# Hosting the Signaling Relay

SimpleTransfer streams file payloads directly peer-to-peer over WebRTC DataChannels. To share files across the internet, deploy `server.js` behind an HTTPS/WSS reverse proxy and point the desktop app's **Remote Server** setting at that URL (or open the URL directly in a browser).

Web Crypto requires a secure context (`https://` or `http://localhost`), so public deployments must terminate TLS.

## Environment Variables

- `PORT`: Listening port (defaults to `3000`).
- `LOCAL_MODE`: Set to `1` only on private LAN instances if `/api/network-info` should return local IPv4 addresses (disabled by default in relay mode).
- `TLS_CERT_PATH` and `TLS_KEY_PATH`: Optional PEM file paths if terminating TLS directly in Node instead of behind a reverse proxy.

## Docker

Run with Docker Compose:

```bash
docker compose up -d
```

Or build and run directly:

```bash
docker build -t simple-transfer .
docker run -d --name simple-transfer -p 3000:3000 --restart unless-stopped simple-transfer
```

The container exposes `GET /api/health` for liveness checks and runs as the non-root `node` user.

## PaaS Providers (Render, Railway, Fly.io)

- **Render**: Create a Node Web Service with build command `npm ci --omit=dev` and start command `npm run web` (do not use `npm start`, which launches Electron).
- **Railway**: Deploy from the repository and override the start command to `npm run web`.
- **Fly.io**: Run `fly launch` in the repository root; Fly detects `Dockerfile` and handles HTTPS and WebSockets automatically.

## VPS with Caddy and systemd

1. Configure `/etc/caddy/Caddyfile` to terminate HTTPS and proxy WebSockets to `server.js`:

```caddy
transfer.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

2. Create `/etc/systemd/system/simple-transfer.service`:

```ini
[Unit]
Description=SimpleTransfer Signaling Relay
After=network.target

[Service]
Type=simple
User=www-data
WorkingDirectory=/opt/SimpleTransfer
ExecStart=/usr/bin/node server.js
Restart=on-failure
Environment=NODE_ENV=production PORT=3000

[Install]
WantedBy=multi-user.target
```

3. Enable and start the service:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now simple-transfer
sudo systemctl reload caddy
```

## Connecting Desktop Clients

1. Open **Settings** in SimpleTransfer.
2. Select **Remote Server (Internet)** and enter `https://transfer.example.com`.
3. Keep the default STUN servers or supply your own STUN/TURN configuration if users connect across symmetric NATs or corporate firewalls.
