<img src="assets/screenshot.jpg" alt="Grom's home screen: playlists, mixes and albums on black">

# Grom

Fast, sleek, OLED monochrome music streaming app, on its own or with your own server — Rust (`axum`) backend + TypeScript (`React + Vite + Tailwind`) frontend, with a native **Rust desktop app** (`tao` + `wry`) and an **Android APK**.

## Just play music

The desktop, Android and iPhone apps ask how you want to listen: **Sign in with publik** or **Use your own server**.

With a [publik](https://publikhq.com) account you search, play, download and make playlists right away, with no server. The backend runs inside the app, reachable only from that device, and the library is saved in the app's data folder (`library.db`). Pasted YouTube links need `yt-dlp`, so they work on a computer that has it installed, or through a server.

To have the same playlists, likes, albums and artists on another device, open **Settings → Sync & Storage** and press **Get a code**. Scan the QR code with your phone's camera, or type the code on the other device. It's free. The code encrypts the library before it leaves your device, so the sync server only holds data it can't read; anyone with the code can see and change the library. Downloads and play history stay on their device. The sync server deletes a library that no device has opened for 400 days (30 days if it was only used on one day); the devices keep theirs. The sync server is `sync/worker.js` on Cloudflare's free plan: deploy your own with `npx wrangler deploy` in `sync/` and build the apps with its address as `GROM_SYNC_URL`. Apps built without one don't sync.

Host your own server (below) to share Grom with other people or to use it without a publik account. The library on your device is not copied to the server. The web app always runs from a server.

## Self-hosted server & Jellyfin-style login

The apps ask, if you choose **Use your own server**, for your self-hosted Grom server address on first launch (e.g., `http://192.168.0.15:3002`, your Tailscale IP `http://100.x.x.x:3002`, or a public domain), verify `/api/health`, remember recent servers, and then sign you in with your Grom credentials. You can switch servers anytime from the login screen or the profile menu.

[SETUP.md](SETUP.md) explains how to run the server. By default it only answers on the machine it runs on, and the first account needs the setup code from its log. Use Tailscale or HTTPS to reach it from other devices: over plain `http://`, others on the network can read passwords.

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

Builds and signs `/data/grom/android/grom.apk` using the local Android SDK (`build-tools/36.0.0`, `platforms/android-36`, `jdk-21`), the NDK (`ANDROID_NDK_HOME`) and Rust with the `aarch64-linux-android`, `armv7-linux-androideabi` and `x86_64-linux-android` targets:
```bash
cd /data/grom/web && bun run build
/data/grom/android/build-apk.sh
```

## iPhone app

Each release has `grom-ios.ipa` (iOS 16 or later). It is not signed by Apple, so it is installed with your own Apple ID. With a free one, Apple makes it expire after 7 days unless something renews it. [SideStore](https://docs.sidestore.io/docs/installation/prerequisites) does that on the iPhone, in the background, and updates Grom too:

1. Install SideStore with its guide. You need a computer (Linux, Mac or Windows) only this once.
2. In SideStore, open **Sources**, add the address below, and install Grom from it.
3. Leave **Background Refresh** on in SideStore's settings, and LocalDevVPN connected.

```
https://github.com/reivering/grom/releases/latest/download/altstore.json
```

The same address works in AltStore, which renews apps while its AltServer runs on a computer on your Wi-Fi. Without either, reinstall every 7 days: `xtool install grom-ios.ipa` on Linux, or Sideloadly on Mac and Windows.

To build it on a Mac with Xcode: `cd web && bun run build`, then `ios/build-ipa.sh`.

## Using Grom responsibly

Grom is a personal, self-hosted player. Run it for yourself and people you know, not as a public service:

- **Keep your server private.** Reach it over your home network or Tailscale. Nobody can sign up on their own; the admin adds each account.
- **Don't run a public Grom server, and don't charge for access to one.**
- Music you play is fetched from third-party services, so their terms and your local copyright law apply to how you use it.

## Is it legal?

Grom is independent open-source software. The project hosts no music and runs no service: each person runs Grom on their own computer or server, for themselves or their own accounts. Grom is not affiliated with, endorsed by or connected to Spotify, YouTube, Google, Deezer or any other company whose services it talks to; their names appear only to describe compatibility. Whether and how you use Grom is up to you, in line with the laws and terms that apply where you live.
