/** Regressions for the round-1 review findings (QA-n and V-n in the review loop). */
import express from 'express';
import { request as httpRequest } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, describe, expect, it } from 'vitest';
import { createApi } from '../server/app';
import { LiveLink } from '../server/live';
import { readSerato } from '../server/live/serato';
import { Store } from '../server/store';
import { gigDate, historyCsv, localDateTime } from '../shared/exporters';
import { csvToTracks, energyFromComment } from '../shared/importers';
import type { LiveApp, LiveEntry, LiveSnapshot } from '../shared/live';
import { reasonTone } from '../shared/recommend';
import { LIKED_SONGS_ID, playlistSummaries } from '../shared/spotify';
import type { TransitionResult } from '../shared/transition';
import type { Track } from '../shared/types';

const dir = mkdtempSync(join(tmpdir(), 'aero-round1-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Start the API on a random port; `send` makes raw HTTP requests (any Host header). */
async function serve(store: Store) {
  const server = express().use('/api', createApi(store, 4870)).listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const port = (server.address() as AddressInfo).port;
  const send = (method: string, path: string, headers: Record<string, string> = {}, body?: string) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = httpRequest({ host: '127.0.0.1', port, method, path: `/api${path}`, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: data }));
      });
      req.on('error', reject);
      req.end(body);
    });
  const json = { 'content-type': 'application/json' };
  const close = async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  return { port, send, json, close };
}

describe('QA-1: the local API only accepts its own window', () => {
  it('rejects foreign hosts (DNS rebinding) and cross-site or non-JSON changes', async () => {
    const store = new Store(':memory:');
    store.addTracks([{ artist: 'A', title: 'Keep me' }], 'manual');
    const { port, send, json, close } = await serve(store);
    try {
      // DNS rebinding: a foreign Host is refused, even for reads
      expect((await send('GET', '/tracks', { host: `attacker.example:${port}` })).status).toBe(403);
      expect((await send('GET', '/tracks', { host: `localhost:${port}@evil.example` })).status).toBe(403);
      expect((await send('GET', '/tracks', { host: `127.0.0.1:${port + 1}` })).status).toBe(403);
      // CSRF: form-style posts and cross-site origins can't change anything
      expect((await send('POST', '/library/clear', { 'content-type': 'text/plain', origin: 'https://evil.example' }, 'x')).status).toBe(403);
      expect((await send('POST', '/library/clear', { 'content-type': 'application/x-www-form-urlencoded' }, 'x')).status).toBe(403);
      expect((await send('POST', '/library/clear')).status).toBe(403);
      expect((await send('POST', '/library/clear', { ...json, origin: 'https://evil.example' }, '{}')).status).toBe(403);
      expect((await send('POST', '/library/clear', { ...json, origin: `http://localhost:${port + 1}` }, '{}')).status).toBe(403);
      expect((await send('POST', '/library/clear', { ...json, 'sec-fetch-site': 'cross-site' }, '{}')).status).toBe(403);
      expect((await send('POST', '/library/clear', { ...json, 'sec-fetch-site': 'same-site' }, '{}')).status).toBe(403);
      expect(store.listTracks()).toHaveLength(1);
      // The app itself (localhost or 127.0.0.1, same origin, JSON) still works
      expect((await send('GET', '/tracks', { host: `localhost:${port}` })).status).toBe(200);
      expect((await send('PUT', '/settings', { ...json, host: `localhost:${port}`, origin: `http://localhost:${port}`, 'sec-fetch-site': 'same-origin' }, '{}')).status).toBe(200);
      expect((await send('POST', '/tracks/reset-played', { ...json, origin: `http://127.0.0.1:${port}` })).status).toBe(200);
      // Spotify's login redirects back with a top-level cross-site GET: still allowed
      const cb = await send('GET', '/spotify/callback?state=nope&code=x', { 'sec-fetch-site': 'cross-site' });
      expect(cb.status).toBe(302);
    } finally {
      await close();
      store.close();
    }
  });

  it('never lets an edit set a file path, and only streams audio files', async () => {
    const store = new Store(':memory:');
    const audio = join(dir, 'tone.mp3');
    const secret = join(dir, 'secret.ini');
    writeFileSync(audio, Buffer.from('ID3 fake mp3 data'));
    writeFileSync(secret, '[secret]\npassword=1\n');
    const { added } = store.addTracks([{ artist: 'A', title: 'Song', filePath: audio }, { artist: 'B', title: 'Other', filePath: secret }], 'file');
    const { send, json, close } = await serve(store);
    try {
      const patched = await send('PATCH', `/tracks/${added[0].id}`, json, JSON.stringify({ filePath: secret, energy: 6 }));
      expect(patched.status).toBe(200);
      expect(JSON.parse(patched.body)).toMatchObject({ filePath: audio, energy: 6 });
      expect((await send('GET', `/audio/${added[0].id}`)).status).toBe(200);
      const leak = await send('GET', `/audio/${added[1].id}`);
      expect(leak.status).toBe(404);
      expect(leak.body).not.toContain('password');
    } finally {
      await close();
      store.close();
    }
  });
});

