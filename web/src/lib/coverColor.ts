import { useEffect, useState } from 'react';
import { showableCover } from './covers';

const cache = new Map<string, string>();
const FALLBACK = 'rgb(64, 64, 64)';

/** Average the cover's pixels (weighted towards saturated ones) and clamp the
 * lightness so white text always stays readable on top. */
function extract(img: HTMLImageElement): string {
  const size = 24;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return FALLBACK;
  ctx.drawImage(img, 0, 0, size, size);
  const { data } = ctx.getImageData(0, 0, size, size);
  let r = 0;
  let g = 0;
  let b = 0;
  let total = 0;
  for (let i = 0; i < data.length; i += 4) {
    const pr = data[i];
    const pg = data[i + 1];
    const pb = data[i + 2];
    const max = Math.max(pr, pg, pb);
    const min = Math.min(pr, pg, pb);
    const sat = max === 0 ? 0 : (max - min) / max;
    const lum = (max + min) / 510;
    // Favour colourful mid-tone pixels; near-black/near-white count little.
    const w = 0.15 + sat * 2 * (1 - Math.abs(lum - 0.5) * 1.4);
    if (w <= 0) continue;
    r += pr * w;
    g += pg * w;
    b += pb * w;
    total += w;
  }
  if (total === 0) return FALLBACK;
  r /= total;
  g /= total;
  b /= total;

  // Convert to HSL and clamp lightness into a readable band.
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h /= 6;
  }
  const outL = Math.min(0.34, Math.max(0.2, l));
  const outS = Math.min(0.6, s);
  return `hsl(${Math.round(h * 360)}, ${Math.round(outS * 100)}%, ${Math.round(outL * 100)}%)`;
}

export function useCoverColor(cover: string | null | undefined): string {
  const url = showableCover(cover);
  const [color, setColor] = useState<string>(() => (url && cache.get(url)) || FALLBACK);

  useEffect(() => {
    if (!url) {
      setColor(FALLBACK);
      return;
    }
    const cached = cache.get(url);
    if (cached) {
      setColor(cached);
      return;
    }
    let cancelled = false;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.onload = () => {
      let c = FALLBACK;
      try {
        c = extract(img);
      } catch {
        // tainted canvas (no CORS) -> keep fallback
      }
      cache.set(url, c);
      if (!cancelled) setColor(c);
    };
    img.onerror = () => {
      cache.set(url, FALLBACK);
      if (!cancelled) setColor(FALLBACK);
    };
    img.src = url;
    return () => {
      cancelled = true;
    };
  }, [url]);

  return color;
}
