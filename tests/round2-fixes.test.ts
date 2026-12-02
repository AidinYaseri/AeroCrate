/** Regressions for the round-2 review findings (R2 QA-n and R2 V-n in the review loop). */
import express from 'express';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createApi } from '../server/app';
import { Store } from '../server/store';
import { csvCell, historyCsv, safeFileName, toM3U } from '../shared/exporters';
import { csvToTracks } from '../shared/importers';
import { applyEdit, buildTrack } from '../shared/normalize';
import { DEFAULT_SET_CONFIG, evaluateSet, generateSet, saneConfig, setToCsv } from '../shared/setbuilder';
import type { SetConfig, Track } from '../shared/types';

const dir = mkdtempSync(join(tmpdir(), 'aero-round2-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function serve(store: Store) {
  const server = express().use('/api', createApi(store, 4870)).listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const port = (server.address() as AddressInfo).port;
  const post = async (path: string, body: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}/api${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  const close = async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  return { post, close };
}

describe('R2 QA-1: re-adding a moved audio file repoints the track', () => {
  it('replaces a dead path with the new file, keeps a path that still works', async () => {
    const store = new Store(':memory:');
    const moved = join(dir, 'Moved File.wav');
    writeFileSync(moved, 'RIFF');
    const { post, close } = await serve(store);
    try {
      const first = await post('/import/files', { rows: [{ artist: 'Moved QA', title: 'Moved File', filePath: join(dir, 'Old', 'Moved File.wav') }] });
      expect(first.body.results[0].status).toBe('added');
      const id = first.body.results[0].id;
      store.updateTrack(id, { bpm: 124, crates: ['Keep'] });
      const again = await post('/import/files', { rows: [{ artist: 'Moved QA', title: 'Moved File', filePath: moved }] });
      expect(again.body.results[0]).toEqual({ id, status: 'updated' });
      const t = store.getTrack(id)!;
      expect(t.filePath).toBe(moved);
      expect(t.bpm).toBe(124);
      expect(t.crates).toEqual(['Keep']);

      // The current file still exists: a second copy elsewhere doesn't take over
      const copy = join(dir, 'Copy of Moved File.wav');
      writeFileSync(copy, 'RIFF');
      expect((await post('/import/files', { rows: [{ artist: 'Moved QA', title: 'Moved File', filePath: copy }] })).body.results[0].status).toBe('unchanged');
      expect(store.getTrack(id)!.filePath).toBe(moved);

      // A missing or non-audio replacement doesn't repoint either
      const dead = store.addTracks([{ artist: 'Dead QA', title: 'Gone', filePath: join(dir, 'gone.mp3') }], 'file').added[0];
      store.addTracks([{ artist: 'Dead QA', title: 'Gone', filePath: join(dir, 'also-gone.mp3') }], 'file');
      const ini = join(dir, 'notes.ini');
      writeFileSync(ini, 'x');
      store.addTracks([{ artist: 'Dead QA', title: 'Gone', filePath: ini }], 'file');
      expect(store.getTrack(dead.id)!.filePath).toBe(join(dir, 'gone.mp3'));
    } finally {
      await close();
      store.close();
    }
  });
});

describe('R2 QA-6: client ids never overwrite another track', () => {
  it('POST /tracks and /import/files ignore a supplied id', async () => {
    const store = new Store(':memory:');
    const victim = store.addTracks([{ artist: '21 Savage', title: 'a lot', filePath: join(dir, 'a lot.mp3') }], 'spotify').added[0];
    const { post, close } = await serve(store);
    try {
      const a = await post('/tracks', { id: victim.id, artist: 'OVERWRITTEN', title: 'x', filePath: join(dir, 'notaudio.mp3') });
      expect(a.status).toBe(200);
      expect(a.body.id).not.toBe(victim.id);
      const b = await post('/import/files', { rows: [{ id: victim.id, artist: 'Other', title: 'y', filePath: 'C:/Windows/win.ini' }] });
      expect(b.body.results[0].id).not.toBe(victim.id);
      const kept = store.getTrack(victim.id)!;
      expect([kept.artist, kept.title, kept.source, kept.filePath]).toEqual(['21 Savage', 'a lot', 'spotify', join(dir, 'a lot.mp3')]);
      expect(store.listTracks()).toHaveLength(3);
      // Internal callers: a clashing id gets a fresh one instead of replacing the row
      const c = store.addTracks([{ id: victim.id, artist: 'Internal', title: 'z' }], 'csv').added[0];
      expect(c.id).not.toBe(victim.id);
      expect(store.getTrack(victim.id)!.artist).toBe('21 Savage');
    } finally {
      await close();
      store.close();
    }
  });
});

const track = (p: Partial<Track>): Track => ({ ...buildTrack({ artist: 'A', title: 'T' }, 'manual'), ...p });

describe('R2 QA-2: CSV exports open correctly in Excel and keep the set name', () => {
  it('file names drop only characters Windows forbids', () => {
    expect(safeFileName('Café del Mar.csv')).toBe('Café del Mar.csv');
    expect(safeFileName('Été 2026.csv')).toBe('Été 2026.csv');
    expect(safeFileName('テクノ.csv')).toBe('テクノ.csv');
    expect(safeFileName('a<b>c:d"e/f\\g|h?i*j\u0007.csv')).toBe('abcdefghij.csv');
    expect(safeFileName('Set...  ')).toBe('Set');
    expect(safeFileName('CON.csv', 'export.csv')).toBe('export.csv');
    expect(safeFileName('???', 'export.csv')).toBe('export.csv');
  });
});

describe('R2 QA-3: line breaks never split a playlist entry or CSV row', () => {
  it('imports names on one line, and exports quote \\r', () => {
    const { rows } = csvToTracks('artist,title\n"A","Line1\nLine2"\n');
    const t = buildTrack(rows[0], 'csv');
    expect(t.title).toBe('Line1 Line2');
    expect(applyEdit(t, { artist: 'X\r\nY', genre: 'Deep\nHouse' })).toMatchObject({ artist: 'X Y', genre: 'Deep House' });

    // Older rows already stored with a break are flattened on export
    const old = track({ id: 'old', artist: 'A', title: 'Line1\nLine2', version: 'Dub\rMix' });
    const m3u = toM3U([old]);
    expect(m3u).toContain('#EXTINF:-1,A - Line1 Line2 (Dub Mix)\r\n');
    expect(m3u.split('\r\n').filter(Boolean)).toHaveLength(4);
    expect(csvCell('a\rb')).toBe('"a\rb"');
    const csv = historyCsv([{ trackId: 'old', at: '2026-11-10T21:00:00Z' }], new Map([['old', old]]));
    expect(csv).toContain('"Dub\rMix"');
    const back = csvToTracks(csv);
    expect(back.rows).toHaveLength(1);
  });
});

describe('R2 QA-4/QA-5: Set Builder inputs stay in sane bounds', () => {
  const pool = Array.from({ length: 30 }, (_, i) => track({ id: `p${i}`, title: `P${i}`, bpm: 122 + (i % 6), camelot: `${(i % 12) + 1}A`, energy: 4 + (i % 6), durationSec: 300 }));

  it('clamps target length and overlaps', () => {
    const cfg = saneConfig({ ...DEFAULT_SET_CONFIG, targetMinutes: 6000, defaultOverlapSec: 600 });
    expect(cfg.targetMinutes).toBe(600);
    expect(cfg.defaultOverlapSec).toBe(180);
    expect(saneConfig({ ...DEFAULT_SET_CONFIG, targetMinutes: Number.NaN, defaultOverlapSec: -5 })).toMatchObject({ targetMinutes: 60, defaultOverlapSec: 0 });
    const long = [track({ id: 'l0', durationSec: 900 }), track({ id: 'l1', durationSec: 900 })];
    const ev = evaluateSet([{ trackId: 'l0', locked: false, overlapSec: 900 }, { trackId: 'l1', locked: false }], new Map(long.map((t) => [t.id, t])), DEFAULT_SET_CONFIG);
    expect(ev.rows[0].overlapSec).toBe(180);
  });

  it('reads a reversed BPM range the right way round and says so', () => {
    const reversed: SetConfig = { ...DEFAULT_SET_CONFIG, tempoMin: 130, tempoMax: 120 };
    const res = generateSet({ pool, config: reversed });
    expect(res.slots.length).toBeGreaterThan(0);
    expect(res.notes.some((n) => /higher than Max BPM/.test(n))).toBe(true);
    expect(res.notes.some((n) => /not enough/.test(n))).toBe(false);
  });

  it('an empty tempo range says so instead of asking for more tracks', () => {
    const res = generateSet({ pool, config: { ...DEFAULT_SET_CONFIG, tempoMin: 150, tempoMax: 160 } });
    expect(res.slots).toEqual([]);
    expect(res.notes.some((n) => /No tracks in the pool are inside 150–160 BPM/.test(n))).toBe(true);
    expect(res.notes.some((n) => /usable tracks? run about/.test(n))).toBe(false);
  });

  it('set CSV quotes \\r in names', () => {
    const ev = evaluateSet([{ trackId: 'x', locked: false }], new Map([['x', track({ id: 'x', title: 'a\rb' })]]), DEFAULT_SET_CONFIG);
    expect(setToCsv(ev)).toContain('"a\rb"');
  });
});
