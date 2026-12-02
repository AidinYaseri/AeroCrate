import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { DEFAULT_MIX_PREFS, type EnergyDirection, type Settings, type Track, type WishlistItem } from '../shared/types';
import { formatKey, formatKeysInText, type KeyNotation } from '../shared/camelot';
import type { HistoryEntry } from '../shared/exporters';
import { api } from './api';

export type Screen = 'home' | 'library' | 'discover' | 'next' | 'set';
export type LibraryTab = 'tracks' | 'add' | 'manage' | 'wishlist' | 'settings';

export interface ConfirmRequest {
  title: string;
  body: ReactNode;
  confirmLabel: string;
  danger?: boolean;
}

interface Toast {
  id: number;
  text: string;
  tone: 'info' | 'error';
}

interface AppState {
  tracks: Track[];
  byId: Map<string, Track>;
  loading: boolean;
  settings: Settings;
  wishlist: WishlistItem[];
  reload: () => Promise<void>;
  reloadWishlist: () => Promise<void>;
  updateTrack: (id: string, patch: Partial<Track>) => Promise<Track | null>;
  setPlayed: (ids: string[], played: boolean) => Promise<void>;
  saveSettings: (s: Partial<Settings>) => Promise<void>;
  toast: (text: string, tone?: Toast['tone']) => void;
  toasts: Toast[];
  screen: Screen;
  go: (s: Screen, opts?: { focusTrack?: string; tab?: LibraryTab }) => void;
  /** Track handed between screens, e.g. "Load in Play Next" */
  handoff: string | null;
  takeHandoff: () => string | null;
  editTrackId: string | null;
  openEditor: (id: string | null) => void;
  /** The track that's playing now (shared by Play Next, the title bar and Home) */
  nowPlayingId: string | null;
  setNowPlaying: (id: string | null) => void;
  history: HistoryEntry[];
  historyBusy: boolean;
  reloadHistory: () => Promise<void>;
  removeHistory: (index: number) => Promise<void>;
  startNewGig: () => Promise<void>;
  deckBpm: string;
  setDeckBpm: (v: string) => void;
  direction: EnergyDirection;
  setDirection: (d: EnergyDirection) => void;
  libraryTab: LibraryTab;
  setLibraryTab: (t: LibraryTab) => void;
  /** Ask the user to confirm (styled dialog). Resolves true when confirmed. */
  askConfirm: (r: ConfirmRequest) => Promise<boolean>;
  confirmRequest: (ConfirmRequest & { resolve: (ok: boolean) => void }) | null;
  /** How keys are shown (Camelot, Open Key or musical); scoring always uses Camelot. */
  keyNotation: KeyNotation;
  setKeyNotation: (k: KeyNotation) => void;
  /** Format one Camelot key, or every key inside a sentence, in the chosen notation. */
  fmtKey: (camelot: string | null | undefined) => string;
  fmtKeys: (text: string) => string;
}

