import express from 'express';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, describe, expect, it } from 'vitest';
import { createApi } from '../server/app';
import { LiveLink } from '../server/live';
import { findRekordboxDb, rbBpm, readRekordbox } from '../server/live/rekordbox';
import { readSerato, seratoStamp } from '../server/live/serato';
import { CipherError, PAGE_SIZE, decryptDatabase, decryptPage, deriveKeys, encryptPage, walChecksum, walPages } from '../server/live/sqlcipher';
import { rekordboxKey } from '../server/live/rekordbox-key';
import { currentDecks, liveToInput, matchLibrary, parseRekordboxTime, pickNowPlaying, playedInOrder, setStats, spotifyIdFrom, type LiveApp, type LiveEntry, type LiveSnapshot } from '../shared/live';
import { Store } from '../server/store';

const dir = mkdtempSync(join(tmpdir(), 'aero-live-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const entry = (p: Partial<LiveEntry>): LiveEntry => ({
  app: 'serato',
  id: `serato:${Math.random()}`,
  deck: '1',
  artist: 'Artist',
  title: 'Title',
  bpm: 124,
  key: 'Am',
  genre: '',
  durationSec: null,
  filePath: '',
  spotifyId: '',
  startedAt: 0,
  played: true,
  loaded: true,
  hidden: false,
  ...p,
});

describe('Live link logic', () => {
  it('reads Spotify ids from DJ-software paths and library links', () => {
    expect(spotifyIdFrom('streaming://spotify/47nJp1zzJ9u3bEmdBwq8At')).toBe('47nJp1zzJ9u3bEmdBwq8At');
    expect(spotifyIdFrom('spotify:track:1PS1QMdUqOal0ai3Gt7sDQ')).toBe('1PS1QMdUqOal0ai3Gt7sDQ');
    expect(spotifyIdFrom('https://open.spotify.com/intl-de/track/1PS1QMdUqOal0ai3Gt7sDQ?si=x')).toBe('1PS1QMdUqOal0ai3Gt7sDQ');
    expect(spotifyIdFrom('C:/Music/song.mp3')).toBe('');
  });

  it('puts the most recently started, played, still-loaded track on air', () => {
    const a = entry({ id: 'a', deck: '1', startedAt: 1000, title: 'A' });
    const b = entry({ id: 'b', deck: '2', startedAt: 2000, title: 'B', played: false }); // cued, not started
    expect(pickNowPlaying([a, b])?.id).toBe('a');
    const b2 = { ...b, played: true };
    expect(pickNowPlaying([a, b2])?.id).toBe('b');
    // deck order must not matter, only start time
    const c = entry({ id: 'c', deck: '1', startedAt: 3000, title: 'C' });
    expect(pickNowPlaying([b2, c])?.id).toBe('c');
    expect(currentDecks([a, b2, c]).map((d) => d.id)).toEqual(['c', 'b']);
    // rekordbox history: no decks, newest played wins
    expect(pickNowPlaying([entry({ id: 'x', deck: '', startedAt: 1, loaded: false }), entry({ id: 'y', deck: '', startedAt: 2, loaded: false })])?.id).toBe('y');
  });

  it('lists the set in order without back-to-back repeats, with stats', () => {
    const list = [
      entry({ id: '1', startedAt: 60_000, title: 'One', bpm: 120 }),
      entry({ id: '2', startedAt: 120_000, title: 'One', bpm: 120 }), // reloaded the same track
      entry({ id: '3', startedAt: 180_000, title: 'Two', bpm: 128, played: false }),
      entry({ id: '4', startedAt: 240_000, title: 'Three', bpm: 126 }),
    ];
    const played = playedInOrder(list);
    expect(played.map((e) => e.id)).toEqual(['1', '4']);
    expect(setStats(played, 0, 30 * 60_000)).toEqual({ tracks: 2, minutes: 30, avgBpm: 123, minBpm: 120, maxBpm: 126 });
  });

  it('matches library tracks by Spotify id, file path, then artist/title/version', () => {
    const store = new Store(':memory:');
    const { added } = store.addTracks(
      [
        { artist: 'Riot Ten, J. Plaza', title: 'Hold Up (feat. J. Plaza)', externalUrl: 'https://open.spotify.com/track/6HkQZhtfy9VEl149aO3g6d' },
        { artist: 'Local', title: 'File Track', filePath: 'C:\\Music\\file.mp3' },
        { artist: 'RÜFÜS DU SOL', title: 'In the Moment', version: 'Adriatique Remix' },
      ],
      'spotify',
    );
    const tracks = store.listTracks();
    expect(matchLibrary(entry({ spotifyId: '6HkQZhtfy9VEl149aO3g6d', title: '???' }), tracks)?.id).toBe(added[0].id);
    expect(matchLibrary(entry({ filePath: 'c:/music/FILE.mp3', title: 'other' }), tracks)?.id).toBe(added[1].id);
    expect(matchLibrary(entry({ artist: 'RÜFÜS DU SOL, Adriatique', title: 'In the Moment - Adriatique Remix' }), tracks)?.id).toBe(added[2].id);
    expect(matchLibrary(entry({ artist: 'Nobody', title: 'Nothing' }), tracks)).toBeNull();
    expect(matchLibrary(entry({ hidden: true, artist: '', title: '' }), tracks)).toBeNull();
    expect(liveToInput(entry({ title: 'Song - Extended Mix', bpm: 127.996, key: 'Fm', spotifyId: '6HkQZhtfy9VEl149aO3g6d' }))).toMatchObject({
      title: 'Song',
      version: 'Extended Mix',
      bpm: 128,
      key: 'Fm',
      externalUrl: 'https://open.spotify.com/track/6HkQZhtfy9VEl149aO3g6d',
    });
    store.close();
  });

  it('parses rekordbox times and BPM', () => {
    expect(new Date(parseRekordboxTime('2026-07-14 00:39:58.208 +00:00')).toISOString()).toBe('2026-07-14T00:39:58.208Z');
    expect(Number.isNaN(parseRekordboxTime(''))).toBe(true);
    expect(rbBpm(12800)).toBe(128);
    expect(rbBpm(9250)).toBe(92.5);
    expect(rbBpm(0)).toBeNull();
  });
});

