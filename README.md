<img src="assets/icon.svg" width="64" height="64" alt="">

# Grom

Fast, sleek, self-hosted live music streaming app — Rust (`axum`) backend + TypeScript (`React + Vite + Tailwind`) frontend.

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

## Production single-server mode

Build the frontend, then serve it directly from the Rust binary:
```bash
cd /data/grom/web && bun run build
cd /data/grom/backend && GROM_STATIC_DIR=../web/dist cargo run --release
```
