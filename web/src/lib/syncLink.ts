/**
 * A sync code from a scanned QR code: the phone app opens this page with #sync=<code>. Kept until
 * the person decides, because signing in for the first time loads the page again.
 */
const KEY = 'grom_sync_link';
const EVENT = 'grom-sync-link';

function read() {
  const code = new URLSearchParams(window.location.hash.slice(1)).get('sync');
  if (!code) return;
  // A whole code, and nothing else that a link may hold.
  if (/^[0-9a-z]{20}$/i.test(code.replace(/[\s-]/g, ''))) sessionStorage.setItem(KEY, code);
  window.history.replaceState(null, '', window.location.pathname + window.location.search);
  window.dispatchEvent(new Event(EVENT));
}
read();
window.addEventListener('hashchange', read);

export const scannedCode = () => sessionStorage.getItem(KEY) ?? '';
export const forgetScannedCode = () => sessionStorage.removeItem(KEY);

/** Runs `then` now if a code is waiting, and for every later one. */
export function onScannedCode(then: () => void): () => void {
  if (scannedCode()) then();
  window.addEventListener(EVENT, then);
  return () => window.removeEventListener(EVENT, then);
}