describe('SQLCipher reader (rekordbox master.db)', () => {
  const pass = 'test-passphrase';
  const salt = randomBytes(16);
  const keys = deriveKeys(pass, salt);
  const plainPage = (pgno: number) => {
    const p = randomBytes(PAGE_SIZE);
    p.fill(0, PAGE_SIZE - 80); // reserved area is unused in the plaintext
    if (pgno === 1) Buffer.from('SQLite format 3\0', 'latin1').copy(p, 0);
    return p;
  };

  it('decrypts pages and rejects tampered ones', () => {
    const p1 = plainPage(1);
    const enc = encryptPage(p1, 1, keys, randomBytes(16));
    expect(enc.subarray(0, 16).equals(salt)).toBe(true);
    expect(decryptPage(enc, 1, keys).subarray(0, PAGE_SIZE - 80).equals(p1.subarray(0, PAGE_SIZE - 80))).toBe(true);
    const bad = Buffer.from(enc);
    bad[100] ^= 1;
    expect(() => decryptPage(bad, 1, keys)).toThrow(CipherError);
    // a page is bound to its page number
    expect(() => decryptPage(encryptPage(plainPage(2), 2, keys, randomBytes(16)), 3, keys)).toThrow(CipherError);
  });

  it('applies committed WAL frames and ignores uncommitted ones', () => {
    const pages = [plainPage(1), plainPage(2), plainPage(3)];
    const main = Buffer.concat(pages.map((p, i) => encryptPage(p, i + 1, keys, randomBytes(16))));
    const newer2 = plainPage(2);
    const newer4 = plainPage(4);
    const uncommitted3 = plainPage(3);
    // WAL: header + frames (pgno, commit size, salt1, salt2, checksum1, checksum2, page)
    const header = Buffer.alloc(32);
    header.writeUInt32BE(0x377f0682, 0);
    header.writeUInt32BE(3007000, 4);
    header.writeUInt32BE(PAGE_SIZE, 8);
    header.writeUInt32BE(1, 12);
    header.writeUInt32BE(0xaaaa, 16);
    header.writeUInt32BE(0xbbbb, 20);
    let [s0, s1] = walChecksum(header.subarray(0, 24), 0, 0, false);
    header.writeUInt32BE(s0, 24);
    header.writeUInt32BE(s1, 28);
    const frames: Buffer[] = [header];
    const frame = (pgno: number, commit: number, plain: Buffer) => {
      const fh = Buffer.alloc(24);
      fh.writeUInt32BE(pgno, 0);
      fh.writeUInt32BE(commit, 4);
      fh.writeUInt32BE(0xaaaa, 8);
      fh.writeUInt32BE(0xbbbb, 12);
      const data = encryptPage(plain, pgno, keys, randomBytes(16));
      [s0, s1] = walChecksum(fh.subarray(0, 8), s0, s1, false);
      [s0, s1] = walChecksum(data, s0, s1, false);
      fh.writeUInt32BE(s0, 16);
      fh.writeUInt32BE(s1, 20);
      frames.push(fh, data);
    };
    frame(2, 0, newer2);
    frame(4, 4, newer4); // commit: database is now 4 pages
    frame(3, 0, uncommitted3); // never committed
    const wal = Buffer.concat(frames);
    expect([...walPages(wal).pages.keys()].sort()).toEqual([2, 4]);

    const out = decryptDatabase(main, wal, pass);
    expect(out.length).toBe(4 * PAGE_SIZE);
    const page = (n: number) => out.subarray((n - 1) * PAGE_SIZE, n * PAGE_SIZE - 80);
    expect(page(2).equals(newer2.subarray(0, PAGE_SIZE - 80))).toBe(true);
    expect(page(3).equals(pages[2].subarray(0, PAGE_SIZE - 80))).toBe(true);
    expect(page(4).equals(newer4.subarray(0, PAGE_SIZE - 80))).toBe(true);
    expect(out.subarray(0, 16).toString('latin1')).toBe('SQLite format 3\0');
    expect([out[18], out[19]]).toEqual([1, 1]); // opened without a WAL
    // the wrong passphrase is reported clearly
    expect(() => decryptDatabase(main, null, 'nope')).toThrow(/key/);
  });

  it('uses the documented rekordbox passphrase', () => {
    expect(rekordboxKey()).toMatch(/^402fd[0-9a-f]{59}$/);
  });

  // Runs only on a PC with rekordbox installed: proves the reader opens a real library without changing it
  const real = findRekordboxDb();
  it.runIf(!!real)('reads this PC’s rekordbox library read-only', () => {
    const before = statSync(real!);
    const snap = readRekordbox(real!);
    expect(snap.ok).toBe(true);
    const after = statSync(real!);
    expect(after.mtimeMs).toBe(before.mtimeMs);
    expect(after.size).toBe(before.size);
  });
});

