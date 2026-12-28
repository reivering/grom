import Hls from 'hls.js';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { prewarmTrack } from '../lib/prewarm';
import { getDownloadedAudioUrl, isDownloaded } from '../lib/downloads';
import { api, buildHlsUrl, buildStreamUrl, getTrackCoverUrl } from '../api';
import { getDeviceAudioUrl, isDeviceTrack } from '../lib/localFiles';
import { formatCodecBadge } from '../lib/format';
import type { Track } from '../types';
import { useLibrary } from './LibraryContext';

export type RepeatMode = 'off' | 'all' | 'one';

interface PlayerContextValue {
  currentTrack: Track | null;
  queue: Track[];
  currentIndex: number;
  isPlaying: boolean;
  isBuffering: boolean;
  volume: number;
  muted: boolean;
  shuffle: boolean;
  /** Page whose radio is playing, e.g. `playlist:<id>`, so its button can show it. */
  radioFrom: string | null;
  repeat: RepeatMode;
  autoplay: boolean;
  isFetchingAutoplay: boolean;
  codecLabel: string | null;
  error: string | null;
  playTrack: (track: Track, list?: Track[], index?: number) => void;
  playList: (tracks: Track[], startIndex?: number, shuffled?: boolean) => void;
  togglePlay: () => void;
  next: () => void;
  prev: () => void;
  seek: (seconds: number) => void;
  setVolume: (vol: number) => void;
  toggleMute: () => void;
  toggleShuffle: () => void;
  cycleRepeat: () => void;
  toggleAutoplay: () => void;
  enqueue: (track: Track) => void;
  playNext: (track: Track) => void;
  /** Radio from one song, or from a playlist/album: plays now, followed by songs that sound like it. */
  startRadio: (seed: Track | Track[], from?: string) => void;
  removeFromQueue: (index: number) => void;
  moveInQueue: (from: number, to: number) => void;
  jumpToQueueIndex: (index: number) => void;
  clearUpcoming: () => void;
}

interface PlayerProgressValue {
  currentTime: number;
  duration: number;
}

/** Cover for the Android media notification: an http(s) URL Android fetches itself, or for
 *  on-device covers (blob:) a small JPEG data URL. */
/** Fisher–Yates: a fair, repeat-free order. */
export function shuffled<T>(items: T[]): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Queue that plays `tracks[idx]` now and the rest in a random order after it. */
function shuffledFrom(tracks: Track[], idx: number): Track[] {
  return [tracks[idx], ...shuffled(tracks.filter((_, i) => i !== idx))];
}

