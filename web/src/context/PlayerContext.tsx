import Hls from 'hls.js';
import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { api, buildHlsUrl, buildStreamUrl } from '../api';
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
  currentTime: number;
  duration: number;
  volume: number;
  muted: boolean;
  shuffle: boolean;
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
  removeFromQueue: (index: number) => void;
  jumpToQueueIndex: (index: number) => void;
  clearUpcoming: () => void;
}

const PlayerContext = createContext<PlayerContextValue | null>(null);

export const PlayerProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { recordPlay } = useLibrary();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);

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

  const loadAndPlay = useCallback(
    (track: Track) => {
      const audio = audioRef.current;
      if (!audio) return;
      setError(null);
      setIsBuffering(true);
      setCurrentTime(0);
      setDuration(track.duration_sec ?? 0);
      setCodecLabel(null);

      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }

      // On-device files: play straight from local storage, never touch the server.
      if (isDeviceTrack(track)) {
        audio.removeAttribute('src');
        void getDeviceAudioUrl(track.id).then((url) => {
          if (!url) {
            setError('File no longer on this device');
            setIsBuffering(false);
            return;
          }
          audio.src = url;
          audio.load();
          audio
            .play()
            .then(() => setIsPlaying(true))
            .catch((err) => {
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
        .catch(() => {});

      const hlsUrl = buildHlsUrl(track);
      const startPlayback = () => {
        audio
          .play()
          .then(() => {
            setIsPlaying(true);
            recordPlay(track);
          })
          .catch((err) => {
            if (err?.name !== 'AbortError') {
              setError('Failed to start playback');
              setIsPlaying(false);
              setIsBuffering(false);
            }
          });
      };

      if (Hls.isSupported()) {
        const hls = new Hls({
          enableWorker: true,
          lowLatencyMode: false,
          maxBufferLength: 30,
          startFragPrefetch: true,
        });
        hlsRef.current = hls;
        hls.loadSource(hlsUrl);
        hls.attachMedia(audio);
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          startPlayback();
        });
        hls.on(Hls.Events.ERROR, (_evt, data) => {
          if (data.fatal) {
            hls.destroy();
            hlsRef.current = null;
            audio.src = buildStreamUrl(track);
            audio.load();
            startPlayback();
          }
        });
      } else if (audio.canPlayType('application/vnd.apple.mpegurl')) {
        audio.src = hlsUrl;
        audio.load();
        startPlayback();
      } else {
        audio.src = buildStreamUrl(track);
        audio.load();
        startPlayback();
      }
    },
    [recordPlay]
  );

  const fetchSimilarForQueue = useCallback(async (seed: Track, existingQueue: Track[]): Promise<Track[]> => {
    if (autoplayFetchingRef.current) return [];
    autoplayFetchingRef.current = true;
    setIsFetchingAutoplay(true);
    try {
      const similar = await api.getAutoplay({
        artist: seed.artist,
        title: seed.title,
        exclude_ids: existingQueue.map((t) => t.id),
        exclude_titles: existingQueue.map((t) => t.title),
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
    const nextIdx = currentIndex + 1;
    if (nextIdx >= 0 && nextIdx < queue.length && !isDeviceTrack(queue[nextIdx])) {
      api.preresolve(queue[nextIdx]).catch(() => {});
    }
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

    let nextIdx: number;
    if (shuf && q.length > 1) {
      do {
        nextIdx = Math.floor(Math.random() * q.length);
      } while (nextIdx === idx);
    } else if (idx + 1 < q.length) {
      nextIdx = idx + 1;
    } else if (rep === 'all') {
      nextIdx = 0;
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

    const onTimeUpdate = () => setCurrentTime(audio.currentTime || 0);
    const onDurationChange = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        setDuration(audio.duration);
      }
    };
    const onPlaying = () => {
      setIsPlaying(true);
      setIsBuffering(false);
    };
    const onPause = () => setIsPlaying(false);
    const onWaiting = () => setIsBuffering(true);
    const onCanPlay = () => setIsBuffering(false);
    const onEnded = () => next();
    const onError = () => {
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
    navigator.mediaSession.metadata = new MediaMetadata({
      title: currentTrack.title,
      artist: currentTrack.artist,
      album: currentTrack.album ?? '',
      artwork: currentTrack.cover_url ? [{ src: currentTrack.cover_url, sizes: '512x512' }] : [],
    });
    navigator.mediaSession.setActionHandler('play', () => audioRef.current?.play());
    navigator.mediaSession.setActionHandler('pause', () => audioRef.current?.pause());
    navigator.mediaSession.setActionHandler('nexttrack', next);
    navigator.mediaSession.setActionHandler('previoustrack', prev);
  }, [currentTrack, next, prev]);

  const playTrack = useCallback(
    (track: Track, list?: Track[], index?: number) => {
      const nextQueue = list && list.length > 0 ? list : [track];
      const nextIdx =
        typeof index === 'number' && index >= 0 && index < nextQueue.length
          ? index
          : Math.max(0, nextQueue.findIndex((t) => t.id === track.id));
      setQueue(nextQueue);
      setCurrentIndex(nextIdx);
      loadAndPlay(nextQueue[nextIdx]);
    },
    [loadAndPlay]
  );

  const playList = useCallback(
    (tracks: Track[], startIndex = 0, shuffled = false) => {
      if (tracks.length === 0) return;
      let nextQueue = [...tracks];
      let idx = Math.max(0, Math.min(startIndex, nextQueue.length - 1));
      if (shuffled) {
        setShuffle(true);
        idx = Math.floor(Math.random() * nextQueue.length);
      }
      setQueue(nextQueue);
      setCurrentIndex(idx);
      loadAndPlay(nextQueue[idx]);
    },
    [loadAndPlay]
  );

  const togglePlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || !currentTrack) return;
    if (audio.paused) {
      audio.play().catch(() => {});
    } else {
      audio.pause();
    }
  }, [currentTrack]);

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
    audio.currentTime = seconds;
    setCurrentTime(seconds);
  }, []);

  const setVolume = useCallback((vol: number) => {
    const clamped = Math.min(1, Math.max(0, vol));
    setVolumeState(clamped);
    if (clamped > 0) setMuted(false);
  }, []);

  const toggleMute = useCallback(() => setMuted((m) => !m), []);
  const toggleShuffle = useCallback(() => setShuffle((s) => !s), []);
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

  return (
    <PlayerContext.Provider
      value={{
        currentTrack,
        queue,
        currentIndex,
        isPlaying,
        isBuffering,
        currentTime,
        duration,
        volume,
        muted,
        shuffle,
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
        removeFromQueue,
        jumpToQueueIndex,
        clearUpcoming,
      }}
    >
      {children}
    </PlayerContext.Provider>
  );
};

export function usePlayer(): PlayerContextValue {
  const ctx = useContext(PlayerContext);
  if (!ctx) throw new Error('usePlayer must be used within PlayerProvider');
  return ctx;
}
