import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { Store } from '../server/store';
import { identifyFile, parseFileName, readId3 } from '../src/audio';

const dir = mkdtempSync(join(tmpdir(), 'aero-audio-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Build a minimal ID3v2.3 tag with UTF-8 text frames (encoding byte 3). */
function id3(frames: Record<string, string>): ArrayBuffer {
  const enc = new TextEncoder();
  const parts: number[] = [];
  for (const [id, text] of Object.entries(frames)) {
    const body = [3, ...enc.encode(text)];
    const size = body.length;
    parts.push(...enc.encode(id), (size >>> 24) & 255, (size >>> 16) & 255, (size >>> 8) & 255, size & 255, 0, 0, ...body);
  }
  const n = parts.length;
  const header = [0x49, 0x44, 0x33, 3, 0, 0, (n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127];
  return new Uint8Array([...header, ...parts, 0xff, 0xfb]).buffer;
}

describe('Identifying audio files', () => {
  it('parses common DJ file names', () => {
    expect(parseFileName('Mango Telex - Night Shift Shuffle (Original Mix).mp3')).toEqual({ artist: 'Mango Telex', title: 'Night Shift Shuffle', version: 'Original Mix' });
    expect(parseFileName('03 - Coral Static - Payphone Romance - Extended Mix.flac')).toEqual({ artist: 'Coral Static', title: 'Payphone Romance', version: 'Extended Mix' });
    expect(parseFileName('just_a_title.wav')).toEqual({ artist: '', title: 'just a title', version: '' });
  });

  it('reads artist and title from ID3v2 tags', () => {
    const tag = id3({ TPE1: 'Kerbside', TIT2: 'Late Bus Home (Extended Mix)' });
    expect(readId3(tag)).toEqual({ artist: 'Kerbside', title: 'Late Bus Home (Extended Mix)' });
    expect(identifyFile('track01.mp3', tag)).toEqual({ artist: 'Kerbside', title: 'Late Bus Home', version: 'Extended Mix' });
  });

  it('falls back to the file name when there is no tag', () => {
    expect(identifyFile('Velvet Ferry - Low Ceiling.mp3', new ArrayBuffer(16))).toEqual({ artist: 'Velvet Ferry', title: 'Low Ceiling', version: '' });
  });
});

describe('Saving analysis results', () => {
  it('fills missing values as estimated and keeps imported ones unless overwrite is set', () => {
    const store = new Store(join(dir, 'a.db'));
    const { added } = store.addTracks(
      [
        { artist: 'A', title: 'Spotify only' },
        { artist: 'B', title: 'Tagged', bpm: 124, key: '5A', energy: 6 },
      ],
      'csv',
    );
    const [blank, tagged] = added;
    const t1 = store.applyAnalysis(blank.id, { bpm: 127.9, camelot: '8A', energy: 7 })!;
    expect(t1).toMatchObject({ bpm: 127.9, camelot: '8A', energy: 7 });
    expect(t1.prov).toMatchObject({ bpm: 'estimated', key: 'estimated', energy: 'estimated' });
    const t2 = store.applyAnalysis(tagged.id, { bpm: 128, camelot: '9A', energy: 8 })!;
    expect(t2).toMatchObject({ bpm: 124, camelot: '5A', energy: 6 });
    const t3 = store.applyAnalysis(tagged.id, { bpm: 128, camelot: '9A', energy: 8 }, true)!;
    expect(t3).toMatchObject({ bpm: 128, camelot: '9A', energy: 8 });
    expect(t3.prov.bpm).toBe('estimated');
    store.close();
  });
});
