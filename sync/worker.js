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

export default {
  async fetch(request, env) {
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