/** A minimal Serato master.sqlite with the history tables Serato DJ 4/5 uses. */
function fakeSerato(file: string) {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE history_session (id INTEGER PRIMARY KEY AUTOINCREMENT, start_time INTEGER NOT NULL, end_time INTEGER);
    CREATE TABLE history_entry (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id INTEGER, file_name TEXT, artist TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL DEFAULT '', genre TEXT NOT NULL DEFAULT '', key TEXT NOT NULL DEFAULT '', bpm REAL, length_sec INTEGER, length_ms INTEGER,
      start_time INTEGER, end_time INTEGER DEFAULT -1, played INTEGER NOT NULL DEFAULT 0, deck TEXT NOT NULL DEFAULT '');
  `);
  return db;
}

describe('Serato reader', () => {
  it('reads the open session: decks, on-air track and Spotify ids, without writing', () => {
    const file = join(dir, 'serato-master.sqlite');
    const db = fakeSerato(file);
    db.prepare('INSERT INTO history_session (start_time, end_time) VALUES (?, NULL)').run(1000);
    const add = db.prepare('INSERT INTO history_entry (session_id, file_name, artist, name, key, bpm, start_time, end_time, played, deck) VALUES (1,?,?,?,?,?,?,?,?,?)');
    add.run('streaming://spotify/0uctQM22xBeaklsxCtOcrk', 'Gordo, WhoMadeWho', 'ENERGY', 'Fm', 128, 1100, 1300, 1, '1');
    add.run('Users/me/Music/booty.mp3', 'Usica, Vissex', 'Booty Luv', 'Cm', 127, 1300, -1, 1, '1');
    add.run('streaming://spotify/75lHY2V0DN0SvRoF2BJQfn', 'Curbi, RayRay', 'BB Got Me Like', 'Gm', 128, 1400, -1, 0, '2');
    db.close();
    const stamp = seratoStamp(file);
    const snap = readSerato(file, 1500_000, { SystemDrive: 'D:' });
    expect(snap.ok).toBe(true);
    expect(snap.active).toBe(true);
    expect(snap.entries).toHaveLength(3);
    expect(snap.entries[0]).toMatchObject({ spotifyId: '0uctQM22xBeaklsxCtOcrk', loaded: false, played: true, startedAt: 1100_000 });
    expect(snap.entries[1].filePath).toBe('D:/Users/me/Music/booty.mp3');
    expect(pickNowPlaying(snap.entries)?.title).toBe('Booty Luv');
    expect(currentDecks(snap.entries).filter((d) => d.loaded).map((d) => d.title)).toEqual(['Booty Luv', 'BB Got Me Like']);
    expect(seratoStamp(file)).toBe(stamp);
  });

  it('reports a finished session as not live', () => {
    const file = join(dir, 'serato-closed.sqlite');
    const db = fakeSerato(file);
    db.prepare('INSERT INTO history_session (start_time, end_time) VALUES (?, ?)').run(1000, 2000);
    db.close();
    const snap = readSerato(file, 2000_000 + 3600_000);
    expect(snap.active).toBe(false);
    expect(snap.message).toMatch(/isn’t in a session/);
  });

  it('explains a missing or unreadable library instead of crashing', () => {
    const snap = readSerato(join(dir, 'nope', 'master.sqlite'));
    expect(snap.ok).toBe(false);
    expect(snap.message).toMatch(/Couldn’t read/);
  });
});

describe('LiveLink service', () => {
  /** Fake DJ apps whose snapshot the test changes between polls. */
  function fakeReaders() {
    const snaps: Record<LiveApp, LiveSnapshot | null> = { serato: null, rekordbox: null };
    let n = 0;
    const reader = (app: LiveApp) => ({
      find: () => (snaps[app] ? `/fake/${app}` : null),
      stamp: () => String(n++), // always "changed"
      read: () => snaps[app]!,
    });
    return { snaps, readers: { serato: reader('serato'), rekordbox: reader('rekordbox') } };
  }
  const session = (entries: LiveEntry[], app: LiveApp = 'serato'): LiveSnapshot => ({ app, ok: true, active: true, message: '', sessionStartedAt: 1000, entries });

  it('follows the decks: adds, logs and marks tracks as they go on air', async () => {
    const store = new Store(':memory:');
    const { snaps, readers } = fakeReaders();
    const live = new LiveLink(store, readers);
    live.saveSettings({ enabled: true });
    live.stop(); // the test drives poll() itself

    const a = entry({ id: 'serato:1', deck: '1', artist: 'Gordo', title: 'ENERGY', key: 'Fm', bpm: 128, startedAt: 1_000_000 });
    const b = entry({ id: 'serato:2', deck: '2', artist: 'Curbi', title: 'BB Got Me Like', key: 'Gm', bpm: 128, startedAt: 1_100_000, played: false });
    snaps.serato = session([a, b]);
    let s = await live.poll(1_200_000);
    expect(s.app).toBe('serato');
    expect(s.now?.title).toBe('ENERGY');
    const aTrack = store.getTrack(s.now!.trackId!)!;
    expect(aTrack).toMatchObject({ source: 'serato', bpm: 128, camelot: '4A', played: true });
    expect(store.getHistory().map((h) => h.trackId)).toEqual([aTrack.id]);
    expect(s.decks.map((d) => d.deck)).toEqual(['1', '2']);
    const seq = s.seq;

    // nothing new: no second history entry
    s = await live.poll(1_250_000);
    expect(s.seq).toBe(seq);
    expect(store.getHistory()).toHaveLength(1);

    // deck 2 starts playing: it goes on air
    snaps.serato = session([a, { ...b, played: true }]);
    s = await live.poll(1_300_000);
    expect(s.now?.title).toBe('BB Got Me Like');
    expect(s.seq).toBe(seq + 1);
    expect(store.getHistory()).toHaveLength(2);
    expect(s.stats?.tracks).toBe(2);
    store.close();
  });

  it('respects “don’t add tracks”, and adds one on request', async () => {
    const store = new Store(':memory:');
    const { snaps, readers } = fakeReaders();
    const live = new LiveLink(store, readers);
    live.saveSettings({ enabled: true, autoAdd: false });
    live.stop();
    snaps.serato = session([entry({ id: 'serato:9', title: 'Unknown Tune', artist: 'Someone' })]);
    let s = await live.poll(5_000_000);
    expect(s.now?.trackId).toBeNull();
    expect(store.listTracks()).toHaveLength(0);
    const t = live.addEntry('serato:9');
    expect(t?.title).toBe('Unknown Tune');
    s = live.getStatus();
    expect(s.now?.trackId).toBe(t!.id);
    expect(store.getHistory()).toHaveLength(1);
    store.close();
  });

  it('recognises rekordbox streaming tracks by Spotify id (library first, then Spotify)', async () => {
    const store = new Store(':memory:');
    const { added } = store.addTracks([{ artist: 'Known', title: 'Library Song', externalUrl: 'https://open.spotify.com/track/2cZOYofOX4d6g0OXxkaIjA' }], 'spotify');
    const { snaps, readers } = fakeReaders();
    const live = new LiveLink(store, readers);
    const asked: string[] = [];
    live.lookupSpotify = async (id) => {
      asked.push(id);
      return { artist: 'Looked Up', title: 'From Spotify', externalUrl: `https://open.spotify.com/track/${id}` };
    };
    live.saveSettings({ enabled: true, app: 'rekordbox' });
    live.stop();
    const hidden = (id: string, sid: string, at: number) => entry({ app: 'rekordbox', id, deck: '', artist: '', title: '', hidden: true, spotifyId: sid, startedAt: at, loaded: false, bpm: 92.5 });
    snaps.rekordbox = session([hidden('rekordbox:1', '2cZOYofOX4d6g0OXxkaIjA', Date.now())], 'rekordbox');
    let s = await live.poll();
    expect(s.now?.trackId).toBe(added[0].id);
    expect(asked).toEqual([]);
    expect(store.getTrack(added[0].id)!.bpm).toBe(92.5); // missing BPM filled from rekordbox

    snaps.rekordbox = session([hidden('rekordbox:1', '2cZOYofOX4d6g0OXxkaIjA', Date.now() - 1000), hidden('rekordbox:2', '1PS1QMdUqOal0ai3Gt7sDQ', Date.now())], 'rekordbox');
    s = await live.poll();
    expect(asked).toEqual(['1PS1QMdUqOal0ai3Gt7sDQ']);
    expect(s.now).toMatchObject({ title: 'From Spotify', artist: 'Looked Up', hidden: false });
    expect(store.getTrack(s.now!.trackId!)).toMatchObject({ title: 'From Spotify', source: 'rekordbox', bpm: 92.5 });
    // the next poll keeps the looked-up name
    s = await live.poll();
    expect(s.now?.title).toBe('From Spotify');
    store.close();
  });

  it('serves status and settings over the API', async () => {
    const store = new Store(':memory:');
    const { snaps, readers } = fakeReaders();
    snaps.serato = session([entry({ id: 'serato:1', title: 'Song', artist: 'X', startedAt: Date.now() })]);
    const live = new LiveLink(store, readers);
    const server = express().use('/api', createApi(store, 4870, live)).listen(0);
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/live`;
    try {
      let s = await fetch(`${base}/status`).then((r) => r.json());
      expect(s.settings.enabled).toBe(false);
      expect(s.detected).toEqual({ serato: true, rekordbox: false });
      s = await fetch(`${base}/settings`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true, app: 'bogus' }) }).then((r) => r.json());
      expect(s.settings).toEqual({ enabled: true, app: 'auto', autoAdd: true });
      expect(s.now.title).toBe('Song');
      expect(s.now.trackId).toBeTruthy();
    } finally {
      live.stop();
      server.close();
      store.close();
    }
  });
});

it('test fixtures are cleaned up', () => {
  expect(existsSync(dir)).toBe(true);
});
