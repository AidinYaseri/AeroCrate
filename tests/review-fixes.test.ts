import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { afterAll, describe, expect, it } from 'vitest';
import { createApi } from '../server/app';
import { mapCrowdTags, parseTopTags } from '../server/lastfm';
import { Store } from '../server/store';
import { formatKey, formatKeysInText, normalizeKey } from '../shared/camelot';
import { historyCsv, historyText, toM3U } from '../shared/exporters';
import { buildTrack } from '../shared/normalize';
import { DEFAULT_SET_CONFIG, evaluateSet } from '../shared/setbuilder';
import { bpmFromTaps } from '../src/components/BpmTools';
import { isStoredArtworkPath } from '../src/components/TrackEditor';

const dir = mkdtempSync(join(tmpdir(), 'aero-review-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('Review loop regressions', () => {
  it('keeps original slot positions when tracks have been removed from the library', () => {
    const a = buildTrack({ artist: 'QA', title: 'Remaining opener', duration: 240 }, 'manual');
    const b = buildTrack({ artist: 'QA', title: 'Remaining closer', duration: 300 }, 'manual');
    const slots = [
      { trackId: 'deleted-first', locked: false },
      { trackId: a.id, locked: false },
      { trackId: 'deleted-middle', locked: false },
      { trackId: b.id, locked: false },
    ];
    const ev = evaluateSet(slots, new Map([a, b].map((track) => [track.id, track])), DEFAULT_SET_CONFIG);
    expect(ev.rows.map((row) => [row.index, row.slotIndex, row.track.title])).toEqual([
      [0, 1, 'Remaining opener'], [1, 3, 'Remaining closer'],
    ]);
    for (const row of ev.rows) expect(slots[row.slotIndex]).toBe(row.slot);
    expect(ev.rows[1].startSec).toBe(195);
    expect(ev.totalSec).toBe(495);
  });

  it('responds with the existing track when a manual duplicate fills missing metadata', async () => {
    const store = new Store(':memory:');
    const original = store.addTracks([{ artist: 'QA', title: 'Duplicate', genre: 'House' }], 'manual').added[0];
    const server = express().use('/api', createApi(store)).listen(0, '127.0.0.1');
    await new Promise<void>((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/tracks`;
    const post = () => fetch(base, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ artist: 'QA', title: 'Duplicate', bpm: 124, genre: 'Techno' }),
      signal: AbortSignal.timeout(2000),
    });
    try {
      const response = await post();
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ id: original.id, bpm: 124, genre: 'House' });
      expect(store.listTracks()).toHaveLength(1);
      expect((await post()).status).toBe(409);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
    }
  });
});

describe('Embedded artwork editing', () => {
  it('accepts the real stored artwork path including its cache version without accepting new relative URLs', () => {
    const store = new Store(join(dir, 'editor-art.db'));
    try {
      const artworkUrl = 'data:image/png;base64,' + Buffer.from([137, 80, 78, 71, 1, 2, 3]).toString('base64');
      const { added } = store.addTracks([{ artist: 'A', title: 'Embedded cover', artworkUrl }], 'file');
      const stored = store.getTrack(added[0].id)!.artworkUrl;
      expect(stored).toContain('?v=');
      expect(isStoredArtworkPath(stored, stored, 'http://127.0.0.1:4981')).toBe(true);
      expect(isStoredArtworkPath('/api/artwork/different', stored, 'http://127.0.0.1:4981')).toBe(false);
      expect(isStoredArtworkPath('/api/artwork/../tracks', '/api/artwork/../tracks', 'http://127.0.0.1:4981')).toBe(false);
    } finally {
      store.close();
    }
  });
});

describe('Tap tempo', () => {
  it('turns steady taps into a BPM and ignores one stray tap', () => {
    const at128 = Array.from({ length: 9 }, (_, i) => i * (60000 / 128));
    expect(bpmFromTaps(at128)).toBeCloseTo(128, 0);
    const withStray = [...at128.slice(0, 5), at128[5] + 180, ...at128.slice(6)];
    expect(Math.abs(bpmFromTaps(withStray)! - 128)).toBeLessThan(2);
    expect(bpmFromTaps([0, 400, 800])).toBeNull();
  });
});

describe('Key notation', () => {
  it('shows Camelot, Open Key or musical, and round-trips', () => {
    expect(formatKey('8A', 'openkey')).toBe('1m');
    expect(formatKey('1B', 'openkey')).toBe('6d');
    expect(formatKey('12A', 'openkey')).toBe('5m');
    expect(formatKey('8A', 'musical')).toBe('Am');
    expect(formatKey('8B', 'camelot')).toBe('8B');
    for (let n = 1; n <= 12; n++) for (const l of ['A', 'B']) expect(normalizeKey(formatKey(`${n}${l}`, 'openkey'))).toBe(`${n}${l}`);
    expect(formatKeysInText('8A → 9A, +1 BPM, energy 6 → 7', 'openkey')).toBe('1m → 2m, +1 BPM, energy 6 → 7');
  });
});

describe('Exports', () => {
  const a = buildTrack({ artist: 'Kerbside', title: 'Late Bus Home', version: 'Extended Mix', bpm: 126, key: '8A', energy: 5, duration: 396, filePath: 'C:\\Music\\Kerbside - Late Bus Home.mp3' }, 'file');
  const b = buildTrack({ artist: 'Sheck Wes', title: 'Mo Bamba', duration: 183 }, 'spotify');
  const b2 = { ...b, externalUrl: 'https://open.spotify.com/track/x' };
  const byId = new Map([a, b2].map((t) => [t.id, t] as const));
  const entries = [
    { trackId: a.id, at: '2026-11-10T22:04:00.000Z' },
    { trackId: b2.id, at: '2026-11-10T22:09:00.000Z' },
  ];
  it('writes an M3U8 playlist DJ software can open', () => {
    const m = toM3U([a, b2], 'Friday');
    expect(m.startsWith('#EXTM3U\r\n#PLAYLIST:Friday\r\n')).toBe(true);
    expect(m).toContain('#EXTINF:396,Kerbside - Late Bus Home (Extended Mix)\r\nC:\\Music\\Kerbside - Late Bus Home.mp3');
    expect(m).toContain('#EXTINF:183,Sheck Wes - Mo Bamba\r\nhttps://open.spotify.com/track/x');
  });
  it('writes a numbered tracklist and CSV', () => {
    const txt = historyText(entries, byId, 'Tonight');
    expect(txt.split('\n')[0]).toBe('Tonight (2 tracks)');
    expect(txt).toMatch(/01\. \S+ ?\S*  Kerbside - Late Bus Home \(Extended Mix\)/);
    const csv = historyCsv(entries, byId).split('\r\n');
    expect(csv[0]).toBe('#,Played at,Artist,Title,Version,BPM,Key,Energy,Length');
    expect(csv[1]).toContain('Kerbside,Late Bus Home,Extended Mix,126,8A,5,6:36');
  });
});

describe('Crowd tags', () => {
  it('maps Last.fm tags to a genre and moods', () => {
    const tags = parseTopTags({ toptags: { tag: [{ name: 'seen live', count: 100 }, { name: 'Hip-Hop', count: 90 }, { name: 'rap', count: 80 }, { name: 'party', count: 50 }, { name: 'dark', count: 30 }] } });
    expect(mapCrowdTags(tags)).toEqual({ genre: 'Hip-Hop', moods: ['peak-time', 'dark'] });
    expect(mapCrowdTags([{ name: 'tech house' }, { name: 'house' }]).genre).toBe('Tech House');
    expect(mapCrowdTags([{ name: 'female vocalists' }])).toEqual({ genre: '', moods: [] });
  });
  it('only fills empty genre and mood', () => {
    const store = new Store(join(dir, 'tags.db'));
    const { added } = store.addTracks([{ artist: 'A', title: 'Blank' }, { artist: 'B', title: 'Has genre', genre: 'Tech House' }], 'spotify');
    expect(store.applyCrowdTags(added[0].id, 'Hip-Hop', ['dark'])).toMatchObject({ genre: 'Hip-Hop', tags: { mood: ['dark'] } });
    expect(store.applyCrowdTags(added[1].id, 'Hip-Hop', [])).toBeNull();
    expect(store.getTrack(added[1].id)!.genre).toBe('Tech House');
    store.close();
  });
});

describe('History and audio routes', () => {
  it('logs tonight, skips repeats, starts a new gig, and streams a track’s own file', async () => {
    const store = new Store(join(dir, 'hist.db'));
    const audioPath = join(dir, 'tone.wav');
    writeFileSync(audioPath, Buffer.from('RIFF0000WAVEfmt fake'));
    const { added } = store.addTracks([{ artist: 'A', title: 'One', filePath: audioPath }, { artist: 'B', title: 'Two' }], 'file');
    store.setPlayed([added[0].id], true);
    const server = express().use('/api', createApi(store, 4870)).listen(0);
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
    const post = (p: string, body?: unknown) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) }).then((r) => r.json());
    try {
      await post('/history', { trackId: added[0].id });
      await post('/history', { trackId: added[0].id }); // repeat ignored
      const h = await post('/history', { trackId: added[1].id });
      expect(h.map((e: { trackId: string }) => e.trackId)).toEqual([added[0].id, added[1].id]);
      expect(await post('/history/new-gig')).toEqual([]);
      expect(store.getTrack(added[0].id)!.played).toBe(false);
      const audio = await fetch(`${base}/audio/${added[0].id}`);
      expect(audio.status).toBe(200);
      expect((await audio.arrayBuffer()).byteLength).toBeGreaterThan(10);
      expect((await fetch(`${base}/audio/${added[1].id}`)).status).toBe(404);
    } finally {
      server.close();
      store.close();
    }
  });
});
