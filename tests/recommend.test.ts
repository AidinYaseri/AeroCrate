import { describe, expect, it } from 'vitest';
import { demoTracks } from '../shared/demoLibrary';
import { buildTrack } from '../shared/normalize';
import { looseKey, pairKey, recommend, type CrowdData } from '../shared/recommend';

const lib = demoTracks();
const find = (title: string) => lib.find((t) => t.title === title)!;
const current = find('Night Shift Shuffle'); // 8A, 128, energy 6

describe('Recommend', () => {
  it('without crowd data, ranks by mixability (key, BPM, vibe, energy)', () => {
    const r = recommend(current, lib, { direction: 'hold' });
    expect(r.usedCrowd).toBe(false);
    expect(r.picks[0].track.camelot).toMatch(/^(8A|7A|9A|8B)$/);
    expect(r.picks[0].reasons[0]).toMatch(/^8A → /);
    expect(r.picks.every((p) => p.track.id !== current.id)).toBe(true);
  });

  it('lets other listeners’ data lift a compatible track to the top and explains why', () => {
    const base = recommend(current, lib, { direction: 'hold' });
    const target = find('Taxi Rank Gospel'); // 9A, 127 — compatible, but not the mix-only #1
    expect(base.picks[0].track.id).not.toBe(target.id);
    const crowd: CrowdData = { source: 'Last.fm', similarTracks: [{ artist: 'Mango Telex', title: 'Taxi Rank Gospel', match: 0.95 }], similarArtists: [] };
    const r = recommend(current, lib, { direction: 'hold', crowd });
    expect(r.usedCrowd).toBe(true);
    expect(r.picks[0].track.id).toBe(target.id);
    expect(r.picks[0].crowdReason).toMatch(/Last\.fm listeners/);
  });

  it('does not let crowd popularity override a key clash and a huge tempo jump', () => {
    const clash = find('Glass Bottom Boat'); // 7B, 108 BPM tropical
    const crowd: CrowdData = { source: 'Last.fm', similarTracks: [{ artist: clash.artist, title: clash.title, match: 1 }], similarArtists: [] };
    const r = recommend(current, lib, { direction: 'hold', crowd });
    expect(r.picks.findIndex((p) => p.track.id === clash.id)).toBeGreaterThan(2);
  });

  it('ignores other listeners’ picks that are too far apart in tempo to mix, and discounts unknown BPM', () => {
    const fast = buildTrack({ artist: 'Hype Artist', title: 'Way Too Fast', bpm: 150, key: '8A', energy: 6 }, 'csv');
    const noData = buildTrack({ artist: 'Hype Artist', title: 'No Data' }, 'csv');
    const crowd: CrowdData = { source: 'Last.fm', similarTracks: [], similarArtists: [{ name: 'Hype Artist', match: 1 }] };
    const r = recommend(current, [...lib, fast, noData], { direction: 'hold', crowd });
    const fastPick = r.picks.find((p) => p.track.id === fast.id)!;
    expect(r.picks.findIndex((p) => p.track.id === fast.id)).toBeGreaterThan(5);
    expect(fastPick.crowdReason).toMatch(/too far apart to mix/);
    expect(r.picks[0].track.id).not.toBe(noData.id);
  });

  it('uses similar artists when no track-level match exists', () => {
    const crowd: CrowdData = { source: 'Last.fm', similarTracks: [], similarArtists: [{ name: 'Coral Static', match: 1 }] };
    const r = recommend(current, lib, { direction: 'hold', crowd });
    const coral = r.picks.find((p) => p.track.artist === 'Coral Static' && p.track.camelot === '9A')!;
    expect(coral.crowdReason).toMatch(/similar to Mango Telex/);
  });

  it('your thumbs down pushes a transition down and thumbs up lifts it', () => {
    const top = recommend(current, lib, { direction: 'hold' }).picks[0].track;
    const down = recommend(current, lib, { direction: 'hold', feedback: { [pairKey(current, top)]: -1 } });
    expect(down.picks[0].track.id).not.toBe(top.id);
    const fifth = recommend(current, lib, { direction: 'hold' }).picks[4].track;
    const up = recommend(current, lib, { direction: 'hold', feedback: { [pairKey(current, fifth)]: 1 } });
    expect(up.picks.findIndex((p) => p.track.id === fifth.id)).toBeLessThan(4);
  });

  it('lists crowd favourites that are not in the library', () => {
    const crowd: CrowdData = {
      source: 'Last.fm',
      similarTracks: [
        { artist: 'Someone New', title: 'Fresh Tune', match: 0.8 },
        { artist: 'Mango Telex', title: 'Taxi Rank Gospel', match: 0.7 },
      ],
      similarArtists: [],
    };
    const r = recommend(current, lib, { direction: 'hold', crowd });
    expect(r.notOwned.map((t) => t.title)).toEqual(['Fresh Tune']);
  });

  it('matches crowd tracks loosely (featuring credits, punctuation, case)', () => {
    expect(looseKey('Alpha feat. Beta', 'Song (feat. Beta)')).toBe(looseKey('ALPHA', 'Song!'));
  });

  it('skips played tracks and still works with incomplete data', () => {
    const sparse = buildTrack({ artist: 'Unknown', title: 'Promo' }, 'csv');
    const played = { ...find('Basement Saints'), played: true };
    const r = recommend(current, [...lib.filter((t) => t.id !== played.id), played, sparse], { direction: 'build' });
    expect(r.picks.some((p) => p.track.id === played.id)).toBe(false);
    expect(r.picks.find((p) => p.track.id === sparse.id)!.reasons).toContain('Key unknown');
  });
});
