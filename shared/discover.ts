/**
 * Discover: sound-similarity ranking. Independent from Play Next's mixability score -
 * this asks "does it sound alike?", not "can I mix into it?".
 */
import { TAG_CATEGORIES, emptyTags, type TagCategory, type Track, type VibeTags } from './types';
import { genreFamily, jaccard, parseDescription, type ParsedDescription } from './vibe';

export interface SoundProfile {
  genre?: string;
  subgenre?: string;
  tags: VibeTags;
  bpm?: number;
  energy?: number;
  /** Free text words to match against artist/title/version */
  text?: string[];
}

export interface DiscoverFilters {
  bpmMin?: number;
  bpmMax?: number;
  genre?: string;
  vibe?: string;
  energyMin?: number;
  energyMax?: number;
  includeWishlistOnly?: boolean;
}

export interface Match {
  track: Track;
  score: number; // 0..1
  explanation: string;
  matched: string[];
  missing: string[];
}

export const DISCOVER_WEIGHTS = {
  genre: 0.22,
  subgenre: 0.06,
  groove: 0.13,
  bassline: 0.12,
  vocals: 0.1,
  percussion: 0.08,
  mood: 0.1,
  bpm: 0.13,
  energy: 0.06,
  text: 0.2,
};

export function profileFromTrack(t: Track): SoundProfile {
  return {
    genre: t.genre || undefined,
    subgenre: t.subgenre || undefined,
    tags: t.tags,
    bpm: t.bpm ?? undefined,
    energy: t.energy ?? undefined,
  };
}

export function profileFromDescription(text: string, libraryGenres: string[] = []): { profile: SoundProfile; parsed: ParsedDescription } {
  const parsed = parseDescription(text, libraryGenres);
  return {
    parsed,
    profile: { genre: parsed.genre, tags: parsed.tags, bpm: parsed.bpm, energy: parsed.energy, text: parsed.leftover },
  };
}

export function passesFilters(t: Track, f: DiscoverFilters): boolean {
  if (f.bpmMin !== undefined && (t.bpm === null || t.bpm < f.bpmMin)) return false;
  if (f.bpmMax !== undefined && (t.bpm === null || t.bpm > f.bpmMax)) return false;
  if (f.genre && t.genre.toLowerCase() !== f.genre.toLowerCase()) return false;
  if (f.vibe) {
    const v = f.vibe.toLowerCase();
    if (!TAG_CATEGORIES.some((c) => t.tags[c].includes(v))) return false;
  }
  if (f.energyMin !== undefined && (t.energy === null || t.energy < f.energyMin)) return false;
  if (f.energyMax !== undefined && (t.energy === null || t.energy > f.energyMax)) return false;
  return true;
}

const PHRASE: Record<TagCategory, (v: string) => string> = {
  groove: (v) => `${v} groove`,
  bassline: (v) => `${v} bassline`,
  vocals: (v) => v,
  percussion: (v) => v,
  mood: (v) => `${v} mood`,
};

function sentence(parts: string[]): string {
  if (!parts.length) return '';
  const p = parts.slice(0, 4);
  const s = p.length === 1 ? p[0] : p.length === 2 ? `${p[0]} and ${p[1]}` : `${p.slice(0, -1).join(', ')}, and ${p[p.length - 1]}`;
  return s.charAt(0).toUpperCase() + s.slice(1) + '.';
}