async function nativeArtFor(track: Track): Promise<string> {
  const url = getTrackCoverUrl(track);
  if (!url) return '';
  if (!url.startsWith('blob:') && !url.startsWith('data:')) {
    try {
      return new URL(url, window.location.href).href;
    } catch {
      return '';
    }
  }
  try {
    const bmp = await createImageBitmap(await (await fetch(url)).blob());
    const size = Math.min(512, Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    c.getContext('2d')!.drawImage(bmp, 0, 0, size, size);
    return c.toDataURL('image/jpeg', 0.9);
  } catch {
    return '';
  }
}

const PlayerContext = createContext<PlayerContextValue | null>(null);
const PlayerProgressContext = createContext<PlayerProgressValue>({ currentTime: 0, duration: 0 });

// ~2 minutes of retries (1s, 2s, 4s, 8s, then every 10s) before giving up on a stream.
const MAX_RECOVERY_ATTEMPTS = 15;
// A stream stuck buffering this long with no error is treated as a dropped connection.
const STALL_TIMEOUT_MS = 20000;

export const PlayerProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { recordPlay } = useLibrary();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  // Stream recovery state (see loadAndPlay)
  const loadIdRef = useRef(0);
  const wantPlayRef = useRef(false);
  const resumeAtRef = useRef(0);
  const recoverRef = useRef<(() => void) | null>(null);
  const seekTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const recoveryRef = useRef<{ attempts: number; timer: ReturnType<typeof setTimeout> | null; recorded: boolean; mediaFixes: number }>(
    { attempts: 0, timer: null, recorded: false, mediaFixes: 0 }
  );

  const [queue, setQueue] = useState<Track[]>([]);
  const [currentIndex, setCurrentIndex] = useState<number>(-1);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolumeState] = useState<number>(() => {
    const saved = localStorage.getItem('grom_volume');
    return saved ? Math.min(1, Math.max(0, Number(saved))) : 0.85;
  });
  const [muted, setMuted] = useState(false);
  const [shuffle, setShuffle] = useState(false);
  const [radioFrom, setRadioFrom] = useState<string | null>(null);
  // Queue order before shuffle was turned on, restored when it's turned off.
  const unshuffledRef = useRef<Track[] | null>(null);
  const [repeat, setRepeat] = useState<RepeatMode>('off');
  const [autoplay, setAutoplay] = useState<boolean>(() => {
    const saved = localStorage.getItem('grom_autoplay');
    return saved === null ? true : saved === 'true';
  });
  const [isFetchingAutoplay, setIsFetchingAutoplay] = useState(false);
  const autoplayFetchingRef = useRef(false);
  const [codecLabel, setCodecLabel] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const currentTrack = currentIndex >= 0 && currentIndex < queue.length ? queue[currentIndex] : null;

  // Keep refs for event listeners
  const stateRef = useRef({ queue, currentIndex, shuffle, repeat, autoplay });
  stateRef.current = { queue, currentIndex, shuffle, repeat, autoplay };

  // Tracks actually played, so "previous" goes back in time, not up the playlist.
  const historyRef = useRef<Track[]>([]);
  const lastTrackRef = useRef<Track | null>(null);
  const fromPrevRef = useRef(false);
  useEffect(() => {
    const last = lastTrackRef.current;
    if (last && currentTrack && last.id !== currentTrack.id && !fromPrevRef.current) {
      historyRef.current = [...historyRef.current.slice(-99), last];
    }
    fromPrevRef.current = false;
    if (currentTrack) lastTrackRef.current = currentTrack;
  }, [currentTrack]);

  const loadAndPlay = useCallback(
    (track: Track, opts?: { stream?: boolean }) => {
      const audio = audioRef.current;
      if (!audio) return;
      clearTimeout(seekTimerRef.current);
      seekTimerRef.current = undefined;
      setError(null);
      setIsBuffering(true);
      setCurrentTime(0);
      setDuration(track.duration_sec ?? 0);
      setCodecLabel(null);

      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }

      // On-device files and downloaded songs: play straight from local storage.
      const downloaded = !opts?.stream && !isDeviceTrack(track) && isDownloaded(track.id);
      if (isDeviceTrack(track) || downloaded) {
        const id = ++loadIdRef.current;
        // A downloaded song that won't play from the device: stream it instead.
        const streamInstead = () => {
          if (loadIdRef.current === id) loadAndPlay(track, { stream: true });
        };
        recoverRef.current = downloaded ? streamInstead : null;
        wantPlayRef.current = true;
        audio.removeAttribute('src');
        if (downloaded) setCodecLabel('Opus');
        void (downloaded ? getDownloadedAudioUrl(track.id) : getDeviceAudioUrl(track.id)).then((url) => {
          if (loadIdRef.current !== id) return;
          if (!url && downloaded) {
            streamInstead();
            return;
          }
          if (!url) {
            setError('File no longer on this device');
            setIsBuffering(false);
            return;
          }
          audio.src = url;
          audio.load();
          audio
            .play()
            .then(() => {
              setIsPlaying(true);
              if (downloaded) recordPlay(track);
            })
            .catch((err) => {
              if (downloaded && err?.name !== 'AbortError' && err?.name !== 'NotAllowedError') {
                streamInstead();
                return;
              }
              if (err?.name !== 'AbortError') {
                setError('Failed to play local file');
                setIsPlaying(false);
                setIsBuffering(false);
              }
            });
        });
        return;
      }

      // Kick off preresolve in parallel to grab real codec metadata
      api
        .preresolve(track)
        .then((res) => {
          setCodecLabel(formatCodecBadge(res.content_type));
        })
        .catch((err) => {
          // 429: YouTube refuses lookups for now, so retrying the stream can't help. Say so instead.
          if (stale() || err?.status !== 429) return;
          loadIdRef.current += 1; // this attempt is over: its own retries stop too
          if (recoveryRef.current.timer) clearTimeout(recoveryRef.current.timer);
          recoverRef.current = () => loadAndPlay(track); // tapping play asks again
          wantPlayRef.current = false;
          hlsRef.current?.destroy();
          hlsRef.current = null;
          audio.pause();
          audio.removeAttribute('src');
          setIsBuffering(false);
          setIsPlaying(false);
          setError(err.message);
        });

      const loadId = ++loadIdRef.current;
      const rec = recoveryRef.current;
      if (rec.timer) clearTimeout(rec.timer);
      recoveryRef.current = { attempts: 0, timer: null, recorded: false, mediaFixes: 0 };
      wantPlayRef.current = true;
      resumeAtRef.current = 0;
      const stale = () => loadIdRef.current !== loadId;

      const startPlayback = () => {
        if (stale() || !wantPlayRef.current) return;
        audio
          .play()
          .then(() => {
            if (stale()) return;
            setIsPlaying(true);
            if (!recoveryRef.current.recorded) {
              recoveryRef.current.recorded = true;
              recordPlay(track);
            }
          })
          .catch((err) => {
            if (stale() || err?.name === 'AbortError') return;
            setIsPlaying(false);
            setIsBuffering(false);
            // Autoplay blocked (e.g. app in background): just wait for the user to tap play.
            if (err?.name === 'NotAllowedError') return;
            scheduleRecovery();
          });
      };

      // Direct (non-HLS) stream, resuming at `at` seconds.
      const attachDirect = (at: number) => {
        if (hlsRef.current) {
          hlsRef.current.destroy();
          hlsRef.current = null;
        }
        audio.src = buildStreamUrl(track);
        if (at > 0) {
          const seekOnce = () => {
            audio.removeEventListener('loadedmetadata', seekOnce);
            if (!stale()) audio.currentTime = at;
          };
          audio.addEventListener('loadedmetadata', seekOnce);
        }
        audio.load();
        startPlayback();
      };

      // Connection dropped / stream failed mid-song: keep retrying with backoff from where
      // we were, instead of giving up. Mobile networks routinely drop for a minute or so.
      const scheduleRecovery = () => {
        if (stale()) return;
        const r = recoveryRef.current;
        if (r.timer) return; // already scheduled
        if (r.attempts >= MAX_RECOVERY_ATTEMPTS) {
          setIsBuffering(false);
          setIsPlaying(false);
          setError('Connection lost. Tap play to retry');
          return;
        }
        r.attempts += 1;
        setError(null);
        setIsBuffering(true);
        const canNativeHls = !Hls.isSupported() && audio.canPlayType('application/vnd.apple.mpegurl') !== '';
        // If the first attempt failed with an unsupported format or never started, fall back to HLS quickly.
        const firstHlsFallback = !r.recorded && r.attempts === 1 && (Hls.isSupported() || canNativeHls);
        const delay = firstHlsFallback ? 150 : Math.min(1000 * 2 ** (r.attempts - 1), 10000);
        r.timer = setTimeout(() => {
          r.timer = null;
          if (stale()) return;
          if (!navigator.onLine) {
            scheduleRecovery();
            return;
          }
          const at = audio.currentTime > 0 ? audio.currentTime : resumeAtRef.current;
          const hls = hlsRef.current;
          if (hls) {
            hls.startLoad(at);
            startPlayback();
          } else if (firstHlsFallback) {
            if (Hls.isSupported()) {
              attachHls();
            } else {
              // iOS Safari native HLS fallback
              audio.src = buildHlsUrl(track);
              audio.load();
              startPlayback();
            }
          } else {
            attachDirect(at);
          }
        }, delay);
      };
      recoverRef.current = scheduleRecovery;

      // HLS (proxied segments) — backup route if the direct stream can't start.
      const attachHls = () => {
        const hls = new Hls({
          enableWorker: true,
          lowLatencyMode: false,
          // Audio is small (~4 MB for a 4 min song): buffer far ahead so short
          // network drops (or the phone throttling a background app) don't stop playback.
          maxBufferLength: 300,
          maxMaxBufferLength: 600,
          maxBufferSize: 120 * 1000 * 1000,
          backBufferLength: 60,
          startFragPrefetch: true,
          fragLoadPolicy: {
            default: {
              maxTimeToFirstByteMs: 15000,
              maxLoadTimeMs: 60000,
              timeoutRetry: { maxNumRetry: 4, retryDelayMs: 1000, maxRetryDelayMs: 8000 },
              errorRetry: { maxNumRetry: 6, retryDelayMs: 1000, maxRetryDelayMs: 8000 },
            },
          },
        });
        hlsRef.current = hls;
        hls.loadSource(buildHlsUrl(track));
        hls.attachMedia(audio);
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          startPlayback();
        });
        hls.on(Hls.Events.ERROR, (_evt, data) => {
          if (stale() || !data.fatal) return;
          const r = recoveryRef.current;
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            if (data.details === Hls.ErrorDetails.MANIFEST_LOAD_ERROR || data.details === Hls.ErrorDetails.MANIFEST_PARSING_ERROR) {
              // No HLS for this track (or manifest failed): use the direct stream.
              attachDirect(resumeAtRef.current);
            } else {
              scheduleRecovery();
            }
          } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR && r.mediaFixes < 2) {
            r.mediaFixes += 1;
            if (r.mediaFixes === 2) hls.swapAudioCodec();
            hls.recoverMediaError();
          } else {
            attachDirect(audio.currentTime || resumeAtRef.current);
          }
        });
      };

      // Direct stream first: one request, and starts in tens of ms when the server
      // already resolved the track (the next-up track, or a song played before that was on screen).
      attachDirect(0);
    },
    [recordPlay]
  );

  const fetchSimilarForQueue = useCallback(async (seed: Track, existingQueue: Track[]): Promise<Track[]> => {
    if (autoplayFetchingRef.current || isDeviceTrack(seed)) return [];
    autoplayFetchingRef.current = true;
    setIsFetchingAutoplay(true);
    try {
      const known = existingQueue.filter((t) => !isDeviceTrack(t));
      const similar = await api.getAutoplay({
        artist: seed.artist,
        title: seed.title,
        exclude_ids: known.map((t) => t.id),
        exclude_titles: known.map((t) => t.title),
        limit: 8,
      });
      if (similar.length > 0) {
        setQueue((prev) => {
          const existingIds = new Set(prev.map((t) => t.id));
          const fresh = similar.filter((t) => !existingIds.has(t.id));
          return fresh.length > 0 ? [...prev, ...fresh] : prev;
        });
      }
      return similar;
    } catch {
      return [];
    } finally {
      autoplayFetchingRef.current = false;
      setIsFetchingAutoplay(false);
    }
  }, []);

  // Pre-resolve next track AND auto-populate similar tracks when nearing end of queue
  useEffect(() => {
    if (currentIndex >= 0) prewarmTrack(queue[currentIndex + 1]);
    if (
      autoplay &&
      repeat === 'off' &&
      currentTrack &&
      queue.length > 0 &&
      queue.length - 1 - currentIndex <= 1
    ) {
      void fetchSimilarForQueue(currentTrack, queue);
    }
  }, [currentIndex, queue, autoplay, repeat, currentTrack, fetchSimilarForQueue]);

  const next = useCallback(() => {
    const { queue: q, currentIndex: idx, shuffle: shuf, repeat: rep, autoplay: auto } = stateRef.current;
    if (q.length === 0) return;

    if (rep === 'one' && idx >= 0 && idx < q.length) {
      const audio = audioRef.current;
      if (audio) {
        audio.currentTime = 0;
        audio.play().catch(() => {});
      }
      return;
    }

    // Shuffle reorders the queue itself, so "next" is always the next row.
    let nextIdx: number;
    if (idx + 1 < q.length) {
      nextIdx = idx + 1;
    } else if (rep === 'all') {
      nextIdx = 0;
      if (shuf) {
        const reshuffled = shuffled(q);
        setQueue(reshuffled);
        setCurrentIndex(0);
        loadAndPlay(reshuffled[0]);
        return;
      }
    } else if (auto && idx >= 0 && idx < q.length) {
      const seed = q[idx];
      void fetchSimilarForQueue(seed, q).then((similar) => {
        if (similar.length > 0) {
          setCurrentIndex(q.length);
          loadAndPlay(similar[0]);
        } else {
          setIsPlaying(false);
        }
      });
      return;
    } else {
      setIsPlaying(false);
      return;
    }

    setCurrentIndex(nextIdx);
    loadAndPlay(q[nextIdx]);
  }, [loadAndPlay, fetchSimilarForQueue]);

  const prev = useCallback(() => {
    const audio = audioRef.current;
    if (audio && audio.currentTime > 3) {
      audio.currentTime = 0;
      return;
    }
    const { queue: q, currentIndex: idx, repeat: rep } = stateRef.current;
    if (q.length === 0) return;
    const back = historyRef.current.pop();
    if (back && back.id !== q[idx]?.id) {
      fromPrevRef.current = true;
      if (q[idx - 1]?.id === back.id) {
        setCurrentIndex(idx - 1);
      } else {
        // Move it to just before the current track so "next" returns to where we were.
        const copy = [...q];
        const j = copy.findIndex((t) => t.id === back.id);
        if (j >= 0) copy.splice(j, 1);
        const at = j >= 0 && j < idx ? idx - 1 : Math.max(0, idx);
        copy.splice(at, 0, back);
        setQueue(copy);
        setCurrentIndex(at);
      }
      loadAndPlay(back);
      return;
    }
    const prevIdx = idx > 0 ? idx - 1 : rep === 'all' ? q.length - 1 : 0;
    setCurrentIndex(prevIdx);
    loadAndPlay(q[prevIdx]);
  }, [loadAndPlay]);

  // Initialize Audio element once
  useEffect(() => {
    const audio = new Audio();
    audio.preload = 'auto';
    audio.volume = volume;
    audioRef.current = audio;

    let stallTimer: ReturnType<typeof setTimeout> | null = null;
    const clearStall = () => {
      if (stallTimer) clearTimeout(stallTimer);
      stallTimer = null;
    };
    const onTimeUpdate = () => {
      if (seekTimerRef.current) return; // the slider is being dragged
      if (audio.currentTime > 0) resumeAtRef.current = audio.currentTime;
      setCurrentTime(audio.currentTime || 0);
    };
    const onDurationChange = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        setDuration(audio.duration);
      }
    };
    const onPlaying = () => {
      clearStall();
      recoveryRef.current.attempts = 0;
      setError(null);
      setIsPlaying(true);
      setIsBuffering(false);
    };
    const onPause = () => setIsPlaying(false);
    const onWaiting = () => {
      setIsBuffering(true);
      clearStall();
      stallTimer = setTimeout(() => {
        stallTimer = null;
        if (wantPlayRef.current && audio.readyState < 3) recoverRef.current?.();
      }, STALL_TIMEOUT_MS);
    };
    const onCanPlay = () => {
      clearStall();
      setIsBuffering(false);
    };
    const onEnded = () => {
      clearStall();
      next();
    };
    const onError = () => {
      // Ignore errors from clearing src, and let hls.js handle its own errors.
      if (!audio.getAttribute('src') || hlsRef.current) return;
      if (recoverRef.current && wantPlayRef.current) {
        recoverRef.current();
        return;
      }
      setIsBuffering(false);
      setIsPlaying(false);
      setError('Stream unavailable for this track');
    };

    audio.addEventListener('timeupdate', onTimeUpdate);
    audio.addEventListener('durationchange', onDurationChange);
    audio.addEventListener('playing', onPlaying);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('waiting', onWaiting);
    audio.addEventListener('canplay', onCanPlay);
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('error', onError);

    return () => {
      clearStall();
      audio.pause();
      audio.src = '';
      audio.removeEventListener('timeupdate', onTimeUpdate);
      audio.removeEventListener('durationchange', onDurationChange);
      audio.removeEventListener('playing', onPlaying);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('waiting', onWaiting);
      audio.removeEventListener('canplay', onCanPlay);
      audio.removeEventListener('ended', onEnded);
      audio.removeEventListener('error', onError);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [next]);

  // Sync volume & mute
  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.volume = muted ? 0 : volume;
    }
    localStorage.setItem('grom_volume', String(volume));
  }, [volume, muted]);

  // MediaSession integration
  useEffect(() => {
    if (!('mediaSession' in navigator) || !currentTrack) return;
    const cover = getTrackCoverUrl(currentTrack);
    navigator.mediaSession.metadata = new MediaMetadata({
      title: currentTrack.title,
      artist: currentTrack.artist,
      album: currentTrack.album ?? '',
      artwork: cover ? [{ src: new URL(cover, window.location.href).href, sizes: '512x512' }] : [],
    });
    navigator.mediaSession.setActionHandler('play', () => {
      wantPlayRef.current = true;
      audioRef.current?.play().catch(() => {});
    });
    navigator.mediaSession.setActionHandler('pause', () => {
      wantPlayRef.current = false;
      audioRef.current?.pause();
    });
    navigator.mediaSession.setActionHandler('nexttrack', next);
    navigator.mediaSession.setActionHandler('previoustrack', prev);
  }, [currentTrack, next, prev]);

  // Android app: keep the system media player (notification, lock screen, quick settings)
  // in sync: title, artist, album, cover, length, position and play state. While playing
  // or reconnecting the service also holds wake/Wi-Fi locks so playback survives screen-off.
  const nativeArtRef = useRef<{ id: string; art: string } | null>(null);
  const pushNativeRef = useRef<() => void>(() => {});
  pushNativeRef.current = () => {
    const native = (window as unknown as { GromNative?: { updateMedia?: (json: string) => void } }).GromNative;
    if (!native?.updateMedia || !currentTrack) return;
    const audio = audioRef.current;
    const track = currentTrack;
    const send = (art: string) => {
      const dur = audio && Number.isFinite(audio.duration) ? audio.duration : duration || track.duration_sec || 0;
      try {
        native.updateMedia!(
          JSON.stringify({
            id: track.id,
            title: track.title,
            artist: track.artist,
            album: track.album ?? '',
            art,
            durationMs: Math.round(dur * 1000),
            positionMs: Math.round((audio?.currentTime ?? 0) * 1000),
            playing: isPlaying || isBuffering,
            buffering: isBuffering && !isPlaying,
          })
        );
      } catch {
        /* bridge unavailable */
      }
    };
    const cached = nativeArtRef.current;
    if (cached && cached.id === track.id) {
      send(cached.art);
      return;
    }
    send('');
    void nativeArtFor(track).then((art) => {
      nativeArtRef.current = { id: track.id, art };
      if (art) pushNativeRef.current();
    });
  };
  useEffect(() => {
    pushNativeRef.current();
  }, [currentTrack, isPlaying, isBuffering, duration]);
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const onSeeked = () => pushNativeRef.current();
    audio.addEventListener('seeked', onSeeked);
    return () => audio.removeEventListener('seeked', onSeeked);
  }, []);

  const playTrack = useCallback(
    (track: Track, list?: Track[], index?: number) => {
      setRadioFrom(null);
      const nextQueue = list && list.length > 0 ? list : [track];
      const nextIdx =
        typeof index === 'number' && index >= 0 && index < nextQueue.length
          ? index
          : Math.max(0, nextQueue.findIndex((t) => t.id === track.id));
      if (stateRef.current.shuffle && nextQueue.length > 1) {
        unshuffledRef.current = nextQueue;
        const q = shuffledFrom(nextQueue, nextIdx);
        setQueue(q);
        setCurrentIndex(0);
        loadAndPlay(q[0]);
        return;
      }
      unshuffledRef.current = null;
      setQueue(nextQueue);
      setCurrentIndex(nextIdx);
      loadAndPlay(nextQueue[nextIdx]);
    },
    [loadAndPlay]
  );

  const playList = useCallback(
    (tracks: Track[], startIndex = 0, shuffleIt = false) => {
      if (tracks.length === 0) return;
      setRadioFrom(null);
      let nextQueue = [...tracks];
      let idx = Math.max(0, Math.min(startIndex, nextQueue.length - 1));
      unshuffledRef.current = null;
      if (shuffleIt) setShuffle(true);
      if (shuffleIt || stateRef.current.shuffle) {
        unshuffledRef.current = nextQueue;
        nextQueue = shuffledFrom(nextQueue, shuffleIt ? Math.floor(Math.random() * nextQueue.length) : idx);
        idx = 0;
      }
      setQueue(nextQueue);
      setCurrentIndex(idx);
      loadAndPlay(nextQueue[idx]);
    },
    [loadAndPlay]
  );

  const startRadio = useCallback(
    (seed: Track | Track[], from?: string) => {
      const source = (Array.isArray(seed) ? seed : [seed]).filter((t) => !isDeviceTrack(t));
      // A list seeds from up to 5 of its songs, so the radio covers the whole playlist's sound.
      const seeds = shuffled(source).slice(0, 5);
      if (seeds.length === 0) return;
      unshuffledRef.current = null;
      setShuffle(false);
      setRadioFrom(from ?? null);
      setQueue([seeds[0]]);
      setCurrentIndex(0);
      loadAndPlay(seeds[0]);
      const exclude = source.slice(0, 300);
      void Promise.all(
        seeds.map((s) =>
          api
            .getAutoplay({
              artist: s.artist,
              title: s.title,
              exclude_ids: exclude.map((t) => t.id),
              exclude_titles: exclude.map((t) => t.title),
              limit: seeds.length > 1 ? 8 : 20,
            })
            .catch(() => [] as Track[])
        )
      ).then((lists) => {
        // The other seed songs come along, mixed in with what sounds like them.
        const mix = seeds.length > 1 ? shuffled([...seeds.slice(1), ...lists.flat()]) : lists[0];
        setQueue((prev) => {
          const seen = new Set(prev.map((t) => t.id));
          return [...prev, ...mix.filter((t) => !seen.has(t.id) && seen.add(t.id))];
        });
      });
    },
    [loadAndPlay]
  );

  const togglePlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || !currentTrack) return;
    if (audio.paused) {
      wantPlayRef.current = true;
      // Stream died earlier: tapping play retries from where it stopped.
      if ((audio.error || error) && recoverRef.current) {
        recoveryRef.current.attempts = 0;
        setError(null);
        recoverRef.current();
        return;
      }
      audio.play().catch(() => {});
    } else {
      wantPlayRef.current = false;
      audio.pause();
    }
  }, [currentTrack, error]);

  // The Android media notification calls window.__gromMedia('toggle' | 'play' | 'pause' | 'next' | 'prev' | 'seek:<ms>').
  useEffect(() => {
    const w = window as unknown as { __gromMedia?: (cmd: string) => void };
    w.__gromMedia = (cmd: string) => {
      const audio = audioRef.current;
      if (cmd === 'toggle') togglePlay();
      else if (cmd === 'next') next();
      else if (cmd === 'prev') prev();
      else if (cmd === 'play' && audio?.paused) togglePlay();
      else if (cmd === 'pause' && audio && !audio.paused) togglePlay();
      else if (cmd.startsWith('seek:') && audio) {
        audio.currentTime = Number(cmd.slice(5)) / 1000;
        setCurrentTime(audio.currentTime);
      }
    };
    return () => {
      delete w.__gromMedia;
    };
  }, [togglePlay, next, prev]);

  // Spacebar shortcut when not typing in an input
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || (e.target as HTMLElement)?.isContentEditable) {
        return;
      }
      if (e.code === 'Space' && currentTrack) {
        e.preventDefault();
        togglePlay();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [currentTrack, togglePlay]);

  const seek = useCallback((seconds: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    setCurrentTime(seconds);
    resumeAtRef.current = seconds;
    // Dragging the slider calls this many times a second, and each seek can drop the download
    // and start another. Only go to where the drag rests.
    clearTimeout(seekTimerRef.current);
    seekTimerRef.current = setTimeout(() => {
      seekTimerRef.current = undefined;
      audio.currentTime = seconds;
    }, 150);
  }, []);

  const setVolume = useCallback((vol: number) => {
    const clamped = Math.min(1, Math.max(0, vol));
    setVolumeState(clamped);
    if (clamped > 0) setMuted(false);
  }, []);

  const toggleMute = useCallback(() => setMuted((m) => !m), []);
  const toggleShuffle = useCallback(() => {
    const { queue: q, currentIndex: idx, shuffle: on } = stateRef.current;
    setShuffle(!on);
    if (idx < 0 || q.length < 2) return;
    const cur = q[idx];
    if (!on) {
      // Keep what already played, shuffle only what's coming.
      unshuffledRef.current = q;
      setQueue([...q.slice(0, idx + 1), ...shuffled(q.slice(idx + 1))]);
      return;
    }
    const original = unshuffledRef.current;
    unshuffledRef.current = null;
    if (!original) return;
    // Back to the original order, plus anything queued while shuffled.
    const ids = new Set(original.map((t) => t.id));
    const restored = [...original, ...q.filter((t) => !ids.has(t.id))];
    setQueue(restored);
    setCurrentIndex(Math.max(0, restored.findIndex((t) => t.id === cur.id)));
  }, []);
  const cycleRepeat = useCallback(
    () => setRepeat((r) => (r === 'off' ? 'all' : r === 'all' ? 'one' : 'off')),
    []
  );

  const enqueue = useCallback((track: Track) => {
    setQueue((prev) => {
      if (prev.length === 0) {
        setCurrentIndex(0);
        loadAndPlay(track);
        return [track];
      }
      return [...prev, track];
    });
  }, [loadAndPlay]);

  const playNext = useCallback(
    (track: Track) => {
      setQueue((prev) => {
        if (prev.length === 0) {
          setCurrentIndex(0);
          loadAndPlay(track);
          return [track];
        }
        const copy = [...prev];
        copy.splice(Math.max(0, currentIndex + 1), 0, track);
        return copy;
      });
    },
    [currentIndex, loadAndPlay]
  );

  const removeFromQueue = useCallback((index: number) => {
    setQueue((prev) => {
      if (index < 0 || index >= prev.length || index === currentIndex) return prev;
      const copy = [...prev];
      copy.splice(index, 1);
      if (index < currentIndex) {
        setCurrentIndex((ci) => ci - 1);
      }
      return copy;
    });
  }, [currentIndex]);

  const moveInQueue = useCallback((from: number, to: number) => {
    const { queue: q, currentIndex: idx } = stateRef.current;
    if (from === to || from < 0 || to < 0 || from >= q.length || to >= q.length) return;
    const copy = [...q];
    const [moved] = copy.splice(from, 1);
    copy.splice(to, 0, moved);
    setQueue(copy);
    // Keep pointing at the same playing track.
    setCurrentIndex(copy.indexOf(q[idx]));
  }, []);

  const jumpToQueueIndex = useCallback(
    (index: number) => {
      if (index < 0 || index >= queue.length) return;
      setCurrentIndex(index);
      loadAndPlay(queue[index]);
    },
    [queue, loadAndPlay]
  );

  const toggleAutoplay = useCallback(() => {
    setAutoplay((prev) => {
      const nextVal = !prev;
      localStorage.setItem('grom_autoplay', String(nextVal));
      return nextVal;
    });
  }, []);

  const clearUpcoming = useCallback(() => {
    setQueue((prev) => (currentIndex >= 0 ? prev.slice(0, currentIndex + 1) : []));
  }, [currentIndex]);

  const playerValue = useMemo<PlayerContextValue>(
    () => ({
      currentTrack,
      queue,
      currentIndex,
      isPlaying,
      isBuffering,
      volume,
      muted,
      shuffle,
      radioFrom,
      repeat,
      autoplay,
      isFetchingAutoplay,
      codecLabel,
      error,
      playTrack,
      playList,
      togglePlay,
      next,
      prev,
      seek,
      setVolume,
      toggleMute,
      toggleShuffle,
      cycleRepeat,
      toggleAutoplay,
      enqueue,
      playNext,
      startRadio,
      removeFromQueue,
      moveInQueue,
      jumpToQueueIndex,
      clearUpcoming,
    }),
    [
      currentTrack,
      queue,
      currentIndex,
      isPlaying,
      isBuffering,
      volume,
      muted,
      shuffle,
      radioFrom,
      repeat,
      autoplay,
      isFetchingAutoplay,
      codecLabel,
      error,
      playTrack,
      playList,
      togglePlay,
      next,
      prev,
      seek,
      setVolume,
      toggleMute,
      toggleShuffle,
      cycleRepeat,
      toggleAutoplay,
      enqueue,
      playNext,
      startRadio,
      removeFromQueue,
      moveInQueue,
      jumpToQueueIndex,
      clearUpcoming,
    ]
  );

  const progressValue = useMemo<PlayerProgressValue>(
    () => ({ currentTime, duration }),
    [currentTime, duration]
  );

  return (
    <PlayerContext.Provider value={playerValue}>
      <PlayerProgressContext.Provider value={progressValue}>
        {children}
      </PlayerProgressContext.Provider>
    </PlayerContext.Provider>
  );
};

export function usePlayer(): PlayerContextValue {
  const ctx = useContext(PlayerContext);
  if (!ctx) throw new Error('usePlayer must be used within PlayerProvider');
  return ctx;
}

export function usePlayerProgress(): PlayerProgressValue {
  return useContext(PlayerProgressContext);
}
