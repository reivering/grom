import { useState } from 'react';
import { Share, X } from 'lucide-react';
import { isNativeApp } from '../api';

const DISMISSED_KEY = 'grom_install_banner_dismissed';

// iOS has no install prompt, so tell Safari users how to add Grom to the Home Screen.
function shouldShow(): boolean {
  const iOS = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1); // iPadOS reports itself as a Mac
  const installed = (navigator as { standalone?: boolean }).standalone === true ||
    matchMedia('(display-mode: standalone)').matches;
  return iOS && !installed && !isNativeApp() && !localStorage.getItem(DISMISSED_KEY);
}

export function InstallBanner() {
  const [show, setShow] = useState(shouldShow);
  if (!show) return null;
  return (
    <div className="flex items-center gap-3 px-4 py-3 bg-white text-black text-sm">
      <img src="/apple-touch-icon.png" alt="" className="w-9 h-9 rounded-lg" />
      <p className="flex-1 leading-snug">
        <b>Install Grom:</b> tap <Share className="inline w-4 h-4 -mt-1" aria-label="Share" /> then <b>Add to Home Screen</b>
      </p>
      <button
        aria-label="Dismiss"
        className="p-1"
        onClick={() => { localStorage.setItem(DISMISSED_KEY, '1'); setShow(false); }}
      >
        <X className="w-5 h-5" />
      </button>
    </div>
  );
}
