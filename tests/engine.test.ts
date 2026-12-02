import { describe, expect, it } from 'vitest';
import { compatibleKeys, keyRelation, normalizeKey, scoreKey, wheelStep } from '../shared/camelot';
import { demoTracks } from '../shared/demoLibrary';
import { profileFromDescription, profileFromTrack, rankSimilar } from '../shared/discover';
import { csvToTracks, rekordboxToTracks } from '../shared/importers';
import { applyEdit, buildTrack, detectRemix, missingFields } from '../shared/normalize';
import { energyDirectionFit, rankNext } from '../shared/playnext';
import { DEFAULT_SET_CONFIG, evaluateSet, generateSet, peakIndex, replacementOptions, setToCsv, targetEnergy } from '../shared/setbuilder';
import { effectiveTempo, formatPitch, pitchAdjustPct, scoreTempo } from '../shared/tempo';
import { scoreTransition } from '../shared/transition';
import type { SetConfig, SetSlot, Track } from '../shared/types';

const lib = demoTracks();
const byId = new Map(lib.map((t) => [t.id, t] as const));
const find = (title: string) => lib.find((t) => t.title === title)!;

describe('Camelot keys', () => {
  it('wraps 12 <-> 1 as adjacent on the same letter', () => {
    expect(keyRelation('12A', '1A')).toBe('adjacent');
    expect(keyRelation('1A', '12A')).toBe('adjacent');
    expect(keyRelation('12B', '1B')).toBe('adjacent');
    expect(wheelStep(12, 1)).toBe(1);
    expect(wheelStep(1, 12)).toBe(-1);
    expect(compatibleKeys('12A')).toEqual(['12A', '11A', '1A', '12B']);
    expect(compatibleKeys('1B')).toEqual(['1B', '12B', '2B', '1A']);
  });

  it('ranks same > adjacent > relative > diagonal/boost > clash', () => {
    const s = (a: string, b: string) => scoreKey(a, b).score;
    expect(s('8A', '8A')).toBeGreaterThan(s('8A', '9A'));
    expect(s('8A', '9A')).toBeGreaterThan(s('8A', '8B'));
    expect(s('8A', '8B')).toBeGreaterThan(s('8A', '9B'));
    expect(s('8A', '10A')).toBeGreaterThan(s('8A', '3A'));
    expect(keyRelation('8A', '8B')).toBe('relative');
    expect(keyRelation('8A', '3B')).toBe('clash');
  });

  it('lets deliberate energy-boost moves score as acceptable when allowed', () => {
    expect(scoreKey('8A', '10A', 'normal', true).score).toBeGreaterThan(scoreKey('8A', '10A', 'normal', false).score);
  });

  it('normalizes musical, Open Key and Camelot notation', () => {
    expect(normalizeKey('Am')).toBe('8A');
    expect(normalizeKey('A minor')).toBe('8A');
    expect(normalizeKey('C')).toBe('8B');
    expect(normalizeKey('F#m')).toBe('11A');
    expect(normalizeKey('Gbm')).toBe('11A');
    expect(normalizeKey('Db')).toBe('3B');
    expect(normalizeKey('Ebmaj')).toBe('5B');
    expect(normalizeKey('1m')).toBe('8A');
    expect(normalizeKey('6d')).toBe('1B');
    expect(normalizeKey('08a')).toBe('8A');
    expect(normalizeKey('banana')).toBeNull();
    expect(normalizeKey('')).toBeNull();
  });

  it('keeps the imported key value while storing Camelot', () => {
    const t = buildTrack({ artist: 'X', title: 'Y', key: 'F#m' }, 'csv');
    expect(t.keyRaw).toBe('F#m');
    expect(t.camelot).toBe('11A');
    expect(t.prov.key).toBe('imported');
  });
});

