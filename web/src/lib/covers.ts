/**
 * Which pictures may be shown. A cover address can come from somebody else (an imported CSV, a
 * synced library), and an <img> requests whatever it holds: a device on the home network, a page
 * that counts visits, or one of the app's own addresses.
 */
import { getServerUrl } from '../api';

// The same list as the server's (backend/src/limits.rs, safe_cover).
const HOSTS = [
  'dzcdn.net',
  'api.deezer.com',
  'scdn.co',
  'spotifycdn.com',
  'ytimg.com',
  'googleusercontent.com',
  'ggpht.com',
];

/** The address if it's from a music service, else null: then the server looks for a cover. */
export function safeCover(raw?: string | null): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw); // throws for a relative one, which would be Grom's own
    const known = HOSTS.some((h) => url.hostname === h || url.hostname.endsWith(`.${h}`));
    return url.protocol === 'https:' && known && !url.port && !url.username ? url.href : null;
  } catch {
    return null;
  }
}

/** `safeCover`, and what Grom itself makes: pictures kept on this device, and the server's own. */
export function showableCover(src?: string | null): string | null {
  if (!src) return null;
  if (src.startsWith('blob:') || src.startsWith(`${getServerUrl()}/api/artwork?`)) return src;
  return safeCover(src);
}

const TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];

/**
 * The picture under the type its first bytes say, or null if it's none of these. An SVG can hold a
 * script, which would run as Grom once somebody opens the picture in a tab of its own.
 */
export async function pictureOnly(blob: Blob | null | undefined): Promise<Blob | null> {
  if (!blob) return null;
  const b = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  const text = String.fromCharCode(...b);
  const type =
    b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff
      ? 'image/jpeg'
      : text.startsWith('\x89PNG')
        ? 'image/png'
        : text.startsWith('GIF8')
          ? 'image/gif'
          : text.startsWith('RIFF') && text.slice(8, 12) === 'WEBP'
            ? 'image/webp'
            : null;
  return type && blob.slice(0, blob.size, type);
}

/** An address for a picture kept on this device. Ones from before `pictureOnly` can have any type. */
export function pictureUrl(blob: Blob): string {
  return URL.createObjectURL(TYPES.includes(blob.type) ? blob : blob.slice(0, blob.size, 'image/jpeg'));
}
