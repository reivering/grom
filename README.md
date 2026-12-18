<img src="assets/icon.svg" width="64" height="64" alt="">

# Grom

Fast, sleek, OLED monochrome self-hosted music streaming app — Rust (`axum`) backend + TypeScript (`React + Vite + Tailwind`) frontend, with a native **Rust desktop app** (`tao` + `wry`) and an **Android APK**.

## Self-hosted server & Jellyfin-style login

The desktop app and Android APK ask for your self-hosted Grom server address on first launch (e.g., `http://192.168.0.15:3002`, your Tailscale IP `http://100.x.x.x:3002`, or a public domain), verify `/api/health`, remember recent servers, and then sign you in with your Grom credentials. You can switch servers anytime from the login screen or the profile menu.

## Local files (on-device only)

Open **Your Library → Local files** (or the sidebar on desktop) and add MP3, FLAC, M4A, OGG or WAV files. They are copied into the app's own storage on that device (IndexedDB) and played from there. Nothing is uploaded to the Grom server, and the files never show up on your other devices. Title, artist, album and cover art come from ID3/FLAC tags, or from an `Artist - Title` filename.

## Run in development

**Backend (port 3002):**
```bash
cd /data/grom/backend
cargo run
```

**Frontend (port 5173, proxies `/api` to `:3002`):**
```bash
cd /data/grom/web
bun run dev
```

## Native Rust desktop app

Embeds `web/dist` into a single standalone binary:
```bash
cd /data/grom/web && bun run build
cd /data/grom/desktop && cargo build --release
./target/release/grom-desktop
```

## Android APK

Builds and signs `/data/grom/android/grom.apk` using the local Android SDK (`build-tools/36.0.0`, `platforms/android-36`, `jdk-21`):
```bash
cd /data/grom/web && bun run build
/data/grom/android/build-apk.sh
```
