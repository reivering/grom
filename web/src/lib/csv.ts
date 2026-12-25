import type { Track } from '../types';
import { safeCover } from './covers';

export interface ParsedCsvTrack {
  track: Track;
  liked_at?: number;
}

export interface ParsedCsvFile {
  fileName: string;
  suggestedTitle: string;
  looksLikeLikedSongs: boolean;
  items: ParsedCsvTrack[];
}

/**
 * RFC-4180 compliant CSV parser that handles quoted fields, escaped quotes (""),
 * embedded commas/newlines, and UTF-8 BOM.
 */
function parseCsvRows(raw: string): string[][] {
  const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some((cell) => cell.trim() !== '')) rows.push(row);
      row = [];
    } else if (ch === '\n') {
      row.push(field);
      field = '';
      if (row.some((cell) => cell.trim() !== '')) rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some((cell) => cell.trim() !== '')) rows.push(row);
  }

  return rows;
}

function findColumn(headers: string[], candidates: string[]): number {
  const normalized = headers.map((h) => h.trim().toLowerCase());
  for (const cand of candidates) {
    const idx = normalized.indexOf(cand);
    if (idx !== -1) return idx;
  }
  return -1;
}

function extractSpotifyId(uri?: string): string | null {
  if (!uri) return null;
  const trimmed = uri.trim();
  const uriMatch = trimmed.match(/spotify:track:([A-Za-z0-9]+)/);
  if (uriMatch) return uriMatch[1];
  const urlMatch = trimmed.match(/open\.spotify\.com\/track\/([A-Za-z0-9]+)/);
  if (urlMatch) return urlMatch[1];
  return null;
}

function formatFilenameAsTitle(fileName: string): string {
  return fileName
    .replace(/\.csv$/i, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseMusicCsv(fileName: string, content: string): ParsedCsvFile {
  const rows = parseCsvRows(content);
  if (rows.length < 2) {
    throw new Error(`"${fileName}" does not contain any track rows.`);
  }

  const headers = rows[0];
  const colUri = findColumn(headers, ['track uri', 'spotify uri', 'uri', 'track url', 'url']);
  const colTitle = findColumn(headers, ['track name', 'title', 'track', 'song', 'name']);
  const colArtist = findColumn(headers, [
    'artist name(s)',
    'artist name',
    'artists',
    'artist',
    'creator',
  ]);
  const colAlbum = findColumn(headers, ['album name', 'album']);
  const colDurationMs = findColumn(headers, ['duration (ms)', 'duration_ms', 'duration ms']);
  const colDurationSec = findColumn(headers, ['duration (s)', 'duration_sec', 'duration']);
  const colAddedAt = findColumn(headers, ['added at', 'added_at', 'date added']);
  const colCover = findColumn(headers, ['album image url', 'cover url', 'image url', 'cover']);

  if (colTitle === -1) {
    throw new Error(
      `"${fileName}" is missing a "Track Name" or "Title" column.`
    );
  }

  const items: ParsedCsvTrack[] = [];

  for (let r = 1; r < rows.length; r++) {
    const cols = rows[r];
    const title = (cols[colTitle] ?? '').trim();
    if (!title) continue;

    const rawArtist = colArtist !== -1 ? (cols[colArtist] ?? '').trim() : '';
    // Exportify separates multiple artists with semicolons
    const artist = rawArtist
      ? rawArtist
          .split(';')
          .map((a) => a.trim())
          .filter(Boolean)
          .join(', ')
      : 'Unknown Artist';

    const album = colAlbum !== -1 ? (cols[colAlbum] ?? '').trim() || null : null;
    const uri = colUri !== -1 ? (cols[colUri] ?? '').trim() : '';
    const spotifyId = extractSpotifyId(uri);

    let durationSec: number | null = null;
    if (colDurationMs !== -1 && cols[colDurationMs]) {
      const ms = Number(cols[colDurationMs]);
      if (Number.isFinite(ms) && ms > 0) durationSec = Math.round(ms / 1000);
    } else if (colDurationSec !== -1 && cols[colDurationSec]) {
      const raw = cols[colDurationSec].trim();
      if (raw.includes(':')) {
        const [m, s] = raw.split(':').map(Number);
        if (Number.isFinite(m) && Number.isFinite(s)) durationSec = m * 60 + s;
      } else {
        const num = Number(raw);
        if (Number.isFinite(num) && num > 0) {
          durationSec = num > 36000 ? Math.round(num / 1000) : Math.round(num);
        }
      }
    }

    let likedAt: number | undefined;
    if (colAddedAt !== -1 && cols[colAddedAt]) {
      const parsed = Date.parse(cols[colAddedAt].trim());
      if (Number.isFinite(parsed)) {
        likedAt = Math.floor(parsed / 1000);
      }
    }

    const coverUrl = colCover !== -1 ? safeCover((cols[colCover] ?? '').trim()) : null;
    const id = spotifyId
      ? `spotify:${spotifyId}`
      : `csv:${artist.toLowerCase()}:${title.toLowerCase()}`;

    items.push({
      track: {
        id,
        title,
        artist,
        album,
        duration_sec: durationSec,
        cover_url: coverUrl,
        source: spotifyId ? 'spotify' : 'csv',
        source_url: spotifyId ? `https://open.spotify.com/track/${spotifyId}` : null,
        youtube_id: null,
        spotify_id: spotifyId,
      },
      liked_at: likedAt,
    });
  }

  const suggestedTitle = formatFilenameAsTitle(fileName) || 'Imported Playlist';
  const looksLikeLikedSongs = /^liked[\s_-]*songs$/i.test(suggestedTitle);

  return {
    fileName,
    suggestedTitle,
    looksLikeLikedSongs,
    items,
  };
}
