/**
 * rekordbox 6/7 keeps its library and play history in master.db (SQLCipher-encrypted SQLite).
 * We READ it only: copy the bytes, decrypt them in memory (sqlcipher.ts), write the plain copy to
 * a private temp file, query it and delete it. Rekordbox's own files are never opened for writing.
 *
 * - History: a "HISTORY yyyy-mm-dd" playlist per day (djmdHistory) and its tracks (djmdSongHistory).
 *   Rekordbox adds a track there shortly after you start playing it; it has no deck information.
 * - Streaming tracks (Spotify, TIDAL…): rekordbox 7 encrypts their title and artist separately
 *   ("$A7:…") to honour the services' licences. We don't touch that; Spotify tracks are still
 *   recognised by their Spotify id, which is stored in the clear.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseRekordboxTime, spotifyIdFrom, type LiveEntry, type LiveSnapshot } from '../../shared/live';
import { energyFromComment } from '../../shared/importers';
import type { TrackInput } from '../../shared/normalize';
import { CipherError, decryptDatabase } from './sqlcipher';
import { rekordboxKey } from './rekordbox-key';

type Row = Record<string, unknown>;

/** master.db: from rekordbox's own options.json ("db-path"), else the default location. */
export function findRekordboxDb(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.AERO_REKORDBOX_DB) return existsSync(env.AERO_REKORDBOX_DB) ? env.AERO_REKORDBOX_DB : null;
  const roots: string[] = [];
  if (env.APPDATA) roots.push(join(env.APPDATA, 'Pioneer'));
  if (env.HOME) roots.push(join(env.HOME, 'Library', 'Application Support', 'Pioneer'));
  for (const root of roots) {
    try {
      const opts = JSON.parse(readFileSync(join(root, 'rekordboxAgent', 'storage', 'options.json'), 'utf8')) as { options?: unknown[] };
      const entry = (opts.options ?? []).find((o): o is [string, string] => Array.isArray(o) && o[0] === 'db-path' && typeof o[1] === 'string');
      if (entry && existsSync(entry[1])) return entry[1];
    } catch {
      /* no options.json */
    }
    const def = join(root, 'rekordbox', 'master.db');
    if (existsSync(def)) return def;
  }
  return null;
}

export function rekordboxStamp(dbPath: string): string {
  return [dbPath, `${dbPath}-wal`]
    .map((p) => {
      try {
        const s = statSync(p);
        return `${s.size}:${s.mtimeMs}`;
      } catch {
        return '-';
      }
    })
    .join('|');
}

/** Decrypt a snapshot of master.db and run `fn` on it. Retries once if rekordbox was mid-write. */
export function withRekordbox<T>(dbPath: string, fn: (db: DatabaseSync) => T): T {
  let plain: Buffer | null = null;
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2 && !plain; attempt++) {
    try {
      const main = readFileSync(dbPath);
      const wal = existsSync(`${dbPath}-wal`) ? readFileSync(`${dbPath}-wal`) : null;
      plain = decryptDatabase(main, wal, rekordboxKey());
    } catch (e) {
      lastErr = e;
      if (e instanceof CipherError && /key/.test(e.message)) break;
    }
  }
  if (!plain) throw lastErr;
  const dir = mkdtempSync(join(tmpdir(), 'aero-rb-'));
  const file = join(dir, 'snapshot.db');
  let db: DatabaseSync | null = null;
  try {
    writeFileSync(file, plain);
    db = new DatabaseSync(file, { readOnly: true });
    return fn(db);
  } finally {
    try {
      db?.close();
    } catch {
      /* ignore */
    }
    rmSync(dir, { recursive: true, force: true });
  }
}

const HIDDEN = /^\$A\d+:/;
const str = (v: unknown) => (typeof v === 'string' ? v : v === null || v === undefined ? '' : String(v));
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'bigint' ? Number(v) : null);

/** Shared columns for a track (artist, key and genre names joined in). */
const CONTENT_SQL = `
  c.ID AS cid, c.Title AS title, a.Name AS artist, c.BPM AS bpm, k.ScaleName AS keyName, g.Name AS genre,
  c.Length AS length, c.FolderPath AS path, c.Subtitle AS mix, c.Commnt AS comment
  FROM djmdContent c
  LEFT JOIN djmdArtist a ON a.ID = c.ArtistID
  LEFT JOIN djmdKey k ON k.ID = c.KeyID
  LEFT JOIN djmdGenre g ON g.ID = c.GenreID`;

/** Rekordbox stores BPM × 100 (12800 = 128.00 BPM). */
export function rbBpm(v: unknown): number | null {
  const n = num(v);
  return n && n > 0 ? Math.round(n) / 100 : null;
}

function isLocal(path: string): boolean {
  return /^[a-z]:[\\/]/i.test(path) || path.startsWith('/') || path.startsWith('\\\\');
}