describe('Tempo adjustment', () => {
  it('computes pitch % to match the deck', () => {
    expect(pitchAdjustPct(126, 128)).toBeCloseTo(1.587, 2);
    expect(formatPitch(pitchAdjustPct(126, 128))).toBe('+1.6%');
    expect(formatPitch(pitchAdjustPct(130, 128))).toBe('−1.5%');
    expect(formatPitch(pitchAdjustPct(128, 128))).toBe('±0.0%');
  });
  it('detects half/double time', () => {
    expect(effectiveTempo(64, 128).factor).toBe(2);
    expect(effectiveTempo(126, 128).factor).toBe(1);
  });
  it('scores closer tempos higher', () => {
    expect(scoreTempo(0)).toBe(1);
    expect(scoreTempo(1)).toBeGreaterThan(scoreTempo(3));
    expect(scoreTempo(20)).toBe(0);
  });
  it('flags large tempo changes in transitions', () => {
    const a = buildTrack({ artist: 'A', title: 'a', bpm: 128, key: '8A', energy: 6 }, 'manual');
    const b = buildTrack({ artist: 'B', title: 'b', bpm: 118, key: '8A', energy: 6 }, 'manual');
    const tr = scoreTransition(a, b);
    expect(tr.flags.some((f) => f.kind === 'tempo')).toBe(true);
    expect(tr.reason).toContain('8A → 8A');
    expect(tr.reason).toContain('+10 BPM'.replace('+', '−'));
  });
  it('uses the entered deck tempo instead of the track BPM', () => {
    const a = buildTrack({ artist: 'A', title: 'a', bpm: 126, key: '8A' }, 'manual');
    const b = buildTrack({ artist: 'B', title: 'b', bpm: 126, key: '8A' }, 'manual');
    const tr = scoreTransition(a, b, { deckBpm: 128 });
    expect(tr.pitchPct).toBeCloseTo(1.587, 2);
  });
});

describe('Missing metadata', () => {
  const sparse = buildTrack({ artist: 'Mystery', title: 'Promo' }, 'csv');
  it('labels missing fields and does not invent BPM or key', () => {
    expect(sparse.bpm).toBeNull();
    expect(sparse.camelot).toBeNull();
    expect(sparse.prov.bpm).toBe('missing');
    expect(sparse.prov.key).toBe('missing');
    expect(missingFields(sparse)).toEqual(expect.arrayContaining(['BPM', 'key', 'duration']));
  });
  it('estimates energy when possible and labels it estimated', () => {
    const t = buildTrack({ artist: 'A', title: 'B', bpm: 128, genre: 'Tech House' }, 'csv');
    expect(t.energy).not.toBeNull();
    expect(t.prov.energy).toBe('estimated');
  });
  it('still ranks incomplete tracks and flags what is missing', () => {
    const current = find('Night Shift Shuffle');
    const ranked = rankNext(current, [...lib, sparse], { direction: 'hold' });
    const entry = ranked.find((r) => r.track.id === sparse.id)!;
    expect(entry).toBeDefined();
    expect(entry.score).toBeGreaterThan(0);
    expect(entry.flags.map((f) => f.text)).toEqual(expect.arrayContaining(['Key missing', 'BPM missing']));
    // complete, compatible tracks rank above it
    expect(ranked.indexOf(entry)).toBeGreaterThan(3);
  });
  it('Discover ranks tracks with missing tags without crashing', () => {
    const { profile } = profileFromDescription('funky tech house with a rolling bassline');
    const res = rankSimilar(profile, [...lib, sparse]);
    expect(res.find((m) => m.track.id === sparse.id)!.missing.length).toBeGreaterThan(0);
  });
  it('user edits change provenance to user', () => {
    const t = applyEdit(sparse, { energy: 7, keyRaw: 'Am' });
    expect(t.prov.energy).toBe('user');
    expect(t.camelot).toBe('8A');
    expect(t.prov.key).toBe('user');
  });
});

describe('Remix detection', () => {
  it('distinguishes remixes from originals', () => {
    expect(detectRemix('Original Mix')).toBe(false);
    expect(detectRemix('Extended Mix')).toBe(false);
    expect(detectRemix('Dub Mix')).toBe(false);
    expect(detectRemix('Kito Remix')).toBe(true);
    expect(detectRemix('Someone Rework')).toBe(true);
    expect(detectRemix('Edit')).toBe(true);
    const t = buildTrack({ artist: 'A', title: 'Song (Bob Remix)' }, 'csv');
    expect(t.title).toBe('Song');
    expect(t.version).toBe('Bob Remix');
    expect(t.isRemix).toBe(true);
  });
});

