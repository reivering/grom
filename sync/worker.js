// The sync server for the library inside the apps (backend/src/sync.rs), on Cloudflare's free plan.
// One object per library. It holds encrypted bytes and can't read them; it doesn't know whose they are.
import { DurableObject } from 'cloudflare:workers';

const MAX_BYTES = 1_500_000; // one stored value can be 2 MB
const DAY = 86_400_000;
// Bytes that new and growing libraries may add in a day: from one visitor, and from everyone (the
// free plan stores 5 GB). Both fill up again all the time, so nobody waits a whole day.
const PER_VISITOR = 10_000_000;
const IN_ALL = 100_000_000;
const FREE_GROWTH = 65_536; // saves asking for every new song
const MIN_COST = 16_384;
// Days until a library nobody opened is deleted. Every device has its own copy, so this only ends
// codes that nobody uses.
const KEEP_UNUSED = 30;
const KEEP_USED = 400;

const refuse = (status, error) => Response.json({ error }, { status });

/** One home, not one address: an IPv6 connection comes with 2^64 of them. */
export function visitorOf(request) {
  const ip = request.headers.get('cf-connecting-ip') ?? '';
  if (!ip.includes(':')) return ip;
  const [start, end] = ip.split('::').map((part) => part.split(':').filter(Boolean));
  const groups = end ? [...start, ...Array(Math.max(0, 8 - start.length - end.length)).fill('0'), ...end] : start;
  return groups.slice(0, 4).map((g) => g.toLowerCase().replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

/** The body, or null if it's longer than a library may be, whatever length it claims. */
async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_BYTES) return null;
    chunks.push(chunk);
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}

export class Library extends DurableObject {
  async fetch(request) {
    const { storage } = this.ctx;
    if (request.method === 'GET') {
      const tag = await storage.get('tag');
      if (!tag) return refuse(404, 'Nothing synced yet');
      await this.used();
      if (request.headers.get('if-none-match') === tag) return new Response(null, { status: 304 });
      return new Response(await storage.get('blob'), {
        headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' },
      });
    }
    // If-Match names the version the new one was made from ("none" for the first), so a device never
    // overwrites what another one saved in between.
    const from = request.headers.get('if-match');
    const outdated = async () => from !== ((await storage.get('tag')) ?? 'none');
    const conflict = () => new Response(null, { status: 412 });
    if (await outdated()) return conflict(); // before reading anything
    const blob = await readBody(request);
    if (!blob) return refuse(413, 'This library is too big to sync');

    const paid = (await storage.get('paid')) ?? (await storage.get('blob'))?.byteLength ?? 0;
    const grown = blob.byteLength - paid;
    const charge = from === 'none' || grown > FREE_GROWTH;
    const cost = Math.max(grown, MIN_COST);
    const mine = this.env.VISITORS.getByName(visitorOf(request));
    const all = this.env.VISITORS.getByName('everyone');
    if (charge) {
      if (!(await mine.take(cost, PER_VISITOR))) {
        return refuse(429, 'Too much new from this network. Try again in a while');
      }
      if (!(await all.take(cost, IN_ALL))) {
        await mine.take(-cost, PER_VISITOR);
        return refuse(429, 'The sync server is full for now. Try again later');
      }
    }
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', blob));
    // Another device may have saved meanwhile. Nothing else runs between this and the put.
    if (await outdated()) {
      if (charge) await Promise.all([mine.take(-cost, PER_VISITOR), all.take(-cost, IN_ALL)]);
      return conflict();
    }
    const tag = [...hash].map((b) => b.toString(16).padStart(2, '0')).join('');
    await storage.put({ tag, blob, paid: charge ? blob.byteLength : paid });
    await this.used();
    return new Response(null, { status: 204 });
  }

  /** Puts off the end, at most once a day. */
  async used() {
    const { storage } = this.ctx;
    const today = Math.floor(Date.now() / DAY);
    const { first = today, last } = (await storage.get('days')) ?? {};
    if (last === today) return;
    await storage.put('days', { first, last: today });
    await storage.setAlarm(Date.now() + (today === first ? KEEP_UNUSED : KEEP_USED) * DAY);
  }

  async alarm() {
    await this.ctx.storage.deleteAll();
  }
}

/** What one visitor, or everyone together, may still store: fills up again over time. */
export class Visitor extends DurableObject {
  /** False if there isn't enough left of a day's size. A negative cost gives back. */
  async take(cost, size) {
    const { storage } = this.ctx;
    const now = Date.now();
    const { left, at } = (await storage.get('bucket')) ?? { left: size, at: now };
    const full = Math.min(size, left + ((now - at) * size) / DAY);
    if (full < cost) return false;
    await storage.put('bucket', { left: full - cost, at: now });
    await storage.setAlarm(now + DAY); // full again by then: forget the visitor
    return true;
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
<p>Your phone may ask first. If it names another app than Grom, cancel, and type the code in Grom under Settings, Sync &amp; Storage.</p>
<p>Nothing happens? <a href="https://github.com/reivering/grom/releases/latest">Get Grom</a>, then scan the QR code again.</p>
<script>
const code = location.hash.slice(1);
if (/^[0-9A-Z]{4}(-[0-9A-Z]{4}){4}$/.test(code)) {
  document.getElementById('code').textContent = code;
  // The code opens the library, and any app can say that it opens grom:// links. Android can be told
  // which app is meant.
  document.getElementById('open').href = /Android/.test(navigator.userAgent)
    ? 'intent://sync/' + code + '#Intent;scheme=grom;package=lol.cyril.grom;S.browser_fallback_url=' +
      encodeURIComponent('https://github.com/reivering/grom/releases/latest') + ';end'
    : 'grom://sync/' + code;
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
    // Before anything that counts towards what all users share.
    const { success } = await env.REQUESTS.limit({ key: visitorOf(request) });
    if (!success) return refuse(429, 'Too many requests. Try again in a minute');
    return env.LIBRARIES.getByName(id).fetch(request);
  },
};