/** Read the newest history playlist. */
export function readRekordbox(dbPath: string, now = Date.now()): LiveSnapshot {
  const base: LiveSnapshot = { app: 'rekordbox', ok: false, active: false, message: '', sessionStartedAt: null, entries: [] };
  try {
    return withRekordbox(dbPath, (db) => {
      const hist = db
        .prepare("SELECT ID, Name, DateCreated, created_at FROM djmdHistory WHERE Attribute = 0 AND rb_local_deleted = 0 ORDER BY created_at DESC LIMIT 1")
        .get() as Row | undefined;
      if (!hist) return { ...base, ok: true, message: 'rekordbox hasn’t logged any history yet. Play a track in Performance mode.' };
      const rows = db
        .prepare(`SELECT h.ID AS hid, h.created_at AS at, ${CONTENT_SQL} JOIN djmdSongHistory h ON h.ContentID = c.ID WHERE h.HistoryID = ? AND h.rb_local_deleted = 0 ORDER BY h.TrackNo, h.created_at`)
        .all(str(hist.ID)) as Row[];
      const entries: LiveEntry[] = rows.map((r) => {
        const title = str(r.title);
        const artist = str(r.artist);
        const path = str(r.path);
        const hidden = HIDDEN.test(title) || HIDDEN.test(artist);
        return {
          app: 'rekordbox',
          id: `rekordbox:${str(r.hid)}`,
          deck: '',
          artist: hidden ? '' : artist,
          title: hidden ? '' : title,
          bpm: rbBpm(r.bpm),
          key: str(r.keyName),
          genre: HIDDEN.test(str(r.genre)) ? '' : str(r.genre),
          durationSec: num(r.length) || null,
          filePath: isLocal(path) ? path : '',
          spotifyId: spotifyIdFrom(path),
          startedAt: parseRekordboxTime(str(r.at)) || 0,
          played: true,
          loaded: false,
          hidden,
        };
      });
      const started = parseRekordboxTime(str(hist.created_at)) || parseRekordboxTime(str(hist.DateCreated)) || null;
      const last = entries[entries.length - 1]?.startedAt ?? started ?? 0;
      const active = now - last < 3 * 3600_000;
      return {
        ...base,
        ok: true,
        active,
        sessionStartedAt: started,
        entries,
        message: active ? '' : `Waiting for rekordbox. The last history is “${str(hist.Name)}”; new tracks appear shortly after you start playing them.`,
      };
    });
  } catch (e) {
    const msg = (e as Error).message;
    if (e instanceof CipherError && /key/.test(msg)) return { ...base, message: 'This rekordbox version’s library can’t be unlocked by Aero Crate. Use File → Export Collection in xml format instead.' };
    return { ...base, message: `Couldn’t read rekordbox’s library: ${msg}` };
  }
}

export interface RekordboxLibrary {
  rows: TrackInput[];
  /** Streaming tracks whose title rekordbox hides (they can come in through Spotify instead) */
  hidden: number;
}

/** The whole rekordbox collection with BPM, key, genre, rating and playlist names as crates. */
export function readRekordboxLibrary(dbPath: string): RekordboxLibrary {
  return withRekordbox(dbPath, (db) => {
    const crates = new Map<string, string[]>();
    const lists = db.prepare("SELECT ID, Name FROM djmdPlaylist WHERE Attribute = 0 AND rb_local_deleted = 0 AND Name <> 'CUE Analysis Playlist'").all() as Row[];
    const names = new Map(lists.map((p) => [str(p.ID), str(p.Name)] as const));
    for (const sp of db.prepare('SELECT PlaylistID, ContentID FROM djmdSongPlaylist WHERE rb_local_deleted = 0').all() as Row[]) {
      const name = names.get(str(sp.PlaylistID));
      if (!name) continue;
      const list = crates.get(str(sp.ContentID)) ?? [];
      if (!list.includes(name)) list.push(name);
      crates.set(str(sp.ContentID), list);
    }
    let hidden = 0;
    const rows: TrackInput[] = [];
    for (const r of db.prepare(`SELECT ${CONTENT_SQL} WHERE c.rb_local_deleted = 0`).all() as Row[]) {
      const path = str(r.path);
      // rekordbox's own sampler one-shots and bundled demo tracks aren't music you mix
      if (/[\\/]rekordbox[\\/]Sampler[\\/]|[\\/]PioneerDJ[\\/]Demo Tracks[\\/]/i.test(path)) continue;
      const title = str(r.title);
      const artist = str(r.artist);
      if (HIDDEN.test(title) || HIDDEN.test(artist)) {
        hidden++;
        continue;
      }
      const sid = spotifyIdFrom(path);
      const energy = energyFromComment(str(r.comment));
      rows.push({
        artist,
        title,
        version: HIDDEN.test(str(r.mix)) ? '' : str(r.mix),
        energy: energy ? Number(energy) : null,
        bpm: rbBpm(r.bpm),
        key: str(r.keyName) || null,
        genre: HIDDEN.test(str(r.genre)) ? '' : str(r.genre),
        duration: num(r.length) || null,
        filePath: isLocal(path) ? path : undefined,
        externalUrl: sid ? `https://open.spotify.com/track/${sid}` : undefined,
        crates: crates.get(str(r.cid)) ?? [],
      });
    }
    return { rows, hidden };
  });
}