describe('Play Next', () => {
  const current = find('Night Shift Shuffle'); // 128, 8A, energy 6
  it('excludes played tracks by default', () => {
    const played = { ...find('Basement Saints'), played: true };
    const ranked = rankNext(current, lib.map((t) => (t.id === played.id ? played : t)), { direction: 'hold' });
    expect(ranked.some((r) => r.track.id === played.id)).toBe(false);
  });
  it('switching Hold Energy to Build Energy changes the ranking', () => {
    const hold = rankNext(current, lib, { direction: 'hold', limit: 5 });
    const build = rankNext(current, lib, { direction: 'build', limit: 5 });
    expect(hold.map((r) => r.track.id)).not.toEqual(build.map((r) => r.track.id));
    // Hold leader keeps energy close; build leader raises it
    expect(Math.abs(hold[0].transition.energyDelta!)).toBeLessThanOrEqual(1);
    expect(build[0].transition.energyDelta!).toBeGreaterThanOrEqual(1);
  });
  it('cool down prefers lower energy', () => {
    const cool = rankNext(current, lib, { direction: 'cool', limit: 3 });
    expect(cool[0].transition.energyDelta!).toBeLessThan(0);
  });
  it('energy fit follows the chosen direction', () => {
    expect(energyDirectionFit(1, 'build')).toBeGreaterThan(energyDirectionFit(0, 'build'));
    expect(energyDirectionFit(0, 'hold')).toBeGreaterThan(energyDirectionFit(2, 'hold'));
    expect(energyDirectionFit(-1, 'cool')).toBeGreaterThan(energyDirectionFit(1, 'cool'));
  });
  it('explains recommendations in plain language', () => {
    const r = rankNext(current, lib, { direction: 'build' })[0];
    expect(r.reason).toMatch(/^\d{1,2}[AB] → \d{1,2}[AB], [+−±]/);
    expect(r.reason).toContain('energy 6 →');
  });
});

describe('Discover', () => {
  it('parses a free-text description into tags', () => {
    const { parsed } = profileFromDescription('funky tech house with a rolling bassline, a vocal hook, and a late-night feel');
    expect(parsed.genre).toBe('tech house');
    expect(parsed.tags.bassline).toContain('rolling');
    expect(parsed.tags.vocals).toContain('vocal hook');
    expect(parsed.tags.mood).toContain('late-night');
    expect(parsed.tags.groove).toContain('funky');
  });
  it('ranks matching tracks first with an explanation', () => {
    const { profile } = profileFromDescription('funky tech house with a rolling bassline, a vocal hook, and a late-night feel');
    const res = rankSimilar(profile, lib, { limit: 5 });
    expect(res[0].track.genre).toBe('Tech House');
    expect(res[0].explanation.length).toBeGreaterThan(10);
    expect(res[0].score).toBeGreaterThan(0.6);
  });
  it('reference-track similarity favors same genre and nearby BPM', () => {
    const ref = find('Lagoon Postcard');
    const res = rankSimilar(profileFromTrack(ref), lib, { excludeId: ref.id, limit: 3 });
    expect(res.every((m) => m.track.genre === 'Tropical House')).toBe(true);
    expect(res[0].explanation).toMatch(/BPM|steel drums|marimba|sunny|beachy/);
  });
  it('applies filters', () => {
    const { profile } = profileFromDescription('funky');
    const res = rankSimilar(profile, lib, { filters: { bpmMin: 122, bpmMax: 124, genre: 'Funky House' } });
    expect(res.length).toBeGreaterThan(0);
    expect(res.every((m) => m.track.bpm! >= 122 && m.track.bpm! <= 124 && m.track.genre === 'Funky House')).toBe(true);
  });
});

