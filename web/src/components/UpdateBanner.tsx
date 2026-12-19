import { useEffect, useState } from 'react';
import { X } from 'lucide-react';

type Native = { appVersion?: () => string; checkUpdate?: () => void; installUpdate?: (url: string) => void };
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
    if (!current || !native?.checkUpdate) return;
    const w = window as unknown as { __gromLatest?: (tag: string) => void; __gromUpdate?: () => void };
    w.__gromLatest = (tag) => {
      const version = tag.replace(/^v/, '');
      if (!isNewer(version, current) || localStorage.getItem(DISMISSED_KEY) === version) return;
      setUpdate({ version, url: `https://github.com/reivering/grom/releases/download/${tag}/grom-android.apk` });
    };
    w.__gromUpdate = () => setBusy(false);
    native.checkUpdate();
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
