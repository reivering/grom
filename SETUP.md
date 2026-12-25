# Grom Setup Guide (`SETUP.md`)

Grom is a self-hosted music streaming server (Rust `axum` backend + SQLite + React/TypeScript frontend) with native **Linux**, **Windows**, and **Android APK** clients that connect using a Jellyfin-style **Server Address + Account Login** flow.

---

## Quick Start: Prompt for an AI Agent

Copy and paste the block below to any coding/server agent (with shell access to the target Linux server) to have it install, configure, and start Grom automatically:

```text
Set up and run the Grom self-hosted music streaming server on this machine.
Follow /data/grom/SETUP.md (or clone https://github.com/reivering/grom.git if not already present).

Requirements:
1. Install missing prerequisites if needed: Rust/cargo, bun (or node + npm), git, curl.
2. Clone or update https://github.com/reivering/grom.git into /opt/grom (or the user's preferred path).
3. Build the web frontend: `cd web && bun install && bun run build`.
4. Build the Rust backend in release mode: `cd backend && cargo build --release`.
5. Create a persistent data directory (e.g., `/var/lib/grom` or `./data`) that only the service's user can open (`chmod 700`) and configure:
   - `GROM_HOST=127.0.0.1` when a reverse proxy, a tunnel or `tailscale serve` on this machine provides HTTPS (recommended). Only if the user wants plain HTTP on their own network: `0.0.0.0`, or the Tailscale IP.
   - `GROM_PORT=3002`
   - `GROM_DB_PATH=<data_dir>/grom.db`
   - `GROM_STATIC_DIR=<repo_dir>/web/dist`
6. Install and enable a systemd service (or user service) so Grom starts automatically on boot and restarts on failure. Set `UMask=0077` in it.
7. Verify `GET http://127.0.0.1:3002/api/health` returns `{"service":"grom","status":"ok"}`.
8. Check firewall / LAN / Tailscale IP and report the exact server URL(s) the user should enter into the Grom Desktop app, Android APK, or browser.
9. Give the user the setup code from the service's log (`journalctl -u grom | grep -i "setup code"`): the first account can only be created with it. Don't create that account yourself, and don't put the code anywhere else.
10. Remind the user that the first account created on the server becomes its admin (the only one who can add other accounts; nobody can sign up on their own) and automatically owns any pre-existing library data, and do NOT expose port 3002 publicly over plain HTTP — recommend HTTPS via a reverse proxy (Caddy/Nginx/Cloudflare Tunnel) or Tailscale.
```

---

## Manual Server Setup (Linux)

### 1. Prerequisites

| Tool | Why it's needed |
|---|---|
| `git` | Clone and update the repository |
| `rustc` + `cargo` (stable, 1.89+) | Compile the Rust `axum` backend |
| `bun` (or Node.js 20+ with `npm`) | Build the React/TypeScript frontend |
| `yt-dlp` *(optional)* | Fallback metadata/URL resolution for YouTube links |

On Debian/Ubuntu:
```bash
sudo apt-get update
sudo apt-get install -y git curl build-essential pkg-config
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
curl -fsSL https://bun.sh/install | bash
```

On Arch Linux:
```bash
sudo pacman -S --needed git curl base-devel rust bun yt-dlp
```

> **Without building:** each release has `grom-server-linux-x86_64.tar.gz` with the server and the web app. Unpack it and run `GROM_STATIC_DIR=web ./grom-backend` inside `grom-server/`, then open `http://localhost:3002`. Steps 2 and 3 are only for building it yourself.

### 2. Clone the repository

```bash
sudo mkdir -p /opt/grom
sudo chown "$USER":"$USER" /opt/grom
git clone https://github.com/reivering/grom.git /opt/grom
cd /opt/grom
```

### 3. Build frontend and backend

```bash
# Build React/TypeScript web UI into web/dist
cd /opt/grom/web
bun install
bun run build

# Build Rust API + static file server in release mode
cd /opt/grom/backend
cargo build --release
```