describe('Set Builder', () => {
  const cfg: SetConfig = { ...DEFAULT_SET_CONFIG, targetMinutes: 60, tempoMin: 118, tempoMax: 130, curve: 'peak' };
  const pool = lib.filter((t) => t.genre !== 'Tropical House' || (t.bpm ?? 0) >= 118);

  it('target curve for Build to Peak has warm-up, build, peak and cooldown', () => {
    const start = targetEnergy('peak', 0);
    const peakV = targetEnergy('peak', 0.78);
    const end = targetEnergy('peak', 1);
    expect(peakV).toBeGreaterThan(start + 3);
    expect(end).toBeLessThan(peakV - 1.5);
    expect(peakIndex('peak', 10)).toBeGreaterThan(5);
  });

  it('generates a ~60 minute set with unique tracks inside the tempo range', () => {
    const res = generateSet({ pool, config: cfg });
    const ids = res.slots.map((s) => s.trackId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(Math.abs(res.evaluation.totalSec - 3600)).toBeLessThan(6 * 60);
    expect(res.evaluation.rows.every((r) => r.track.bpm === null || (r.track.bpm >= 118 && r.track.bpm <= 130))).toBe(true);
    // energy rises into the peak and comes down after it
    const e = res.evaluation.rows.map((r) => r.track.energy ?? 0);
    const peakAt = e.indexOf(Math.max(...e));
    expect(peakAt).toBeGreaterThan(e.length / 3);
    expect(e[0]).toBeLessThan(Math.max(...e));
  });

  it('keeps locked opener and closer when regenerating the middle', () => {
    const first = generateSet({ pool, config: cfg });
    const opener = find('Soft Launch').id;
    const closer = find('Sunrise Clause').id;
    const current: SetSlot[] = first.slots.map((s) => ({ ...s, locked: false }));
    current[0] = { trackId: opener, locked: true, role: 'opener' };
    current[current.length - 1] = { trackId: closer, locked: true, role: 'closer' };
    const again = generateSet({ pool, config: cfg, current });
    expect(again.slots[0].trackId).toBe(opener);
    expect(again.slots[0].locked).toBe(true);
    expect(again.slots[again.slots.length - 1].trackId).toBe(closer);
    const ids = again.slots.map((s) => s.trackId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('keeps a locked peak track near the curve peak', () => {
    const peakTrack = find('Hydraulics').id;
    const res = generateSet({ pool, config: cfg, current: [{ trackId: peakTrack, locked: true, role: 'peak' }] });
    const idx = res.slots.findIndex((s) => s.trackId === peakTrack);
    expect(idx).toBe(peakIndex('peak', res.slots.length));
  });

  it('is deterministic', () => {
    const a = generateSet({ pool, config: cfg }).slots.map((s) => s.trackId);
    const b = generateSet({ pool, config: cfg }).slots.map((s) => s.trackId);
    expect(a).toEqual(b);
  });

  it('explains when the pool cannot fill the duration', () => {
    const small = pool.slice(0, 4);
    const res = generateSet({ pool: small, config: cfg });
    expect(res.notes.join(' ')).toMatch(/not enough/);
  });

  it('recalculates timing with editable play times and overlaps', () => {
    const slots: SetSlot[] = [find('Night Shift Shuffle'), find('Basement Saints'), find('Copper Wire')].map((t) => ({ trackId: t.id, locked: false }));
    const c = { ...cfg, defaultOverlapSec: 30 };
    const ev = evaluateSet(slots, byId, c);
    expect(ev.rows[1].startSec).toBe(384 - 30);
    slots[0] = { ...slots[0], playSec: 240 };
    const ev2 = evaluateSet(slots, byId, c);
    expect(ev2.rows[1].startSec).toBe(240 - 30);
    expect(ev2.totalSec).toBe(240 - 30 + (408 - 30) + 362);
  });

  it('offers replacements that fit both neighbors and exports CSV', () => {
    const res = generateSet({ pool, config: cfg });
    const opts = replacementOptions(2, res.slots, pool, cfg);
    expect(opts.length).toBeGreaterThan(0);
    expect(opts.every((o) => !res.slots.some((s) => s.trackId === o.track.id))).toBe(true);
    const csv = setToCsv(res.evaluation);
    expect(csv.split('\r\n')[0]).toBe('#,Planned start,Artist,Title,Version,BPM,Key,Energy,Play time,Transition');
    expect(csv.split('\r\n')[1]).toMatch(/^1,0:00,/);
  });
});

describe('Importers', () => {
  it('parses CSV with quotes, aliases and tag columns', () => {
    const csv = 'Artist,Track Title,Mix,Tempo,Key,Genre,Energy,Length,Bassline,Mood\n"Smith, J",Rolling Thing,Original Mix,127,Am,Tech House,7,6:30,rolling;sub,late-night\nNo Data,Promo,,,,,,,,\n';
    const r = csvToTracks(csv);
    expect(r.rows.length).toBe(2);
    const t = buildTrack(r.rows[0], 'csv');
    expect(t.artist).toBe('Smith, J');
    expect(t.camelot).toBe('8A');
    expect(t.durationSec).toBe(390);
    expect(t.tags.bassline).toEqual(['rolling', 'sub']);
    const t2 = buildTrack(r.rows[1], 'csv');
    expect(t2.bpm).toBeNull();
  });
  it('reads a Rekordbox XML export', () => {
    const xml = `<?xml version="1.0"?><DJ_PLAYLISTS Version="1.0.0"><COLLECTION Entries="1">
      <TRACK TrackID="1" Name="Deep &amp; Low" Artist="Someone" Mix="Extended Mix" AverageBpm="124.00" Tonality="Fm" Genre="Tech House" TotalTime="402" Comments="5A - Energy 6"/>
      </COLLECTION></DJ_PLAYLISTS>`;
    const r = rekordboxToTracks(xml);
    expect(r.rows.length).toBe(1);
    const t = buildTrack(r.rows[0], 'rekordbox');
    expect(t.title).toBe('Deep & Low');
    expect(t.camelot).toBe('4A');
    expect(t.energy).toBe(6);
    expect(t.durationSec).toBe(402);
  });
});

// Utility so the Track type import is used
export const _t: Track | undefined = undefined;
