/**
 * Live link: follow what's playing in Serato DJ or Rekordbox (pure logic, unit tested).
 * The readers in server/live turn each app's history into LiveEntry rows; this file decides
 * what's on air, matches it to your library and sums up the set.
 */
import { normalizeKey } from './camelot';
import { matchKey, type TrackInput } from './normalize';
import { splitSpotifyTitle } from './spotify';
import type { Track } from './types';

export type LiveApp = 'serato' | 'rekordbox';
export const LIVE_APP_NAME: Record<LiveApp, string> = { serato: 'Serato DJ', rekordbox: 'rekordbox' };

/** One track the DJ app logged (Serato: every load; Rekordbox: every played track). */
export interface LiveEntry {
  app: LiveApp;
  /** Stable id from the DJ app's history */
  id: string;
  /** Deck number as text ('' when the app doesn't say, e.g. Rekordbox history) */
  deck: string;
  artist: string;
  title: string;
  bpm: number | null;
  /** Key as the DJ app shows it (e.g. "Fm", "8A") */
  key: string;
  genre: string;
  durationSec: number | null;
  /** Local audio file path, when it is one */
  filePath: string;
  /** Spotify track id for streaming tracks */
  spotifyId: string;
  /** When it was loaded (Serato) or logged (Rekordbox), ms since epoch */
  startedAt: number;
  /** The DJ app counts it as played (Serato sets this once a track is actually played) */
  played: boolean;
  /** Still loaded on its deck */
  loaded: boolean;
  /** The DJ app hides the title/artist (Rekordbox encrypts streaming-service metadata) */
  hidden: boolean;
}

export interface LiveSnapshot {
  app: LiveApp;
  /** The app's database was found and read */
  ok: boolean;
  /** A session is in progress (Serato) / history was written recently (Rekordbox) */
  active: boolean;
  message: string;
  sessionStartedAt: number | null;
  entries: LiveEntry[];
}

/** Spotify track id from "spotify:track:ID", "streaming://spotify/ID" or an open.spotify.com URL. */
export function spotifyIdFrom(s: string | null | undefined): string {
  if (!s) return '';
  const m = /(?:spotify:track:|streaming:\/\/spotify\/|open\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/)([A-Za-z0-9]{22})/.exec(s);
  return m ? m[1] : '';
}

/**
 * What's on air: of the tracks still loaded, the most recently started one the app marks played.
 * Falls back to the newest played track (Rekordbox history has no deck state).
 */
export function pickNowPlaying(entries: LiveEntry[]): LiveEntry | null {
  const byTime = [...entries].sort((a, b) => a.startedAt - b.startedAt);
  const onDecks = currentDecks(byTime);
  const live = onDecks.filter((e) => e.played && e.loaded).sort((a, b) => a.startedAt - b.startedAt);
  if (live.length) return live[live.length - 1];
  const played = byTime.filter((e) => e.played);
  return played.length ? played[played.length - 1] : null;
}

/** The newest entry on each deck (entries without a deck are ignored). */
export function currentDecks(entries: LiveEntry[]): LiveEntry[] {
  const last = new Map<string, LiveEntry>();
  for (const e of [...entries].sort((a, b) => a.startedAt - b.startedAt)) if (e.deck) last.set(e.deck, e);
  return [...last.values()].sort((a, b) => a.deck.localeCompare(b.deck, undefined, { numeric: true }));
}

/** The set so far: played tracks in order, without back-to-back repeats of the same entry. */
export function playedInOrder(entries: LiveEntry[]): LiveEntry[] {
  const out: LiveEntry[] = [];
  for (const e of [...entries].sort((a, b) => a.startedAt - b.startedAt)) {
    if (!e.played) continue;
    const prev = out[out.length - 1];
    if (prev && sameRecording(prev, e)) continue;
    out.push(e);
  }
  return out;
}

function sameRecording(a: LiveEntry, b: LiveEntry): boolean {
  if (a.spotifyId && a.spotifyId === b.spotifyId) return true;
  if (a.filePath && a.filePath === b.filePath) return true;
  return !a.hidden && !b.hidden && liveMatchKey(a) === liveMatchKey(b);
}