describe('QA-2: Serato 4 local file paths', () => {
  it('uses portable_id (drive-relative path) when file_name holds only the base name', () => {
    const file = join(dir, 'serato4.sqlite');
    const db = new DatabaseSync(file);
    db.exec(`
      CREATE TABLE history_session (id INTEGER PRIMARY KEY AUTOINCREMENT, start_time INTEGER NOT NULL, end_time INTEGER);
      CREATE TABLE history_entry (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id INTEGER, portable_id TEXT, file_name TEXT, artist TEXT NOT NULL DEFAULT '',
        name TEXT NOT NULL DEFAULT '', genre TEXT NOT NULL DEFAULT '', key TEXT NOT NULL DEFAULT '', bpm REAL, length_sec INTEGER, length_ms INTEGER,
        start_time INTEGER, end_time INTEGER DEFAULT -1, played INTEGER NOT NULL DEFAULT 0, deck TEXT NOT NULL DEFAULT '');
    `);
    db.prepare('INSERT INTO history_session (start_time, end_time) VALUES (?, NULL)').run(1000);
    const add = db.prepare('INSERT INTO history_entry (session_id, portable_id, file_name, artist, name, start_time, played, deck) VALUES (1,?,?,?,?,?,1,?)');
    add.run('Users/me/Downloads/Torino.mp3', 'Torino.mp3', 'X', 'Torino', 1100, '1');
    add.run('streaming://spotify/3i9QKRl5Ql3pgUfNdYBVTc', 'streaming://spotify/3i9QKRl5Ql3pgUfNdYBVTc', 'Y', 'Stream', 1200, '2');
    db.close();
    const snap = readSerato(file, 1500_000, { SystemDrive: 'C:' });
    expect(snap.entries[0].filePath).toBe('C:/Users/me/Downloads/Torino.mp3');
    expect(snap.entries[1]).toMatchObject({ filePath: '', spotifyId: '3i9QKRl5Ql3pgUfNdYBVTc' });
  });
});

describe('QA-3: CSV quotes inside a field', () => {
  it('keeps 12" in an unquoted title and every following row', () => {
    const { rows } = csvToTracks('artist,title,bpm\nNew Order,Blue Monday (12" Version),130\nDaft Punk,One More Time,123\nJustice,D.A.N.C.E.,120\n');
    expect(rows.map((r) => r.title)).toEqual(['Blue Monday (12" Version)', 'One More Time', 'D.A.N.C.E.']);
    expect(Number(rows[0].bpm)).toBe(130);
    // quoted fields with escaped quotes still work
    expect(csvToTracks('artist,title\n"A, B","Say ""Hi"""\n').rows[0]).toMatchObject({ artist: 'A, B', title: 'Say "Hi"' });
  });
});

describe('QA-4: Energy from rekordbox comments', () => {
  it('reads Mixed In Key energy written in several styles', () => {
    expect(energyFromComment('8A - Energy 6')).toBe('6');
    expect(energyFromComment('Energy: 7')).toBe('7');
    expect(energyFromComment('energy-9')).toBe('9');
    expect(energyFromComment('great tune')).toBeUndefined();
  });
});

describe('QA-5 and QA-6: history index and big rekordbox imports', () => {
  it('rejects a history index that is not a valid position', async () => {
    const store = new Store(':memory:');
    const { added } = store.addTracks([{ artist: 'A', title: 'One' }, { artist: 'B', title: 'Two' }], 'manual');
    store.appendHistory(added[0].id);
    store.appendHistory(added[1].id);
    const { send, json, close } = await serve(store);
    try {
      for (const bad of ['abc', '-1', '2', '1.5']) expect((await send('DELETE', `/history/${bad}`, json)).status).toBe(400);
      expect(store.getHistory()).toHaveLength(2);
      const ok = await send('DELETE', '/history/1', json);
      expect(ok.status).toBe(200);
      expect(store.getHistory().map((h) => h.trackId)).toEqual([added[0].id]);
    } finally {
      await close();
      store.close();
    }
  });

  it('accepts a rekordbox XML export over 25 MB', async () => {
    const store = new Store(':memory:');
    const { send, json, close } = await serve(store);
    try {
      const filler = `<!-- ${'x'.repeat(27 * 1024 * 1024)} -->`;
      const xml = `<DJ_PLAYLISTS><COLLECTION><TRACK Name="Big" Artist="Crate" AverageBpm="124"/></COLLECTION>${filler}</DJ_PLAYLISTS>`;
      const res = await send('POST', '/import/rekordbox', json, JSON.stringify({ text: xml }));
      expect(res.status).toBe(200);
      expect(JSON.parse(res.body).added).toBe(1);
      // other routes keep the normal limit
      expect((await send('POST', '/import/csv', json, JSON.stringify({ text: filler }))).status).toBe(413);
    } finally {
      await close();
      store.close();
    }
  });
});

