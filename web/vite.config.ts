import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// A second lock on the page, in case something foreign ever gets into it: only Grom's own files run
// as scripts. The apps serve the page from grom://, which 'self' doesn't cover everywhere. Pictures,
// songs and requests may go anywhere because the server can be at any address.
const CSP = [
  "default-src 'self' grom:",
  "script-src 'self' grom:",
  "worker-src 'self' grom: blob:",
  "style-src 'self' grom: 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' grom: https://fonts.gstatic.com",
  "img-src 'self' grom: blob: data: http: https:",
  "media-src 'self' grom: blob: data: http: https:",
  "connect-src 'self' grom: blob: data: http: https:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self' grom:",
].join('; ');

export default defineConfig({
  base: './',
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'grom-csp',
      apply: 'build', // the dev server puts scripts of its own into the page
      transformIndexHtml: () => [
        { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP }, injectTo: 'head-prepend' },
      ],
    },
  ],
  server: {
    port: 5173,
    host: true,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:3002",
        changeOrigin: true,
        // The server lets only its own pages sign in, and to it this one is somewhere else.
        configure: (proxy) => proxy.on('proxyReq', (req) => req.removeHeader('origin')),
      },
    },
  },
});
