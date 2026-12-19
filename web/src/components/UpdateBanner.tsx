import { useEffect, useState } from 'react';
import { X } from 'lucide-react';

type Native = { appVersion?: () => string; installUpdate?: (url: string) => void };
const RELEASE_API = 'https://api.github.com/repos/reivering/grom/releases/latest';
const DISMISSED_KEY = 'grom_update_dismissed';

/** True when version a is newer than b ("0.2.10" > "0.2.9"). */
export function isNewer(a: string, b: string): boolean {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0;
  }
  return false;
}

// Android app only: the APK bundles the web UI, so new features need a new APK.
export function UpdateBanner() {
  const [update, setUpdate] = useState<{ version: string; url: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const native = (window as unknown as { GromNative?: Native }).GromNative;
    const current = native?.appVersion?.();
    if (!current || !native?.installUpdate) return;
    fetch(RELEASE_API)
      .then((r) => (r.ok ? r.json() : null))
      .then((rel: { tag_name?: string; assets?: { name: string; browser_download_url: string }[] } | null) => {
        const version = rel?.tag_name?.replace(/^v/, '');
        const apk = rel?.assets?.find((a) => a.name.endsWith('.apk'));
        if (!version || !apk || !isNewer(version, current)) return;
        if (localStorage.getItem(DISMISSED_KEY) === version) return;
        setUpdate({ version, url: apk.browser_download_url });
      })
      .catch(() => {}); // offline: try again next launch
    (window as unknown as { __gromUpdate?: () => void }).__gromUpdate = () => setBusy(false);
  }, []);

  if (!update) return null;
  return (
    <div className="flex items-center gap-3 px-4 py-3 bg-white text-black text-sm">
      <p className="flex-1 leading-snug"><b>Grom {update.version}</b> is available</p>
      <button
        disabled={busy}
        className="px-3 py-1.5 rounded-full bg-black text-white font-semibold disabled:opacity-50"
        onClick={() => {
          setBusy(true);
          (window as unknown as { GromNative: Native }).GromNative.installUpdate!(update.url);
        }}
      >
        {busy ? 'Downloading…' : 'Update'}
      </button>
      <button
        aria-label="Dismiss"
        className="p-1"
        onClick={() => { localStorage.setItem(DISMISSED_KEY, update.version); setUpdate(null); }}
      >
        <X className="w-5 h-5" />
      </button>
    </div>
  );
}