describe('V-6: Tonight exports use local time', () => {
  it('writes local times in the CSV and names the gig by its local start date', () => {
    const at = new Date(2026, 10, 10, 22, 10, 1); // 10 Nov 2026, 22:10:01 local
    const t = { id: 't1', artist: 'A', title: 'T', version: '', bpm: 120, camelot: '8A', keyRaw: '', energy: 5, durationSec: 200 } as Track;
    const entries = [{ trackId: 't1', at: at.toISOString() }];
    expect(localDateTime(at.toISOString())).toBe('2026-11-10 22:10:01');
    expect(historyCsv(entries, new Map([[t.id, t]])).split('\r\n')[1]).toContain(',2026-11-10 22:10:01,');
    expect(gigDate(entries)).toBe('2026-11-10');
    expect(gigDate([], new Date(2026, 0, 2, 23, 30))).toBe('2026-01-02');
  });
});

describe('V-7: why-list marks', () => {
  const tr = (p: Partial<TransitionResult>): TransitionResult =>
    ({ key: { relation: 'adjacent', label: 'Adjacent key', icon: '↔', tone: 'good' }, flags: [], ...p }) as unknown as TransitionResult;
  it('does not put a check next to clashes, unknowns or over-tolerance tempo', () => {
    const clash = tr({ key: { relation: 'clash', label: 'Key clash', icon: '⚠', tone: 'bad' } as TransitionResult['key'] });
    expect(reasonTone('7B → 1A: key clash', clash)).toBe('bad');
    expect(reasonTone('Key unknown', tr({ key: { relation: 'unknown', label: 'Key missing', icon: '?', tone: 'unknown' } as TransitionResult['key'] }))).toBe('warn');
    expect(reasonTone('BPM unknown', tr({}))).toBe('warn');
    expect(reasonTone('8A → 9A: adjacent key', tr({}))).toBe('good');
    expect(reasonTone('140 BPM, +9.4% pitch to match', tr({ flags: [{ kind: 'tempo', text: 'Large tempo change +9.4%' }] }))).toBe('warn');
    expect(reasonTone('128 BPM, +0.8% pitch to match', tr({}))).toBe('good');
    expect(reasonTone('Energy 4 → 8', tr({ flags: [{ kind: 'energy', text: 'Energy jump 4 → 8' }] }))).toBe('warn');
    expect(reasonTone('You disliked this transition before', tr({}))).toBe('bad');
    expect(reasonTone('Last.fm: Drake is similar to 21 Savage (38%)', tr({}))).toBe('crowd');
  });
});

describe('V-8: Spotify playlists', () => {
  it('lists each playlist once', () => {
    const p = { id: '0O5QYEblhIFBi3z2d5x8BY', name: 'DistroKid Electronic', owner: { id: 'me' } };
    const out = playlistSummaries([p, null, { id: 'x', name: 'Other', owner: { id: 'me' } }, p], 12, 'me');
    expect(out.map((l) => l.id)).toEqual([LIKED_SONGS_ID, '0O5QYEblhIFBi3z2d5x8BY', 'x']);
  });
});

describe('V-9: Live link and deleted tracks', () => {
  it('drops the on-air track id once that track is deleted from the library', async () => {
    const store = new Store(':memory:');
    const snaps: Record<LiveApp, LiveSnapshot | null> = { serato: null, rekordbox: null };
    let n = 0;
    const reader = (app: LiveApp) => ({ find: () => (snaps[app] ? `/fake/${app}` : null), stamp: () => String(n++), read: () => snaps[app]! });
    const live = new LiveLink(store, { serato: reader('serato'), rekordbox: reader('rekordbox') });
    live.saveSettings({ enabled: true, autoAdd: false });
    live.stop();
    const e: LiveEntry = {
      app: 'serato', id: 'serato:9', deck: '1', artist: 'Someone', title: 'Unknown Tune', bpm: 124, key: 'Am', genre: '', durationSec: null,
      filePath: '', spotifyId: '', startedAt: 0, played: true, loaded: true, hidden: false,
    };
    snaps.serato = { app: 'serato', ok: true, active: true, message: '', sessionStartedAt: 1000, entries: [e] };
    await live.poll(5_000_000);
    const t = live.addEntry('serato:9')!;
    expect((await live.poll(5_001_000)).now?.trackId).toBe(t.id);
    store.deleteTrack(t.id);
    const s = await live.poll(5_002_000);
    expect(s.now?.trackId).toBeNull();
    live.stop();
    store.close();
  });
});
