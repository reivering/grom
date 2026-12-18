export function formatTime(seconds?: number | null): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export function getTimeGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

export interface SyncedLine {
  time: number;
  text: string;
}

const LRC_TIME_RE = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g;

export function parseLrc(lrc: string): SyncedLine[] {
  const lines: SyncedLine[] = [];
  for (const rawLine of lrc.split(/\r?\n/)) {
    const matches = [...rawLine.matchAll(LRC_TIME_RE)];
    if (matches.length === 0) continue;
    const text = rawLine.replace(LRC_TIME_RE, '').trim();
    for (const m of matches) {
      const mins = Number(m[1]);
      const secs = Number(m[2]);
      const fracStr = m[3] ?? '0';
      const frac = Number(fracStr) / Math.pow(10, fracStr.length);
      lines.push({ time: mins * 60 + secs + frac, text });
    }
  }
  return lines.sort((a, b) => a.time - b.time);
}

export function formatCodecBadge(contentType?: string | null): string | null {
  if (!contentType) return null;
  const ct = contentType.toLowerCase();
  if (ct.includes('webm') || ct.includes('opus')) return 'Opus';
  if (ct.includes('ogg') || ct.includes('vorbis')) return 'Vorbis';
  if (ct.includes('mp4') || ct.includes('m4a') || ct.includes('aac')) return 'AAC';
  if (ct.includes('mpeg') || ct.includes('mp3')) return 'MP3';
  if (ct.includes('flac')) return 'FLAC';
  return null;
}
