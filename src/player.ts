/**
 * One shared audio player for auditioning tracks (only one plays at a time).
 * Source: the track's own audio file (desktop app, tracks imported from files) or,
 * failing that, Apple's 30-second preview (needs Apple iTunes Search turned on).
 */
import { useSyncExternalStore } from 'react';
import type { Track } from '../shared/types';
import { api } from './api';

export type PlayerStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'error';

export interface PlayerState {
  trackId: string | null;
  title: string;
  status: PlayerStatus;
  source: 'file' | 'preview' | null;
  error: string;
}

let state: PlayerState = { trackId: null, title: '', status: 'idle', source: null, error: '' };
const listeners = new Set<() => void>();
const previewCache = new Map<string, string>();
let audio: HTMLAudioElement | null = null;
let seq = 0;

function set(p: Partial<PlayerState>) {
  state = { ...state, ...p };
  for (const l of listeners) l();
}

function el(): HTMLAudioElement {
  if (audio) return audio;
  audio = new Audio();
  audio.preload = 'auto';
  audio.addEventListener('playing', () => set({ status: 'playing' }));
  audio.addEventListener('pause', () => state.status !== 'loading' && set({ status: 'paused' }));
  audio.addEventListener('ended', () => set({ status: 'paused' }));
  audio.addEventListener('error', () => state.status === 'loading' || state.status === 'playing' ? set({ status: 'error', error: 'This audio couldn’t be played.' }) : undefined);
  return audio;
}

export function canPlay(t: Track, previewsOn: boolean): { ok: boolean; why: string; source: 'file' | 'preview' | null } {
  if (t.filePath) return { ok: true, why: 'Play your audio file', source: 'file' };
  if (previewsOn) return { ok: true, why: 'Play Apple’s 30-second preview', source: 'preview' };
  return { ok: false, why: 'Import the audio file, or turn on Apple iTunes Search in Library → Connections, to listen', source: null };
}

export const player = {
  get: () => state,
  async toggle(t: Track, previewsOn: boolean) {
    const a = el();
    if (state.trackId === t.id && (state.status === 'playing' || state.status === 'loading')) {
      a.pause();
      set({ status: 'paused' });
      return;
    }
    if (state.trackId === t.id && state.status === 'paused' && a.src) {
      await a.play().catch(() => set({ status: 'error', error: 'Playback was blocked.' }));
      return;
    }
    const mine = ++seq;
    a.pause();
    set({ trackId: t.id, title: `${t.artist} – ${t.title}`, status: 'loading', error: '', source: null });
    try {
      let src = '';
      let source: 'file' | 'preview' = 'file';
      if (t.filePath) src = `/api/audio/${encodeURIComponent(t.id)}`;
      else if (previewsOn) {
        source = 'preview';
        let url = previewCache.get(t.id);
        if (!url) {
          const p = await api.findPreview(t.artist, t.title, t.version);
          url = p.previewUrl;
          previewCache.set(t.id, url);
        }
        src = `/api/provider/preview-audio?url=${encodeURIComponent(url)}`;
      } else throw new Error(canPlay(t, false).why);
      if (mine !== seq) return; // another track was chosen meanwhile
      a.src = src;
      set({ source });
      await a.play();
    } catch (e) {
      if (mine !== seq) return;
      const status = (e as { status?: number }).status;
      set({ status: 'error', error: status === 404 ? 'No preview found for this track.' : (e as Error).message || 'Playback failed.' });
    }
  },
  stop() {
    seq++;
    audio?.pause();
    set({ trackId: null, title: '', status: 'idle', source: null, error: '' });
  },
};

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function usePlayer(): PlayerState {
  return useSyncExternalStore(subscribe, () => state);
}