### 4. Environment variables

| Variable | Default | Description |
|---|---|---|
| `GROM_HOST` | `127.0.0.1` | Address to listen on. The default is only reachable from the server itself, for a reverse proxy, a tunnel or `tailscale serve`. `0.0.0.0` opens it to every network the server is in |
| `GROM_PORT` | `3002` | TCP port to listen on |
| `GROM_DB_PATH` | `grom.db` | Path to the SQLite database (users, sessions, playlists, liked songs, artwork cache, history) |
| `GROM_SETUP_CODE` | *(random)* | At least 12 characters. Needed to create the first account. Without it, the server makes a new code at every start and writes it to its log until there is an account |
| `GROM_TLS_CERT`, `GROM_TLS_KEY` | *(unset)* | Certificate chain and private key (PEM files) to answer over HTTPS without a reverse proxy |
| `GROM_TRUSTED_PROXIES` | *(unset)* | IP addresses, separated by commas, of reverse proxies on **other** machines. Only from them, and from the server itself, is `X-Forwarded-For` believed |
| `GROM_ALLOWED_ORIGINS` | *(unset)* | Other websites, separated by commas, that may use this server from a browser (e.g. `https://music.example.com`). The apps and the server's own page always work |
| `GROM_STATIC_DIR` | *(unset)* | Path to `web/dist` so the Rust binary also serves the web UI |
| `GROM_YTDLP_PATH` | `yt-dlp` | Path to `yt-dlp` binary for fallback YouTube link resolution |
| `GROM_STREAM_TTL_SECS` | `14400` | In-memory stream URL cache lifetime in seconds (default 4 hours) |

### 5. Run as a systemd service

Create `/etc/systemd/system/grom.service`:

```ini
[Unit]
Description=Grom Music Streaming Server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=YOUR_USER
WorkingDirectory=/opt/grom
UMask=0077
Environment=GROM_HOST=127.0.0.1
Environment=GROM_PORT=3002
Environment=GROM_DB_PATH=/opt/grom/data/grom.db
Environment=GROM_STATIC_DIR=/opt/grom/web/dist
ExecStart=/opt/grom/backend/target/release/grom-backend
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
```

Create the data folder, enable, and start:

```bash
mkdir -p /opt/grom/data
chmod 700 /opt/grom/data
sudo systemctl daemon-reload
sudo systemctl enable --now grom
sudo systemctl status grom
```

Verify health:
```bash
curl -sS http://127.0.0.1:3002/api/health
# Expected: {"service":"grom","status":"ok"}
```

### 6. Create the admin account

A new server writes a setup code to its log. Whoever has it can create the first account, which becomes the admin:

```bash
sudo journalctl -u grom | grep -i "setup code"
```

Choose how the apps reach the server (below), open it there, and enter the code with your name, email and password. Passwords have at least 10 characters.

---

## Keep your server private

Grom is for you and people you know. Every account is added by the admin (nobody can sign up), and nothing on the server works without signing in, but you should still:

- **Prefer Tailscale** (Option A below) over opening the server to the internet.
- **Never run a public Grom server** for strangers, and never charge for access to one.
- Only give accounts to people you'd lend your music to.
- **Don't use plain `http://` on a network you share.** Passwords and sign-ins can be read there. Tailscale encrypts on the way; otherwise use HTTPS (below).

After 5 wrong passwords in a row for an account from one address, the next try has to wait up to 3 minutes. The right password starts the count again.

## Remote Access & HTTPS

### Option A: Tailscale (recommended for private use)
```bash
tailscale serve --bg 3002
# Connect clients to the https:// address it prints
```

Or without HTTPS certificates: set `GROM_HOST` to the address that `tailscale ip -4` prints, and connect clients to `http://<tailscale-ip>:3002`. Tailscale encrypts what goes through it.

