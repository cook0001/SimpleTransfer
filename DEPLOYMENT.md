# SimpleTransfer • Hosting & Deployment Guide 🌐

Because **SimpleTransfer** uses WebRTC DataChannels, files stream directly peer-to-peer between devices. The server only acts as a lightweight signaling relay (handling WebSocket messages). It requires almost zero disk space and minimal bandwidth.

> **Important Requirement:**  
> WebRTC and the Web Crypto API require a **Secure Context** (`https://` or `http://localhost`). When hosting publicly, you must use HTTPS/WSS (which all recommended platforms provide automatically for free).

---

## ⚡ Option 1: Free Cloud Hosting (1-Click & Zero-Maintenance)

The easiest way to host SimpleTransfer with a permanent public URL and free automatic SSL/TLS:

### A. Deploy to Render.com (Recommended)
1. Push this repository to your GitHub account:
   ```bash
   git init
   git add .
   git commit -m "Initial commit"
   git remote add origin https://github.com/<your-username>/simple-transfer.git
   git push -u origin main
   ```
2. Go to [Render.com](https://render.com) and click **New +** → **Web Service**.
3. Select your repository.
4. Configure settings:
   - **Environment:** `Node`
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
5. Click **Deploy**. Render gives you a free `https://simple-transfer-xxxx.onrender.com` URL with full WebSocket & HTTPS support!

---

### B. Deploy to Railway.app or Fly.io
- **Railway:** Click **New Project** → **Deploy from GitHub repo**. Railway automatically detects `package.json` and provisions a public HTTPS domain with WebSockets enabled.
- **Fly.io:** Run `fly launch` in this directory. It will detect the included `Dockerfile` and deploy globally.

---

## 🚀 Option 2: Instant Public HTTPS URL (No Cloud Deploy Needed)

If you want to share files with someone over the internet right now directly from your machine:

Run:
```bash
npx localtunnel --port 3000
```
This generates an instant public HTTPS link (e.g. `https://quiet-river-42.loca.lt`) that you can send to anyone worldwide.

Alternatively, if you have `cloudflared`:
```bash
cloudflared tunnel --url http://localhost:3000
```
Gives you a free temporary `https://*.trycloudflare.com` tunnel.

---

## 🐳 Option 3: Docker & Docker Compose (VPS / Home Server)

We have included a production-ready `Dockerfile` and `docker-compose.yml`.

### Using Docker Compose
```bash
docker compose up -d
```
The app will run in the background on port `3000`.

### Using Docker directly
```bash
docker build -t simple-transfer .
docker run -d --name simple-transfer -p 3000:3000 --restart unless-stopped simple-transfer
```

---

## 🔒 Setting up a Custom Domain with Automatic HTTPS (Caddy / Nginx)

If hosting on an Ubuntu/Debian VPS (e.g. DigitalOcean, Hetzner, Linode):

### With Caddy (Easiest - Automatic SSL):
1. Install Caddy:
   ```bash
   sudo apt install -y debian-keyring debian-archive-keyring apt-transport-https
   curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
   curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
   sudo apt update && sudo apt install caddy
   ```
2. Edit `/etc/caddy/Caddyfile`:
   ```caddy
   transfer.yourdomain.com {
       reverse_proxy localhost:3000
   }
   ```
3. Restart Caddy: `sudo systemctl restart caddy`. Caddy automatically obtains and renews a Let's Encrypt SSL certificate!

---

### Running as a Background Systemd Service (Node.js)
To keep the app running on your server reboot:

Create `/etc/systemd/system/simple-transfer.service`:
```ini
[Unit]
Description=SimpleTransfer P2P Service
After=network.target

[Service]
Type=simple
User=ubuntu
WorkingDirectory=/path/to/SimpleTansfer
ExecStart=/usr/bin/node server.js
Restart=always
Environment=NODE_ENV=production PORT=3000

[Install]
WantedBy=multi-user.target
```

Enable and start:
```bash
sudo systemctl daemon-reload
sudo systemctl enable --now simple-transfer
```
