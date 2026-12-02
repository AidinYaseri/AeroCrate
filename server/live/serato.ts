/**
 * Serato DJ (4.0 and later) keeps its library and play history in SQLite:
 * %LOCALAPPDATA%\Serato\Library\master.sqlite. Every track you load is written to `history_entry`
 * straight away (deck, title, artist, BPM, key, load time) and `played` is set once it is played.
 * We open it read-only, run two small queries and close it again, so Serato is never blocked.
 */
import { copyFileSync, existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { spotifyIdFrom, type LiveEntry, type LiveSnapshot } from '../../shared/live';

type Row = Record<string, unknown>;

/** Where Serato DJ 4+/5 keeps master.sqlite (Windows and macOS). */
export function seratoCandidates(env: NodeJS.ProcessEnv = process.env): string[] {
  const out: string[] = [];
  if (env.AERO_SERATO_DB) out.push(env.AERO_SERATO_DB);
  if (env.LOCALAPPDATA) out.push(join(env.LOCALAPPDATA, 'Serato', 'Library', 'master.sqlite'));
  if (env.APPDATA) out.push(join(env.APPDATA, 'Serato', 'Library', 'master.sqlite'));
  if (env.HOME) {
    out.push(join(env.HOME, 'Library', 'Application Support', 'Serato', 'Library', 'master.sqlite'));
    out.push(join(env.HOME, 'Music', 'Serato', 'Library', 'master.sqlite'));
  }
  return out;
}

export function findSeratoDb(env: NodeJS.ProcessEnv = process.env): string | null {
  return seratoCandidates(env).find((p) => existsSync(p)) ?? null;
}

/** Changes whenever Serato writes (main file or its write-ahead log). */
export function seratoStamp(dbPath: string): string {
  const parts = [dbPath, `${dbPath}-wal`].map((p) => {
    try {
      const s = statSync(p);
      return `${s.size}:${s.mtimeMs}`;
    } catch {
      return '-';
    }
  });
  return parts.join('|');
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'bigint' ? Number(v) : null);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Serato stores local files relative to the drive they're on (e.g. "Users/me/Music/x.mp3"). */
function localPath(fileName: string, env: NodeJS.ProcessEnv): string {
  if (!fileName || fileName.includes('://')) return '';
  if (/^[a-z]:[\\/]/i.test(fileName) || fileName.startsWith('/') || fileName.startsWith('\\\\')) return fileName;
  const drive = env.SystemDrive || 'C:';
  return `${drive}/${fileName}`;
}

/** Read the latest Serato history session. Never writes. */
export function readSerato(dbPath: string, now = Date.now(), env: NodeJS.ProcessEnv = process.env): LiveSnapshot {
  const base: LiveSnapshot = { app: 'serato', ok: false, active: false, message: '', sessionStartedAt: null, entries: [] };
  let db: DatabaseSync | null = null;
  let copyDir = '';
  try {
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      db.exec('PRAGMA query_only = ON');
      db.prepare('SELECT 1 FROM history_session LIMIT 1').get();
    } catch (e) {
      // Some setups can't open a WAL database read-only in place (no shared-memory file yet):
      // read a private copy instead.
      if (!/unable to open|readonly|cantopen|disk i\/o/i.test((e as Error).message)) throw e;
      db?.close();
      copyDir = mkdtempSync(join(tmpdir(), 'aero-serato-'));
      const copy = join(copyDir, 'master.sqlite');
      copyFileSync(dbPath, copy);
      if (existsSync(`${dbPath}-wal`)) copyFileSync(`${dbPath}-wal`, `${copy}-wal`);
      db = new DatabaseSync(copy);
    }
    const session = db.prepare('SELECT id, start_time, end_time FROM history_session ORDER BY id DESC LIMIT 1').get() as Row | undefined;
    if (!session) return { ...base, ok: true, message: 'Serato hasn’t logged a session yet. Load a track in Serato DJ.' };
    const end = num(session.end_time);
    const open = end === null || end <= 0;
    // Serato 4 keeps only the base name in file_name; the drive-relative path is in portable_id.
    const hasPortable = (db.prepare('PRAGMA table_info(history_entry)').all() as Row[]).some((c) => c.name === 'portable_id');
    const rows = db
      .prepare(
        `SELECT id, deck, artist, name, bpm, key, genre, length_sec, length_ms, file_name, ${hasPortable ? 'portable_id' : "'' AS portable_id"}, start_time, end_time, played
         FROM history_entry WHERE session_id = ? ORDER BY start_time, id`,
      )
      .all(num(session.id)) as Row[];
    const entries: LiveEntry[] = rows.map((r) => {
      const fileName = str(r.file_name);
      const portable = str(r.portable_id);
      const lenSec = num(r.length_sec) ?? (num(r.length_ms) ? Math.round(num(r.length_ms)! / 1000) : null);
      const endT = num(r.end_time);
      return {
        app: 'serato',
        id: `serato:${num(r.id)}`,
        deck: str(r.deck),
        artist: str(r.artist),
        title: str(r.name),
        bpm: num(r.bpm),
        key: str(r.key),
        genre: str(r.genre),
        durationSec: lenSec && lenSec > 0 ? lenSec : null,
        filePath: localPath(portable || fileName, env),
        spotifyId: spotifyIdFrom(fileName || portable),
        startedAt: (num(r.start_time) ?? 0) * 1000,
        played: num(r.played) === 1,
        loaded: open && (endT === null || endT <= 0),
        hidden: false,
      };
    });
    const startedAt = (num(session.start_time) ?? 0) * 1000 || null;
    // A finished session that ended a while ago isn't "live" any more
    const recent = !open && end !== null && now - end * 1000 < 10 * 60_000;
    return {
      ...base,
      ok: true,
      active: open || recent,
      sessionStartedAt: startedAt,
      entries,
      message: open ? '' : 'Serato isn’t in a session right now. Open Serato DJ and load a track.',
    };
  } catch (e) {
    const msg = (e as Error).message;
    return { ...base, message: /locked|busy/i.test(msg) ? 'Serato is busy writing; trying again…' : `Couldn’t read Serato’s library: ${msg}` };
  } finally {
    try {
      db?.close();
    } catch {
      /* ignore */
    }
    if (copyDir) rmSync(copyDir, { recursive: true, force: true });
  }
}