### Option B: Caddy reverse proxy (automatic HTTPS for a domain)
In `/etc/caddy/Caddyfile`:
```caddy
music.example.com {
    reverse_proxy 127.0.0.1:3002
}
```
Reload Caddy:
```bash
sudo systemctl reload caddy
# Connect clients to: https://music.example.com
```

### Option C: Cloudflare Tunnel
Point a tunnel hostname (e.g. `https://music.example.com`) at `http://127.0.0.1:3002`.

### Option D: your own certificate
Set `GROM_HOST=0.0.0.0`, and `GROM_TLS_CERT` and `GROM_TLS_KEY` to the certificate's files. The server then answers over HTTPS only. The devices must trust the certificate. Restart Grom when it is renewed.

---

## Connecting Clients (Desktop & Android)

Download the latest binaries from [GitHub Releases](https://github.com/reivering/grom/releases):
- **Windows:** `grom-desktop-windows-x86_64.exe` (or `.zip`)
- **Linux:** `grom-desktop-linux-x86_64.tar.gz`
- **Android:** `grom-android.apk`

On first launch, choose **Use your own server**, then (Jellyfin-style):
1. **01 Server:** Enter your server address (e.g., `http://192.168.0.15:3002`, `http://100.x.x.x:3002`, or `https://music.example.com`) and click **Connect**. Grom checks `/api/health` and saves recent servers for quick switching.
2. **02 Account:** On a new server, create the admin account (Name, Email, Password, and the setup code from the server's log). After that there is no sign-up: the admin adds each person from the profile menu (**Manage users**), where they can also reset passwords and delete accounts. Everyone else signs in with the account the admin gave them. Each user gets their own private Liked Songs, playlists, play history, and taste/discovery profile.
3. **03 Import:** Paste Spotify or YouTube Music playlist links, or upload Exportify `.csv` files (`Liked_Songs.csv`, playlists).

> You can switch servers anytime from the login screen (**Change**) or from the top-right profile menu (**Switch**).

---

## Updating Grom

```bash
cd /opt/grom
git pull
cd web && bun install && bun run build
cd ../backend && cargo build --release
sudo systemctl restart grom
```

**Coming from v0.4.3 or older:**
- Without `GROM_HOST`, the server now listens on `127.0.0.1` only. Set `GROM_HOST=0.0.0.0` if other devices connect to it directly.
- Accounts, passwords (also short ones) and sign-ins stay as they are.
- An album or artist that several accounts had saved is in the library of the one that saved it last, as before. The others can save it again, and it now stays with each of them.
- Close the data folder to other people on the server: `chmod 700 /opt/grom/data`, and add `UMask=0077` to the service.
- Update the apps too. Older ones still work, but put the sign-in into the address of every song and cover, where the logs of a proxy record it.

## Backups

All user accounts, playlists, liked songs, history, and cached album artwork live in a single SQLite file (`GROM_DB_PATH`). Back it up safely while running:

The copy is as private as the original, so keep it where only you can read it.

```bash
umask 077
sqlite3 /opt/grom/data/grom.db ".backup '/opt/grom/data/grom-backup.db'"
```

## Troubleshooting

- **Client says "Could not reach server":**
  - Confirm `curl http://<server-ip>:3002/api/health` works from the client network.
  - By default Grom only listens on the server itself (`127.0.0.1`). To connect over LAN without a reverse proxy, set `GROM_HOST=0.0.0.0`.
  - Allow port `3002/tcp` through your firewall (`sudo ufw allow 3002/tcp`).
- **Playback returns 502 or fails to start:**
  - Check logs: `sudo journalctl -u grom -n 100 --no-pager`.
  - Ensure the server has outbound HTTPS access to `music.youtube.com`, `www.youtube.com`, `*.googlevideo.com`, `api.deezer.com`, and `lrclib.net`.
- **Android APK can't connect to `http://` LAN IP:**
  - The Grom APK allows cleartext HTTP for self-hosted LAN/Tailscale addresses; double-check the phone is on the same LAN/Tailscale network and the URL includes `:3002`.
