/**
 * SQLite storage using Node's built-in `node:sqlite` (Node 22.13+), so there is no native
 * module to compile on Windows.
 */
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, extname } from 'node:path';
import { demoTracks } from '../shared/demoLibrary';
import { applyEdit, buildTrack, fillMissing, matchKey, newId, type TrackInput } from '../shared/normalize';
import type { HistoryEntry } from '../shared/exporters';
import { DEFAULT_MIX_PREFS, type SavedSet, type Settings, type Track, type TrackSource, type WishlistItem } from '../shared/types';

type Row = Record<string, unknown>;

/** Audio the player may stream from disk; a track's filePath never serves other kinds of file. */
export const AUDIO_FILE_RE = /^\.(mp3|wav|wave|flac|m4a|mp4|aac|alac|ogg|oga|opus|aif|aiff|wma|webm)$/i;

/** An audio file that is on this computer right now. */
export function isAudioFileOnDisk(path: string): boolean {
  if (!path || !AUDIO_FILE_RE.test(extname(path))) return false;
  try {
    return existsSync(path) && statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * A re-import of a recording that brings a playable audio file repoints a track whose own file
 * is gone (moved to another drive, renamed folder) or isn't audio. A path that still works is kept.
 */
function repointFile(cur: Track, next: Track | null, incoming: Track): Track | null {
  const path = incoming.filePath;
  if (!path || path === cur.filePath || !cur.filePath) return next;
  if (isAudioFileOnDisk(cur.filePath) || !isAudioFileOnDisk(path)) return next;
  return { ...(next ?? cur), filePath: path };
}

const DEFAULT_SETTINGS: Settings = { providerEnabled: false, mixPrefs: DEFAULT_MIX_PREFS };

export class Store {
  db: DatabaseSync;

  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS tracks (
        id TEXT PRIMARY KEY,
        artist TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL DEFAULT '',
        version TEXT NOT NULL DEFAULT '',
        is_remix INTEGER NOT NULL DEFAULT 0,
        bpm REAL,
        key_raw TEXT NOT NULL DEFAULT '',
        camelot TEXT,
        genre TEXT NOT NULL DEFAULT '',
        subgenre TEXT NOT NULL DEFAULT '',
        tags_json TEXT NOT NULL DEFAULT '{}',
        energy INTEGER,
        duration_sec INTEGER,
        artwork_url TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL,
        prov_json TEXT NOT NULL DEFAULT '{}',
        played INTEGER NOT NULL DEFAULT 0,
        crates_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS wishlist (
        id TEXT PRIMARY KEY,
        data_json TEXT NOT NULL,
        added_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sets (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        config_json TEXT NOT NULL,
        slots_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL
      );
    `);
    // Migration: link to the track on its source service (added with the Spotify import).
    const cols = (this.db.prepare('PRAGMA table_info(tracks)').all() as Row[]).map((c) => c.name);
    if (!cols.includes('external_url')) this.db.exec("ALTER TABLE tracks ADD COLUMN external_url TEXT NOT NULL DEFAULT ''");
    if (!cols.includes('file_path')) this.db.exec("ALTER TABLE tracks ADD COLUMN file_path TEXT NOT NULL DEFAULT ''");
    // Embedded cover art lives in its own table so the track list stays small.
    this.db.exec('CREATE TABLE IF NOT EXISTS artwork (track_id TEXT PRIMARY KEY, mime TEXT NOT NULL, data BLOB NOT NULL)');
    const inline = this.db.prepare("SELECT id, artwork_url FROM tracks WHERE artwork_url LIKE 'data:%'").all() as Row[];
    for (const row of inline) this.db.prepare('UPDATE tracks SET artwork_url = ? WHERE id = ?').run(this.saveArtwork(row.id as string, row.artwork_url as string), row.id as string);
  }

  close() {
    this.db.close();
  }

  // ---------- tracks ----------
  private toTrack(r: Row): Track {
    return {
      id: r.id as string,
      artist: r.artist as string,
      title: r.title as string,
      version: r.version as string,
      isRemix: !!r.is_remix,
      bpm: (r.bpm as number | null) ?? null,
      keyRaw: r.key_raw as string,
      camelot: (r.camelot as string | null) ?? null,
      genre: r.genre as string,
      subgenre: r.subgenre as string,
      tags: JSON.parse(r.tags_json as string),
      energy: (r.energy as number | null) ?? null,
      durationSec: (r.duration_sec as number | null) ?? null,
      artworkUrl: r.artwork_url as string,
      externalUrl: (r.external_url as string) ?? '',
      filePath: (r.file_path as string) ?? '',
      source: r.source as TrackSource,
      prov: JSON.parse(r.prov_json as string),
      played: !!r.played,
      crates: JSON.parse(r.crates_json as string),
      createdAt: r.created_at as string,
    };
  }

/** Store a data: URL image for a track and return the URL that serves it. */
  private saveArtwork(trackId: string, dataUrl: string): string {
    const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(dataUrl);
    if (!m) return '';
    const bytes = m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]));
    this.db.prepare('INSERT INTO artwork (track_id, mime, data) VALUES (?,?,?) ON CONFLICT(track_id) DO UPDATE SET mime = excluded.mime, data = excluded.data').run(trackId, m[1] || 'image/jpeg', bytes);
    return `/api/artwork/${encodeURIComponent(trackId)}?v=${bytes.length}`;
  }

  getArtwork(trackId: string): { mime: string; data: Uint8Array } | null {
    const r = this.db.prepare('SELECT mime, data FROM artwork WHERE track_id = ?').get(trackId) as Row | undefined;
    return r ? { mime: r.mime as string, data: r.data as Uint8Array } : null;
  }

  private pruneArtwork() {
    this.db.exec('DELETE FROM artwork WHERE track_id NOT IN (SELECT id FROM tracks)');
  }

  private writeTrack(t: Track) {
    if (t.artworkUrl?.startsWith('data:')) t = { ...t, artworkUrl: this.saveArtwork(t.id, t.artworkUrl) };
    this.db
      .prepare(
        `INSERT INTO tracks (id, artist, title, version, is_remix, bpm, key_raw, camelot, genre, subgenre, tags_json, energy, duration_sec, artwork_url, source, prov_json, played, crates_json, created_at, updated_at, external_url, file_path)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET artist=excluded.artist, title=excluded.title, version=excluded.version, is_remix=excluded.is_remix,
           bpm=excluded.bpm, key_raw=excluded.key_raw, camelot=excluded.camelot, genre=excluded.genre, subgenre=excluded.subgenre,
           tags_json=excluded.tags_json, energy=excluded.energy, duration_sec=excluded.duration_sec, artwork_url=excluded.artwork_url,
           source=excluded.source, prov_json=excluded.prov_json, played=excluded.played, crates_json=excluded.crates_json, updated_at=excluded.updated_at, external_url=excluded.external_url, file_path=excluded.file_path`,
      )
      .run(
        t.id, t.artist, t.title, t.version, t.isRemix ? 1 : 0, t.bpm, t.keyRaw, t.camelot, t.genre, t.subgenre,
        JSON.stringify(t.tags), t.energy, t.durationSec, t.artworkUrl, t.source, JSON.stringify(t.prov), t.played ? 1 : 0,
        JSON.stringify(t.crates), t.createdAt, new Date().toISOString(), t.externalUrl ?? '', t.filePath ?? '',
      );
  }

  listTracks(): Track[] {
    return (this.db.prepare('SELECT * FROM tracks ORDER BY artist COLLATE NOCASE, title COLLATE NOCASE').all() as Row[]).map((r) => this.toTrack(r));
  }

  getTrack(id: string): Track | null {
    const r = this.db.prepare('SELECT * FROM tracks WHERE id = ?').get(id) as Row | undefined;
    return r ? this.toTrack(r) : null;
  }

  /**
   * Insert tracks. A track matching one already in the library (same first artist, title and
   * version, ignoring punctuation and featuring credits) is not duplicated: its missing BPM, key,
   * genre, energy, length and tags are filled in from the import and new crates are added.
   */
  addTracks(inputs: TrackInput[], source: TrackSource): { added: Track[]; skipped: number; merged: number; results: Array<{ id: string; status: 'added' | 'updated' | 'unchanged' }> } {
    const all = this.listTracks();
    const byKey = new Map(all.map((t) => [matchKey(t), t] as const));
    const ids = new Set(all.map((t) => t.id));
    const added: Track[] = [];
    const results: Array<{ id: string; status: 'added' | 'updated' | 'unchanged' }> = [];
    let skipped = 0;
    let merged = 0;
    this.db.exec('BEGIN');
    try {
      for (const input of inputs) {
        let t = buildTrack(input, source);
        const key = matchKey(t);
        const cur = byKey.get(key);
        if (cur) {
          const next = repointFile(cur, fillMissing(cur, t), t);
          if (next) {
            this.writeTrack(next);
            byKey.set(key, next);
            merged++;
            results.push({ id: cur.id, status: 'updated' });
          } else {
            skipped++;
            results.push({ id: cur.id, status: 'unchanged' });
          }
          continue;
        }
        // A new recording never takes over another track's row (an id is only a hint).
        if (ids.has(t.id)) t = { ...t, id: newId() };
        ids.add(t.id);
        byKey.set(key, t);
        this.writeTrack(t);
        added.push(t);
        results.push({ id: t.id, status: 'added' });
      }
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    return { added, skipped, merged, results };
  }

  /**
   * Save audio-analysis estimates. Fields that were imported or entered by you are kept
   * unless `overwrite` is set; everything written here is labelled "estimated".
   */
  applyAnalysis(id: string, a: { bpm?: number | null; camelot?: string | null; energy?: number | null }, overwrite = false): Track | null {
    const cur = this.getTrack(id);
    if (!cur) return null;
    const next: Track = { ...cur, prov: { ...cur.prov } };
    const canSet = (p: Track['prov'][keyof Track['prov']]) => overwrite || !p || p === 'missing' || p === 'estimated';
    if (a.bpm && a.bpm > 0 && canSet(cur.prov.bpm)) {
      next.bpm = Math.round(a.bpm * 100) / 100;
      next.prov.bpm = 'estimated';
    }
    if (a.camelot && canSet(cur.prov.key)) {
      next.camelot = a.camelot;
      next.keyRaw = a.camelot;
      next.prov.key = 'estimated';
    }
    if (a.energy && canSet(cur.prov.energy)) {
      next.energy = Math.max(1, Math.min(10, Math.round(a.energy)));
      next.prov.energy = 'estimated';
    }
    this.writeTrack(next);
    return next;
  }

  /** Fill missing fields of an existing track from another copy of it (e.g. what Serato knows). */
  mergeInto(id: string, input: TrackInput, source: TrackSource): Track | null {
    const cur = this.getTrack(id);
    if (!cur) return null;
    const incoming = buildTrack(input, source);
    const next = repointFile(cur, fillMissing(cur, incoming), incoming);
    if (!next) return null;
    this.writeTrack(next);
    return next;
  }

  // ---------- tonight's history (what you played, in order) ----------
  getHistory(): HistoryEntry[] {
    return this.getKV<HistoryEntry[]>('history') ?? [];
  }

  /** Log a played track; a repeat of the last entry is ignored. Keeps the newest 500. */
  appendHistory(trackId: string, at = new Date().toISOString()): HistoryEntry[] {
    const list = this.getHistory();
    if (list[list.length - 1]?.trackId !== trackId) list.push({ trackId, at });
    const kept = list.slice(-500);
    this.setKV('history', kept);
    return kept;
  }

  setHistory(list: HistoryEntry[]) {
    this.setKV('history', list);
  }

  /** Fill an empty genre and/or empty mood tags from crowd data (never overwrites your values). */
  applyCrowdTags(id: string, genre: string, moods: string[]): Track | null {
    const cur = this.getTrack(id);
    if (!cur) return null;
    const next: Track = { ...cur, prov: { ...cur.prov }, tags: { ...cur.tags } };
    let changed = false;
    if (!cur.genre && genre) {
      next.genre = genre;
      next.prov.genre = 'imported';
      changed = true;
    }
    if (!cur.tags.mood.length && moods.length) {
      next.tags.mood = moods;
      if (cur.prov.tags !== 'user') next.prov.tags = 'imported';
      changed = true;
    }
    if (!changed) return null;
    this.writeTrack(next);
    return next;
  }

  updateTrack(id: string, patch: Partial<Track>): Track | null {
    const cur = this.getTrack(id);
    if (!cur) return null;
    // filePath comes only from imports (file picker, DJ software), never from an edit.
    const { id: _ignore, prov: _p, createdAt: _c, source: _s, filePath: _f, ...rest } = patch;
    void _ignore; void _p; void _c; void _s; void _f;
    const next = applyEdit(cur, rest);
    this.writeTrack(next);
    return next;
  }

  setPlayed(ids: string[], played: boolean) {
    const stmt = this.db.prepare('UPDATE tracks SET played = ?, updated_at = ? WHERE id = ?');
    const now = new Date().toISOString();
    for (const id of ids) stmt.run(played ? 1 : 0, now, id);
  }

  resetPlayed() {
    this.db.prepare('UPDATE tracks SET played = 0').run();
  }

  deleteTrack(id: string) {
    this.db.prepare('DELETE FROM tracks WHERE id = ?').run(id);
    this.pruneArtwork();
  }

  deleteBySource(source: TrackSource | string) {
    const n = Number(this.db.prepare('DELETE FROM tracks WHERE source = ?').run(source).changes);
    this.pruneArtwork();
    return n;
  }

  deleteTracks(ids: string[]) {
    const stmt = this.db.prepare('DELETE FROM tracks WHERE id = ?');
    let n = 0;
    this.db.exec('BEGIN');
    for (const id of ids) n += Number(stmt.run(id).changes);
    this.db.exec('COMMIT');
    this.pruneArtwork();
    return n;
  }

  /**
   * Remove a crate. With deleteTracks, tracks that are only in this crate are deleted and tracks that
   * are also in other crates just lose the label; without it, every track keeps existing.
   */
  deleteCrate(crate: string, deleteTracks: boolean) {
    let deleted = 0;
    let unlabelled = 0;
    this.db.exec('BEGIN');
    try {
      for (const t of this.listTracks().filter((x) => x.crates.includes(crate))) {
        const rest = t.crates.filter((c) => c !== crate);
        if (deleteTracks && rest.length === 0) {
          this.db.prepare('DELETE FROM tracks WHERE id = ?').run(t.id);
          deleted++;
        } else {
          this.writeTrack({ ...t, crates: rest });
          unlabelled++;
        }
      }
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    this.pruneArtwork();
    return { deleted, unlabelled };
  }

  clearTracks() {
    this.db.prepare('DELETE FROM tracks').run();
    this.pruneArtwork();
  }

  loadDemo() {
    const existing = new Set(this.listTracks().map((t) => t.id));
    const demo = demoTracks(new Date().toISOString()).filter((t) => !existing.has(t.id));
    this.db.exec('BEGIN');
    for (const t of demo) this.writeTrack(t);
    this.db.exec('COMMIT');
    return demo.length;
  }

  // ---------- wishlist ----------
  listWishlist(): WishlistItem[] {
    return (this.db.prepare('SELECT data_json FROM wishlist ORDER BY added_at DESC').all() as Row[]).map((r) => JSON.parse(r.data_json as string));
  }

  addWishlist(item: Omit<WishlistItem, 'id' | 'addedAt'> & { id?: string }): WishlistItem {
    const dup = this.listWishlist().find((w) => (item.url && w.url === item.url) || (w.artist.toLowerCase() === item.artist.toLowerCase() && w.title.toLowerCase() === item.title.toLowerCase() && w.version === item.version));
    if (dup) return dup;
    const full: WishlistItem = { ...item, id: item.id ?? newId('w'), addedAt: new Date().toISOString() };
    this.db.prepare('INSERT INTO wishlist (id, data_json, added_at) VALUES (?,?,?)').run(full.id, JSON.stringify(full), full.addedAt);
    return full;
  }

  deleteWishlist(id: string) {
    this.db.prepare('DELETE FROM wishlist WHERE id = ?').run(id);
  }

  // ---------- sets ----------
  listSets(): SavedSet[] {
    return (this.db.prepare('SELECT * FROM sets ORDER BY updated_at DESC').all() as Row[]).map((r) => ({
      id: r.id as string,
      name: r.name as string,
      config: JSON.parse(r.config_json as string),
      slots: JSON.parse(r.slots_json as string),
      updatedAt: r.updated_at as string,
    }));
  }

  saveSet(s: Omit<SavedSet, 'id' | 'updatedAt'> & { id?: string }): SavedSet {
    const full: SavedSet = { ...s, id: s.id ?? newId('s'), updatedAt: new Date().toISOString() };
    this.db
      .prepare(
        `INSERT INTO sets (id, name, config_json, slots_json, updated_at) VALUES (?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET name=excluded.name, config_json=excluded.config_json, slots_json=excluded.slots_json, updated_at=excluded.updated_at`,
      )
      .run(full.id, full.name, JSON.stringify(full.config), JSON.stringify(full.slots), full.updatedAt);
    return full;
  }

  deleteSet(id: string) {
    this.db.prepare('DELETE FROM sets WHERE id = ?').run(id);
  }

  // ---------- settings ----------
  getSettings(): Settings {
    const r = this.db.prepare("SELECT value_json FROM settings WHERE key = 'app'").get() as Row | undefined;
    const saved = r ? JSON.parse(r.value_json as string) : {};
    return { ...DEFAULT_SETTINGS, ...saved, mixPrefs: { ...DEFAULT_MIX_PREFS, ...(saved.mixPrefs ?? {}) } };
  }

  saveSettings(patch: Partial<Settings>): Settings {
    const next = { ...this.getSettings(), ...patch };
    this.db.prepare("INSERT INTO settings (key, value_json) VALUES ('app', ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json").run(JSON.stringify(next));
    return next;
  }

  /** Private key/value storage (e.g. Spotify tokens). Never sent to the browser as-is. */
  getKV<T>(key: string): T | null {
    const r = this.db.prepare('SELECT value_json FROM settings WHERE key = ?').get(`kv:${key}`) as Row | undefined;
    return r ? (JSON.parse(r.value_json as string) as T) : null;
  }

  setKV(key: string, value: unknown) {
    this.db.prepare('INSERT INTO settings (key, value_json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json').run(`kv:${key}`, JSON.stringify(value));
  }

  deleteKV(key: string) {
    this.db.prepare('DELETE FROM settings WHERE key = ?').run(`kv:${key}`);
  }

  getFlag(key: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM settings WHERE key = ?').get(`flag:${key}`);
  }

  setFlag(key: string) {
    this.db.prepare("INSERT OR IGNORE INTO settings (key, value_json) VALUES (?, 'true')").run(`flag:${key}`);
  }
}