/** Rank library tracks by sound similarity to a profile. */
export function rankSimilar(profile: SoundProfile, library: Track[], opts: { excludeId?: string; filters?: DiscoverFilters; limit?: number } = {}): Match[] {
  const out: Match[] = [];
  const textWords = (profile.text ?? []).map((w) => w.toLowerCase()).filter((w) => w.length > 1);
  for (const t of library) {
    if (t.id === opts.excludeId) continue;
    if (opts.filters && !passesFilters(t, opts.filters)) continue;

    let total = 0;
    let weight = 0;
    const matched: string[] = [];
    const missing: string[] = [];

    if (profile.genre) {
      weight += DISCOVER_WEIGHTS.genre;
      if (!t.genre) {
        total += DISCOVER_WEIGHTS.genre * 0.3;
        missing.push('genre');
      } else if (t.genre.toLowerCase() === profile.genre.toLowerCase()) {
        total += DISCOVER_WEIGHTS.genre;
        matched.push(`same genre`);
      } else if (genreFamily(t.genre) === genreFamily(profile.genre)) {
        total += DISCOVER_WEIGHTS.genre * 0.5;
      }
    }
    if (profile.subgenre && t.subgenre) {
      weight += DISCOVER_WEIGHTS.subgenre;
      if (t.subgenre.toLowerCase() === profile.subgenre.toLowerCase()) {
        total += DISCOVER_WEIGHTS.subgenre;
        matched.push(`${t.subgenre} style`);
      }
    }

    const tagless = TAG_CATEGORIES.every((c) => !t.tags[c].length);
    for (const c of TAG_CATEGORIES) {
      const want = profile.tags[c];
      if (!want.length) continue;
      const w = DISCOVER_WEIGHTS[c];
      weight += w;
      if (!t.tags[c].length) {
        total += w * 0.3; // neutral-ish when we don't know
        continue;
      }
      // For descriptions, reward containment of the asked-for tags; for references, Jaccard.
      const have = new Set(t.tags[c]);
      const hits = want.filter((x) => have.has(x));
      const overlap = profile.text ? hits.length / want.length : Math.max(jaccard(want, t.tags[c]), hits.length / want.length * 0.8);
      total += w * overlap;
      for (const h of hits.slice(0, 1)) matched.push(PHRASE[c](h));
    }
    if (tagless && TAG_CATEGORIES.some((c) => profile.tags[c].length)) missing.push('vibe tags');

    if (profile.bpm !== undefined) {
      weight += DISCOVER_WEIGHTS.bpm;
      if (t.bpm === null) {
        total += DISCOVER_WEIGHTS.bpm * 0.3;
        missing.push('BPM');
      } else {
        const d = Math.abs(t.bpm - profile.bpm);
        total += DISCOVER_WEIGHTS.bpm * Math.max(0, 1 - Math.max(0, d - 1) / 10);
        if (d <= 0.5) matched.push('same BPM');
        else if (d <= 3) matched.push(`within ${Math.ceil(d)} BPM`);
      }
    }
    if (profile.energy !== undefined) {
      weight += DISCOVER_WEIGHTS.energy;
      if (t.energy === null) {
        total += DISCOVER_WEIGHTS.energy * 0.3;
        missing.push('energy');
      } else {
        const d = Math.abs(t.energy - profile.energy);
        total += DISCOVER_WEIGHTS.energy * Math.max(0, 1 - d / 5);
        if (d === 0) matched.push(`same energy (${t.energy})`);
      }
    }
    if (textWords.length) {
      weight += DISCOVER_WEIGHTS.text;
      const hay = `${t.artist} ${t.title} ${t.version} ${t.genre} ${t.subgenre}`.toLowerCase();
      const hits = textWords.filter((w) => hay.includes(w));
      total += DISCOVER_WEIGHTS.text * (hits.length / textWords.length);
      if (hits.length) matched.unshift(`matches “${hits.join(' ')}”`);
    }

    const score = weight > 0 ? total / weight : 0;
    // Order the explanation: vibe phrases first, then BPM, then genre
    const order = (s: string) => (s.startsWith('matches') ? 0 : /bassline|groove|vocal|mood|instrumental|hook|percussion|shakers|congas|bongos|claps|hats|drums|marimba|tribal|cowbell/.test(s) ? 1 : /BPM/.test(s) ? 2 : 3);
    const sortedMatched = [...matched].sort((a, b) => order(a) - order(b));
    let explanation = sentence(sortedMatched);
    if (!explanation) explanation = 'Loosely related — few shared traits.';
    if (missing.length) explanation += ` Missing ${missing.join(', ')}.`;
    out.push({ track: t, score: Math.round(score * 1000) / 1000, explanation, matched: sortedMatched, missing });
  }
  out.sort((a, b) => b.score - a.score || a.track.artist.localeCompare(b.track.artist) || a.track.id.localeCompare(b.track.id));
  return opts.limit ? out.slice(0, opts.limit) : out;
}

/** Plain artist/title search (no similarity), used by the "Search" mode. */
export function textSearch(query: string, library: Track[]): Track[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return library;
  return library.filter((t) => {
    const hay = `${t.artist} ${t.title} ${t.version}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

export { emptyTags };
