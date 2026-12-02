import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parseSimilarArtists, parseSimilarTracks } from '../server/lastfm';
import { Store } from '../server/store';
import { readFlac, readId3, readTags, readWavInfo } from '../src/audio';

const dir = mkdtempSync(join(tmpdir(), 'aero-tools-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('Deleting', () => {
  it('deletes selected tracks, whole sources, and crates (keeping tracks that are in other crates)', () => {
    const store = new Store(join(dir, 'del.db'));
    store.addTracks(
      [
        { artist: 'A', title: 'Only Friday', crates: ['Friday'] },
        { artist: 'B', title: 'Friday and Beach', crates: ['Friday', 'Beach'] },
        { artist: 'C', title: 'Beach only', crates: ['Beach'] },
      ],
      'spotify',
    );
    store.addTracks([{ artist: 'D', title: 'From CSV' }, { artist: 'E', title: 'Also CSV' }], 'csv');
    expect(store.deleteCrate('Friday', true)).toEqual({ deleted: 1, unlabelled: 1 });
    expect(store.listTracks().find((t) => t.title === 'Friday and Beach')!.crates).toEqual(['Beach']);
    expect(store.deleteCrate('Beach', false)).toEqual({ deleted: 0, unlabelled: 2 });
    expect(store.listTracks().every((t) => !t.crates.includes('Beach'))).toBe(true);
    const csvIds = store.listTracks().filter((t) => t.source === 'csv').map((t) => t.id);
    expect(store.deleteTracks([csvIds[0]])).toBe(1);
    expect(store.deleteBySource('spotify')).toBe(2);
    expect(store.listTracks().map((t) => t.title)).toEqual(['Also CSV']);
    store.close();
  });

  it('reports what each imported file did (added / updated / unchanged)', () => {
    const store = new Store(join(dir, 'files.db'));
    const first = store.addTracks([{ artist: 'X', title: 'Tune' }], 'spotify');
    const r = store.addTracks(
      [
        { artist: 'X', title: 'Tune', bpm: 124, key: '8A' },
        { artist: 'Y', title: 'New one' },
        { artist: 'X', title: 'Tune', bpm: 130 },
      ],
      'file',
    );
    expect(r.results.map((x) => x.status)).toEqual(['updated', 'added', 'unchanged']);
    expect(r.results[0].id).toBe(first.added[0].id);
    expect(store.getTrack(first.added[0].id)).toMatchObject({ bpm: 124, camelot: '8A' });
    store.close();
  });
});

describe('Last.fm parsing', () => {
  it('reads similar tracks, including a single object instead of an array', () => {
    const many = { similartracks: { track: [{ name: 'Song B', match: '0.83', url: 'https://www.last.fm/x', artist: { name: 'Artist B' }, image: [{ '#text': 's.png', size: 'small' }, { '#text': 'l.png', size: 'large' }] }] } };
    expect(parseSimilarTracks(many)).toEqual([{ title: 'Song B', artist: 'Artist B', match: 0.83, url: 'https://www.last.fm/x', imageUrl: 'l.png' }]);
    const one = { similartracks: { track: { name: 'Solo', match: 1, artist: { name: 'One' } } } };
    expect(parseSimilarTracks(one)).toHaveLength(1);
    expect(parseSimilarTracks({})).toEqual([]);
  });
  it('reads similar artists', () => {
    expect(parseSimilarArtists({ similarartists: { artist: [{ name: 'Fisher', match: '0.5' }, { name: '', match: 1 }] } })).toEqual([{ name: 'Fisher', match: 0.5, url: undefined }]);
  });
});

/* ---------- tag readers ---------- */
const enc = new TextEncoder();
function id3(frames: Array<[string, Uint8Array]>): ArrayBuffer {
  const parts: number[] = [];
  for (const [id, body] of frames) {
    const n = body.length;
    parts.push(...enc.encode(id), (n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255, 0, 0, ...body);
  }
  const n = parts.length;
  return new Uint8Array([0x49, 0x44, 0x33, 3, 0, 0, (n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127, ...parts]).buffer;
}
const text = (s: string) => new Uint8Array([3, ...enc.encode(s)]);
const le32 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255];
const be32 = (n: number) => [(n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255];

describe('Reading tags from audio files', () => {
  it('ID3: BPM, key, genre and cover art', () => {
    const pic = new Uint8Array([3, ...enc.encode('image/png'), 0, 3, ...enc.encode('cover'), 0, 9, 8, 7]);
    const t = readId3(id3([['TPE1', text('Kerbside')], ['TIT2', text('Late Bus Home')], ['TBPM', text('126')], ['TKEY', text('Am')], ['TCON', text('Tech House')], ['APIC', pic]]));
    expect(t).toMatchObject({ artist: 'Kerbside', title: 'Late Bus Home', bpm: 126, key: 'Am', genre: 'Tech House' });
    expect(t.picture).toEqual({ mime: 'image/png', data: new Uint8Array([9, 8, 7]) });
  });

  it('FLAC: Vorbis comments', () => {
    const comments = ['ARTIST=Velvet Ferry', 'TITLE=Low Ceiling (Extended Mix)', 'BPM=124', 'INITIALKEY=8A', 'GENRE=Tech House'].map((c) => enc.encode(c));
    const vendor = enc.encode('test');
    const body = [...le32(vendor.length), ...vendor, ...le32(comments.length), ...comments.flatMap((c) => [...le32(c.length), ...c])];
    const streaminfo = new Array(34).fill(0);
    const flac = new Uint8Array([...enc.encode('fLaC'), 0, 0, 0, 34, ...streaminfo, 0x84, ...be32(body.length).slice(1), ...body]);
    expect(readFlac(flac.buffer)).toMatchObject({ artist: 'Velvet Ferry', title: 'Low Ceiling (Extended Mix)', bpm: 124, key: '8A', genre: 'Tech House' });
    expect(readTags(flac.buffer).artist).toBe('Velvet Ferry');
  });

  it('WAV: RIFF INFO chunk', () => {
    const sub = (id: string, v: string) => {
      const b = enc.encode(v + '\0');
      return [...enc.encode(id), ...le32(b.length), ...b, ...(b.length % 2 ? [0] : [])];
    };
    const info = [...enc.encode('INFO'), ...sub('IART', 'Palm Radio'), ...sub('INAM', 'Lagoon Postcard'), ...sub('IGNR', 'Tropical House')];
    const fmt = [...enc.encode('fmt '), ...le32(16), ...new Array(16).fill(0)];
    const list = [...enc.encode('LIST'), ...le32(info.length), ...info];
    const riff = [...enc.encode('WAVE'), ...fmt, ...list];
    const wav = new Uint8Array([...enc.encode('RIFF'), ...le32(riff.length), ...riff]);
    expect(readWavInfo(wav.buffer)).toEqual({ artist: 'Palm Radio', title: 'Lagoon Postcard', genre: 'Tropical House' });
    expect(readTags(wav.buffer).title).toBe('Lagoon Postcard');
  });
});
