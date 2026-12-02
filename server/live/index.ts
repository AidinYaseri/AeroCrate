/**
 * Live link: Aero Crate runs next to Serato DJ or rekordbox and follows what you play.
 * Polls the DJ app's own history (read-only) every couple of seconds while it's switched on,
 * and when a new track goes on air it sets Now playing, logs it in Tonight and marks it played.
 */
import express, { type NextFunction, type Request, type Response } from 'express';
import { DEFAULT_LIVE, LIVE_APP_NAME, currentDecks, liveToInput, matchLibrary, pickNowPlaying, playedInOrder, setStats, type LiveApp, type LiveEntry, type LiveEntryView, type LiveSettings, type LiveSnapshot, type LiveStatus } from '../../shared/live';
import type { TrackInput } from '../../shared/normalize';
import type { Track } from '../../shared/types';
import type { Store } from '../store';
import { findRekordboxDb, readRekordbox, readRekordboxLibrary, rekordboxStamp } from './rekordbox';
import { findSeratoDb, readSerato, seratoStamp } from './serato';

type Reader = { find: () => string | null; stamp: (p: string) => string; read: (p: string, now: number) => LiveSnapshot };

const READERS: Record<LiveApp, Reader> = {
  serato: { find: () => findSeratoDb(), stamp: seratoStamp, read: (p, now) => readSerato(p, now) },
  rekordbox: { find: () => findRekordboxDb(), stamp: rekordboxStamp, read: (p, now) => readRekordbox(p, now) },
};

const POLL_MS = 2000;

export class LiveLink {
  /** Set by the Spotify router: looks up a Spotify track by id when you're connected. */
  lookupSpotify: ((id: string) => Promise<TrackInput | null>) | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private busy = false;
  private cache = new Map<LiveApp, { stamp: string; minute: number; snap: LiveSnapshot }>();
  private spotifyCache = new Map<string, TrackInput | null>();
  private lastNowId = '';
  /** What onAir worked out for the current track (Spotify title for hidden rekordbox tracks) */
  private lastNowView: LiveEntryView | null = null;
  private seq = 0;
  private libraryRev = 0;
  private status: LiveStatus;

  constructor(private store: Store, private readers: Record<LiveApp, Reader> = READERS) {
    this.status = this.emptyStatus();
    if (this.settings().enabled) this.start();
  }

  settings(): LiveSettings {
    return { ...DEFAULT_LIVE, ...(this.store.getKV<Partial<LiveSettings>>('live.settings') ?? {}) };
  }

  saveSettings(patch: Partial<LiveSettings>): LiveSettings {
    const next: LiveSettings = { ...this.settings() };
    if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled;
    if (patch.app === 'auto' || patch.app === 'serato' || patch.app === 'rekordbox') next.app = patch.app;
    if (typeof patch.autoAdd === 'boolean') next.autoAdd = patch.autoAdd;
    this.store.setKV('live.settings', next);
    this.cache.clear();
    this.lastNowId = '';
    this.lastNowView = null;
    if (next.enabled) this.start();
    else this.stop();
    this.status = { ...this.status, settings: next };
    return next;
  }

  private emptyStatus(): LiveStatus {
    return {
      settings: this.settings(),
      detected: { serato: false, rekordbox: false },
      app: null,
      appName: '',
      ok: false,
      active: false,
      message: '',
      now: null,
      decks: [],
      played: [],
      stats: null,
      sessionStartedAt: null,
      seq: this.seq,
      libraryRev: this.libraryRev,
      checkedAt: 0,
    };
  }

  getStatus(): LiveStatus {
    if (!this.status.settings.enabled) {
      return { ...this.emptyStatus(), detected: { serato: !!this.readers.serato.find(), rekordbox: !!this.readers.rekordbox.find() } };
    }
    return this.status;
  }