export interface SetStats {
  tracks: number;
  minutes: number;
  avgBpm: number | null;
  minBpm: number | null;
  maxBpm: number | null;
}

export function setStats(played: LiveEntry[], sessionStartedAt: number | null, now = Date.now()): SetStats {
  const bpms = played.map((e) => e.bpm).filter((b): b is number => !!b && b > 0);
  const start = sessionStartedAt ?? played[0]?.startedAt ?? null;
  return {
    tracks: played.length,
    minutes: start !== null ? Math.max(0, Math.round((now - start) / 60000)) : 0,
    avgBpm: bpms.length ? Math.round((bpms.reduce((a, b) => a + b, 0) / bpms.length) * 10) / 10 : null,
    minBpm: bpms.length ? Math.min(...bpms) : null,
    maxBpm: bpms.length ? Math.max(...bpms) : null,
  };
}

function liveMatchKey(e: Pick<LiveEntry, 'artist' | 'title'>): string {
  const { title, version } = splitSpotifyTitle(e.title);
  return matchKey({ artist: e.artist, title, version });
}

const normPath = (p: string) => p.replace(/\\/g, '/').toLowerCase();

/** Find the library track for a live entry: Spotify id, then file path, then artist + title + version. */
export function matchLibrary(e: LiveEntry, tracks: Track[]): Track | null {
  if (e.spotifyId) {
    const hit = tracks.find((t) => spotifyIdFrom(t.externalUrl) === e.spotifyId);
    if (hit) return hit;
  }
  if (e.filePath) {
    const p = normPath(e.filePath);
    const hit = tracks.find((t) => t.filePath && normPath(t.filePath) === p);
    if (hit) return hit;
  }
  if (e.hidden || (!e.artist && !e.title)) return null;
  const k = liveMatchKey(e);
  return tracks.find((t) => matchKey(t) === k) ?? null;
}

/** Library fields for a live entry (BPM and key exactly as the DJ app analysed them). */
export function liveToInput(e: LiveEntry): TrackInput {
  const { title, version } = splitSpotifyTitle(e.title);
  return {
    artist: e.artist,
    title,
    version,
    bpm: e.bpm && e.bpm > 0 ? Math.round(e.bpm * 100) / 100 : null,
    key: normalizeKey(e.key) ? e.key : null,
    genre: e.genre,
    duration: e.durationSec,
    filePath: e.filePath || undefined,
    externalUrl: e.spotifyId ? `https://open.spotify.com/track/${e.spotifyId}` : undefined,
  };
}

/** Parse Rekordbox's "2026-07-14 00:39:58.208 +00:00" timestamps (ms since epoch, NaN if unreadable). */
export function parseRekordboxTime(s: string | null | undefined): number {
  if (!s) return NaN;
  const m = /^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d(?:\.\d+)?)\s*([+-]\d\d:?\d\d|Z)?$/.exec(s.trim());
  if (!m) return Date.parse(s);
  return Date.parse(`${m[1]}T${m[2]}${m[3] ?? ''}`);
}

export interface LiveSettings {
  enabled: boolean;
  /** Which DJ app to follow; 'auto' follows whichever one is in use */
  app: 'auto' | LiveApp;
  /** Add tracks you play that aren't in the library yet (with the DJ app's BPM and key) */
  autoAdd: boolean;
}

export const DEFAULT_LIVE: LiveSettings = { enabled: false, app: 'auto', autoAdd: true };

export interface LiveEntryView extends LiveEntry {
  /** The matching library track, if any */
  trackId: string | null;
}

export interface LiveStatus {
  settings: LiveSettings;
  detected: Record<LiveApp, boolean>;
  /** The app being followed right now */
  app: LiveApp | null;
  appName: string;
  ok: boolean;
  active: boolean;
  message: string;
  now: LiveEntryView | null;
  decks: LiveEntryView[];
  played: LiveEntryView[];
  stats: SetStats | null;
  sessionStartedAt: number | null;
  /** Bumps whenever a different track goes on air */
  seq: number;
  /** Bumps whenever Live link adds or updates library tracks (the app reloads its list) */
  libraryRev: number;
  checkedAt: number;
}
