// The sync server for the library inside the apps (backend/src/sync.rs), on Cloudflare's free plan.
// One object per library. It holds encrypted bytes and can't read them; it doesn't know whose they are.
import { DurableObject } from 'cloudflare:workers';

const MAX_BYTES = 1_500_000; // one stored value can be 2 MB
const NEW_PER_DAY = 20;

const refuse = (status, error) => Response.json({ error }, { status });

export class Library extends DurableObject {
  async fetch(request) {
    const { storage } = this.ctx;
    if (request.method === 'GET') {
      const tag = await storage.get('tag');
      if (!tag) return refuse(404, 'Nothing synced yet');
      if (request.headers.get('if-none-match') === tag) return new Response(null, { status: 304 });
      return new Response(await storage.get('blob'), {
        headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' },
      });
    }
    const blob = await request.arrayBuffer();
    if (blob.byteLength > MAX_BYTES) return refuse(413, 'This library is too big to sync');
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', blob));
    const tag = [...hash].map((b) => b.toString(16).padStart(2, '0')).join('');
    // If-Match names the version the new one was made from ("none" for the first), so a device never
    // overwrites what another one saved in between. Nothing else runs here between this and the put.
    if (request.headers.get('if-match') !== ((await storage.get('tag')) ?? 'none')) return new Response(null, { status: 412 });
    await storage.put({ tag, blob });
    return new Response(null, { status: 204 });
  }
}

/** Counts one visitor's new libraries for a day, then forgets the visitor. */
export class Visitor extends DurableObject {
  async mayStart() {
    const { storage } = this.ctx;
    const count = ((await storage.get('count')) ?? 0) + 1;
    if (count === 1) await storage.setAlarm(Date.now() + 86_400_000);
    if (count <= NEW_PER_DAY) await storage.put('count', count);
    return count <= NEW_PER_DAY;
  }
  async alarm() {
    await this.ctx.storage.deleteAll();
  }
}

// Where a scanned QR code leads: the phone's browser opens this and hands the code to the app. The
// code follows the #, which a browser never sends, so this server doesn't see it.
const LINK_PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Sync Grom</title><style>
body{margin:0;min-height:100vh;display:grid;place-content:center;gap:16px;padding:24px;box-sizing:border-box;background:#000;color:#fff;font:16px/1.5 system-ui,sans-serif;text-align:center}
h1{margin:0;font-size:26px}p{margin:0;color:#a7a7a7;max-width:340px}#code{color:#fff;font-weight:600;letter-spacing:.05em}
.open{justify-self:center;padding:14px 28px;border-radius:99px;background:#fff;color:#000;font-weight:600;text-decoration:none}a{color:#fff}
</style><h1>Sync this phone</h1><p id="code"></p><a class="open" id="open">Open in Grom</a>
<p>Nothing happens? <a href="https://github.com/reivering/grom/releases/latest">Get Grom</a>, then scan the QR code again.</p>
<script>
const code = location.hash.slice(1);
if (/^[0-9A-Z]{4}(-[0-9A-Z]{4}){4}$/.test(code)) {
  document.getElementById('code').textContent = code;
  document.getElementById('open').href = 'grom://sync/' + code;
} else {
  document.getElementById('open').remove();
  document.getElementById('code').textContent = 'This link has no sync code in it. Scan the QR code in Grom again.';
}
</script></html>`;

export default {
  async fetch(request, env) {
    if (request.method === 'GET' && new URL(request.url).pathname === '/link') {
      return new Response(LINK_PAGE, {
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'referrer-policy': 'no-referrer',
          'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
        },
      });
    }
    const id = new URL(request.url).pathname.match(/^\/api\/sync\/([0-9a-f]{64})$/)?.[1];
    if (!id || !['GET', 'PUT'].includes(request.method)) return refuse(404, 'Not found');
    if (Number(request.headers.get('content-length')) > MAX_BYTES) return refuse(413, 'This library is too big to sync');
    if (request.method === 'PUT' && request.headers.get('if-match') === 'none') {
      const visitor = env.VISITORS.getByName(request.headers.get('cf-connecting-ip') ?? '');
      if (!(await visitor.mayStart())) return refuse(429, 'Too many new sync codes today. Try again tomorrow');
    }
    return env.LIBRARIES.getByName(id).fetch(request);
  },
};