  start() {
    if (this.timer) return;
    const loop = async () => {
      await this.poll();
      if (this.timer) this.timer = setTimeout(loop, POLL_MS);
    };
    this.timer = setTimeout(loop, 0);
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Read the DJ app(s) once and update the status. Safe to call directly (tests). */
  async poll(now = Date.now()): Promise<LiveStatus> {
    if (this.busy) return this.status;
    this.busy = true;
    try {
      const settings = this.settings();
      const apps: LiveApp[] = settings.app === 'auto' ? ['serato', 'rekordbox'] : [settings.app];
      const detected: Record<LiveApp, boolean> = { serato: false, rekordbox: false };
      const snaps: LiveSnapshot[] = [];
      for (const app of (['serato', 'rekordbox'] as LiveApp[])) {
        const path = this.readers[app].find();
        detected[app] = !!path;
        if (!path || !apps.includes(app)) continue;
        snaps.push(this.snapshot(app, path, now));
      }
      const snap = choose(snaps);
      if (!snap) {
        const which = settings.app === 'auto' ? 'Serato DJ or rekordbox' : LIVE_APP_NAME[settings.app];
        this.status = { ...this.emptyStatus(), settings, detected, message: `${which} isn’t installed on this PC (no library found).`, checkedAt: now };
        return this.status;
      }

      const tracks = this.store.listTracks();
      const view = (e: LiveEntry): LiveEntryView => ({ ...e, trackId: matchLibrary(e, tracks)?.id ?? null });
      const nowEntry = snap.active ? pickNowPlaying(snap.entries) : null;
      let nowView = nowEntry ? view(nowEntry) : null;

      if (nowEntry && nowEntry.id !== this.lastNowId) {
        this.lastNowId = nowEntry.id;
        nowView = await this.onAir(nowEntry, nowView!, settings, tracks);
        this.lastNowView = nowView;
        this.seq++;
      } else if (nowView && this.lastNowView?.id === nowView.id) {
        const prev = this.lastNowView;
        // Keep the track found when it went on air, unless it has since been deleted from the library.
        const kept = prev.trackId && tracks.some((t) => t.id === prev.trackId) ? prev.trackId : null;
        nowView = { ...nowView, artist: prev.artist, title: prev.title, hidden: prev.hidden, trackId: nowView.trackId ?? kept };
      }

      const played = playedInOrder(snap.entries).map(view);
      this.status = {
        settings,
        detected,
        app: snap.app,
        appName: LIVE_APP_NAME[snap.app],
        ok: snap.ok,
        active: snap.active,
        message: snap.message,
        now: nowView,
        decks: snap.active ? currentDecks(snap.entries).filter((d) => d.loaded).map(view) : [],
        played: played.slice(-60),
        stats: snap.active ? setStats(played, snap.sessionStartedAt, now) : null,
        sessionStartedAt: snap.sessionStartedAt,
        seq: this.seq,
        libraryRev: this.libraryRev,
        checkedAt: now,
      };
      return this.status;
    } catch (e) {
      this.status = { ...this.status, ok: false, message: `Live link error: ${(e as Error).message}`, checkedAt: now };
      return this.status;
    } finally {
      this.busy = false;
    }
  }

  /** Re-read only when the app wrote something (or once a minute, so "active" can expire). */
  private snapshot(app: LiveApp, path: string, now: number): LiveSnapshot {
    const stamp = this.readers[app].stamp(path);
    const minute = Math.floor(now / 60_000);
    const hit = this.cache.get(app);
    if (hit && hit.stamp === stamp && hit.minute === minute && hit.snap.ok) return hit.snap;
    const snap = this.readers[app].read(path, now);
    this.cache.set(app, { stamp, minute, snap });
    return snap;
  }

  /** A new track is on air: find (or add) it in the library, log it in Tonight, mark it played. */
  private async onAir(e: LiveEntry, v: LiveEntryView, settings: LiveSettings, tracks: Track[]): Promise<LiveEntryView> {
    let input: TrackInput | null = e.hidden ? null : liveToInput(e);
    let trackId = v.trackId;
    // rekordbox hides streaming titles: ask Spotify (when connected) what the track is
    if (!trackId && e.hidden && e.spotifyId) {
      const found = await this.spotifyTrack(e.spotifyId);
      if (found) {
        input = { ...found, bpm: e.bpm, key: e.key || null, genre: e.genre };
        trackId = matchLibrary({ ...e, hidden: false, artist: found.artist ?? '', title: `${found.title ?? ''}${found.version ? ` - ${found.version}` : ''}` }, tracks)?.id ?? null;
      }
    }
    if (trackId) {
      // Fill what the library is missing (BPM, key, length…) from the DJ software's analysis.
      // For a hidden streaming track only the numbers are used, never the (unknown) name.
      const fill: TrackInput = input ?? { bpm: e.bpm, key: e.key || null, genre: e.genre, duration: e.durationSec };
      if (this.store.mergeInto(trackId, fill, e.app)) this.libraryRev++;
      if (!input) {
        const t = this.store.getTrack(trackId);
        if (t) input = { artist: t.artist, title: t.title, version: t.version };
      }
    } else if (!trackId && input && settings.autoAdd && (input.title || input.artist)) {
      const r = this.store.addTracks([input], e.app);
      trackId = r.results[0]?.id ?? null;
      this.libraryRev++;
    }
    if (trackId) {
      this.store.appendHistory(trackId, new Date(e.startedAt || Date.now()).toISOString());
      this.store.setPlayed([trackId], true);
      this.libraryRev++; // the app reloads, so the played flag shows and isn't recommended again
    }
    const label = input ? { artist: input.artist ?? e.artist, title: [input.title, input.version].filter(Boolean).join(' - ') || e.title } : {};
    return { ...v, ...label, hidden: e.hidden && !input, trackId };
  }

  private async spotifyTrack(id: string): Promise<TrackInput | null> {
    if (this.spotifyCache.has(id)) return this.spotifyCache.get(id)!;
    let out: TrackInput | null = null;
    try {
      out = (await this.lookupSpotify?.(id)) ?? null;
    } catch {
      out = null;
    }
    this.spotifyCache.set(id, out);
    return out;
  }

  /** Add one live entry (from the status) to the library. */
  addEntry(entryId: string): Track | null {
    const s = this.status;
    const e = [s.now, ...s.decks, ...s.played].find((x) => x?.id === entryId);
    if (!e || e.hidden) return null;
    const r = this.store.addTracks([liveToInput(e)], e.app);
    const id = r.results[0]?.id;
    this.libraryRev++;
    this.status = { ...s, libraryRev: this.libraryRev };
    for (const list of [s.decks, s.played]) for (const x of list) if (x.id === entryId) x.trackId = id ?? null;
    if (s.now?.id === entryId && id) {
      s.now.trackId = id;
      if (this.lastNowView?.id === entryId) this.lastNowView.trackId = id;
      this.store.appendHistory(id, new Date(e.startedAt || Date.now()).toISOString());
      this.store.setPlayed([id], true);
    }
    return id ? this.store.getTrack(id) : null;
  }

  importRekordboxLibrary() {
    const path = this.readers.rekordbox.find();
    if (!path) throw Object.assign(new Error('rekordbox isn’t installed on this PC (no master.db found).'), { status: 404 });
    const { rows, hidden } = readRekordboxLibrary(path);
    const { added, merged, skipped } = this.store.addTracks(rows, 'rekordbox');
    this.libraryRev++;
    const warnings: string[] = [];
    if (merged) warnings.push(`${merged} track${merged > 1 ? 's' : ''} already in your library got BPM, key or playlists filled in.`);
    if (skipped) warnings.push(`${skipped} track${skipped > 1 ? 's were' : ' was'} already up to date.`);
    if (hidden) warnings.push(`${hidden} streaming track${hidden > 1 ? 's' : ''} skipped: rekordbox hides their titles. Import them from Spotify instead; Live link still recognises them.`);
    return { added: added.length, total: rows.length, warnings };
  }
}

/** Follow the app that's in a session; if both are, the one that logged a track most recently. */
function choose(snaps: LiveSnapshot[]): LiveSnapshot | null {
  if (!snaps.length) return null;
  const last = (s: LiveSnapshot) => Math.max(0, ...s.entries.map((e) => e.startedAt));
  return [...snaps].sort((a, b) => Number(b.active) - Number(a.active) || Number(b.ok) - Number(a.ok) || last(b) - last(a))[0];
}

export function createLiveRouter(live: LiveLink) {
  const r = express.Router();
  r.use(express.json());
  const wrap = (fn: (req: Request, res: Response) => unknown) => async (req: Request, res: Response, next: NextFunction) => {
    try {
      const out = await fn(req, res);
      if (out !== undefined && !res.headersSent) res.json(out);
    } catch (e) {
      next(e);
    }
  };
  r.get('/status', wrap(() => live.getStatus()));
  r.put('/settings', wrap(async (req) => {
    live.saveSettings((req.body ?? {}) as Partial<LiveSettings>);
    return live.settings().enabled ? await live.poll() : live.getStatus();
  }));
  r.post('/add', wrap((req, res) => {
    const t = live.addEntry(String(req.body?.id ?? ''));
    if (!t) return res.status(404).json({ error: 'That track isn’t on the live list any more.' });
    return t;
  }));
  r.post('/rekordbox/import', wrap(() => live.importRekordboxLibrary()));
  r.use((err: Error & { status?: number }, _req: Request, res: Response, _next: NextFunction) => {
    void _next;
    res.status(err.status ?? 500).json({ error: err.message || 'Something went wrong.' });
  });
  return r;
}