function readLocal(k: string): string | null {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
function writeLocal(k: string, v: string | null) {
  try {
    if (v === null) localStorage.removeItem(k);
    else localStorage.setItem(k, v);
  } catch {
    /* ignore */
  }
}

const Ctx = createContext<AppState | null>(null);

export const SCREENS: Screen[] = ['home', 'library', 'discover', 'next', 'set'];
const fromHash = (): Screen => {
  const h = window.location.hash.replace('#', '') as Screen;
  return SCREENS.includes(h) ? h : 'home';
};

export function AppProvider({ children }: { children: ReactNode }) {
  const [tracks, setTracks] = useState<Track[]>([]);
  const [loading, setLoading] = useState(true);
  const [settings, setSettings] = useState<Settings>({ providerEnabled: false, mixPrefs: DEFAULT_MIX_PREFS });
  const [wishlist, setWishlist] = useState<WishlistItem[]>([]);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [screen, setScreen] = useState<Screen>(fromHash);
  const [editTrackId, setEditTrackId] = useState<string | null>(null);
  const handoffRef = useRef<string | null>(null);
  const [handoff, setHandoff] = useState<string | null>(null);
  const [nowPlayingId, setNowPlayingState] = useState<string | null>(() => readLocal('aero-current'));
  const currentTrack = useRef(nowPlayingId);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [historyPending, setHistoryPending] = useState(0);
  const historyQueue = useRef<Promise<void>>(Promise.resolve());
  const [deckBpm, setDeckBpmState] = useState<string>(() => readLocal('aero-deck-bpm') ?? '');
  const [direction, setDirectionState] = useState<EnergyDirection>(() => (readLocal('aero-direction') as EnergyDirection) || 'hold');
  const [libraryTab, setLibraryTab] = useState<LibraryTab>('tracks');
  const [confirmRequest, setConfirmRequest] = useState<AppState['confirmRequest']>(null);
  const [keyNotation, setKeyNotationState] = useState<KeyNotation>(() => {
    const v = readLocal('aero-keys');
    return v === 'openkey' || v === 'musical' ? v : 'camelot';
  });
  const setKeyNotation = useCallback((k: KeyNotation) => {
    setKeyNotationState(k);
    writeLocal('aero-keys', k);
  }, []);
  const fmtKey = useCallback((c: string | null | undefined) => formatKey(c, keyNotation), [keyNotation]);
  const fmtKeys = useCallback((t: string) => formatKeysInText(t, keyNotation), [keyNotation]);
  const setDeckBpm = useCallback((v: string) => {
    setDeckBpmState(v);
    writeLocal('aero-deck-bpm', v || null);
  }, []);
  const setDirection = useCallback((d: EnergyDirection) => {
    setDirectionState(d);
    writeLocal('aero-direction', d);
  }, []);
  const askConfirm = useCallback(
    (r: ConfirmRequest) =>
      new Promise<boolean>((resolve) => {
        setConfirmRequest({
          ...r,
          resolve: (ok) => {
            setConfirmRequest(null);
            resolve(ok);
          },
        });
      }),
    [],
  );

  const toast = useCallback((text: string, tone: Toast['tone'] = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === 'error' ? 6000 : 3200);
  }, []);

  // Keep history mutations in order even when the user changes screens or tracks quickly.
  const updateHistory = useCallback((operation: () => Promise<HistoryEntry[]>) => {
    setHistoryPending((n) => n + 1);
    const result = historyQueue.current.then(operation).then(setHistory).finally(() => setHistoryPending((n) => n - 1));
    historyQueue.current = result.catch(() => undefined);
    return result;
  }, []);
  const reloadHistory = useCallback(() => updateHistory(() => api.history()), [updateHistory]);
  const removeHistory = useCallback((index: number) => updateHistory(() => api.removeHistory(index)), [updateHistory]);
  const setNowPlaying = useCallback((id: string | null) => {
    const changed = currentTrack.current !== id;
    currentTrack.current = id;
    setNowPlayingState(id);
    writeLocal('aero-current', id);
    // Restoring persisted state or remounting Tonight must never recreate a removed row.
    if (id && changed) void updateHistory(() => api.addHistory(id)).catch((e: Error) => toast(e.message, 'error'));
  }, [updateHistory, toast]);

  const reload = useCallback(async () => {
    try {
      setTracks(await api.tracks());
    } catch (e) {
      toast(`Couldn't load the library: ${(e as Error).message}`, 'error');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  const startNewGig = useCallback(async () => {
    await updateHistory(() => api.newGig());
    setNowPlaying(null);
    setDeckBpm('');
    await reload();
  }, [updateHistory, setNowPlaying, setDeckBpm, reload]);

  const reloadWishlist = useCallback(async () => {
    setWishlist(await api.wishlist());
  }, []);

  useEffect(() => {
    void reload();
    void reloadWishlist();
    api.settings().then(setSettings).catch(() => undefined);
    const onHash = () => setScreen(fromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [reload, reloadWishlist]);

  const updateTrack = useCallback(
    async (id: string, patch: Partial<Track>) => {
      try {
        const t = await api.updateTrack(id, patch);
        setTracks((ts) => ts.map((x) => (x.id === id ? t : x)));
        return t;
      } catch (e) {
        toast((e as Error).message, 'error');
        return null;
      }
    },
    [toast],
  );

  const setPlayed = useCallback(
    async (ids: string[], played: boolean) => {
      setTracks((ts) => ts.map((x) => (ids.includes(x.id) ? { ...x, played } : x)));
      try {
        await api.setPlayed(ids, played);
      } catch (e) {
        toast((e as Error).message, 'error');
        void reload();
      }
    },
    [toast, reload],
  );

  const saveSettings = useCallback(async (s: Partial<Settings>) => {
    setSettings((cur) => ({ ...cur, ...s }));
    try {
      setSettings(await api.saveSettings(s));
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  }, [toast]);

  const go = useCallback((s: Screen, opts?: { focusTrack?: string; tab?: LibraryTab }) => {
    if (opts?.tab) setLibraryTab(opts.tab);
    if (opts?.focusTrack) {
      handoffRef.current = opts.focusTrack;
      setHandoff(opts.focusTrack);
    }
    window.location.hash = s;
    setScreen(s);
  }, []);

  const takeHandoff = useCallback(() => {
    const h = handoffRef.current;
    handoffRef.current = null;
    setHandoff(null);
    return h;
  }, []);

  const byId = useMemo(() => new Map(tracks.map((t) => [t.id, t] as const)), [tracks]);

  const value: AppState = {
    tracks, byId, loading, settings, wishlist, reload, reloadWishlist, updateTrack, setPlayed, saveSettings,
    toast, toasts, screen, go, handoff, takeHandoff, editTrackId, openEditor: setEditTrackId,
    nowPlayingId: nowPlayingId && tracks.length && !byId.has(nowPlayingId) ? null : nowPlayingId,
    setNowPlaying, history, historyBusy: historyPending > 0, reloadHistory, removeHistory, startNewGig,
    deckBpm, setDeckBpm, direction, setDirection, libraryTab, setLibraryTab, askConfirm, confirmRequest, keyNotation, setKeyNotation, fmtKey, fmtKeys,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useApp(): AppState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useApp outside provider');
  return v;
}

/** Motion preference, remembered in localStorage. The app has one theme (Black Chrome). */
export function usePrefs() {
  const [motion, setMotionState] = useState<'system' | 'reduce'>(() => {
    try {
      return localStorage.getItem('aero-motion') === 'reduce' ? 'reduce' : 'system';
    } catch {
      return 'system';
    }
  });
  useEffect(() => {
    document.documentElement.dataset.motion = motion;
    try {
      localStorage.setItem('aero-motion', motion);
    } catch {
      /* ignore */
    }
  }, [motion]);
  return { motion, setMotion: setMotionState };
}
