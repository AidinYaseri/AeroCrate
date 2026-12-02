import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { Store } from '../server/store';
import { buildTrack } from '../shared/normalize';
import { DEFAULT_SET_CONFIG, generateSet, poolTempoRange, shareInRange } from '../shared/setbuilder';

const dir = mkdtempSync(join(tmpdir(), 'aero-bugs-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('Set Builder fixes', () => {
  it('fits a tempo range to a hip-hop pool that the house default would throw away', () => {
    const pool = [86, 92, 95, 98, 140, 146, 150, 160, 168].map((bpm, i) => buildTrack({ artist: `A${i}`, title: `T${i}`, bpm, key: '8A', energy: 6 }, 'csv'));
    expect(shareInRange(pool, DEFAULT_SET_CONFIG)).toBe(0);
    const fit = poolTempoRange(pool)!;
    expect(fit.min).toBeLessThanOrEqual(90);
    expect(fit.max).toBeGreaterThanOrEqual(162);
    expect(shareInRange(pool, { ...DEFAULT_SET_CONFIG, tempoMin: fit.min, tempoMax: fit.max })).toBeGreaterThanOrEqual(0.75);
  });

  it('generates from a 3,000-track pool quickly', () => {
    const keys = ['8A', '9A', '7A', '8B', '9B', '10A', '6A', '5A'];
    const pool = Array.from({ length: 3000 }, (_, i) =>
      buildTrack({ artist: `Artist ${i % 400}`, title: `Track ${i}`, bpm: 120 + (i % 10), key: keys[i % keys.length], energy: 1 + (i % 10), duration: 360 }, 'csv'),
    );
    const t0 = Date.now();
    const res = generateSet({ pool, config: { ...DEFAULT_SET_CONFIG, targetMinutes: 60 } });
    const ms = Date.now() - t0;
    expect(res.slots.length).toBeGreaterThan(8);
    expect(ms).toBeLessThan(8000);
  });
});

describe('Artwork storage', () => {
  it('moves embedded artwork out of the track list and serves it separately', () => {
    const store = new Store(join(dir, 'art.db'));
    const png = 'data:image/png;base64,' + Buffer.from([137, 80, 78, 71, 1, 2, 3]).toString('base64');
    const { added } = store.addTracks([{ artist: 'A', title: 'With art', artworkUrl: png }], 'file');
    const t = store.getTrack(added[0].id)!;
    expect(t.artworkUrl).toMatch(/^\/api\/artwork\//);
    expect(store.getArtwork(t.id)).toMatchObject({ mime: 'image/png' });
    expect(Buffer.from(store.getArtwork(t.id)!.data)).toEqual(Buffer.from([137, 80, 78, 71, 1, 2, 3]));
    store.deleteTracks([t.id]);
    expect(store.getArtwork(t.id)).toBeNull();
    store.close();
  });
});
