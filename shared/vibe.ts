/** Vibe-tag vocabulary, free-text description parsing and tag similarity. */
import { TAG_CATEGORIES, emptyTags, type TagCategory, type VibeTags } from './types';

/** Suggested tags per category. The app accepts any tag; these power autocomplete and text parsing. */
export const VOCABULARY: Record<TagCategory, string[]> = {
  groove: ['funky', 'rolling', 'bouncy', 'swung', 'driving', 'groovy', 'hypnotic', 'laid-back', 'shuffling', 'chunky', 'disco', 'jackin'],
  vocals: ['instrumental', 'sparse vocals', 'vocal hook', 'chopped vocals', 'spoken word', 'full vocal', 'diva vocal', 'male vocal', 'female vocal'],
  percussion: ['shakers', 'congas', 'bongos', 'claps', 'crisp hats', 'tribal', 'steel drums', 'minimal', 'marimba', 'open hats', 'cowbell'],
  bassline: ['rolling', 'funky', 'rubbery', 'sub', 'walking', 'plucky', 'wobbly', 'deep', 'slap', 'acid'],
  mood: ['late-night', 'sunny', 'euphoric', 'dark', 'uplifting', 'sexy', 'warm', 'cheeky', 'chill', 'peak-time', 'beachy', 'nostalgic'],
};

export const CATEGORY_LABEL: Record<TagCategory, string> = {
  groove: 'Groove',
  vocals: 'Vocals',
  percussion: 'Percussion',
  bassline: 'Bassline',
  mood: 'Mood',
};

export const KNOWN_GENRES = [
  'tech house', 'funky house', 'tropical house', 'deep house', 'afro house', 'disco house', 'nu disco',
  'progressive house', 'minimal', 'techno', 'melodic techno', 'house', 'garage', 'uk garage', 'drum and bass',
  'jackin house', 'soulful house', 'electro', 'indie dance', 'latin house',
];

/** Genre families so "tech house" and "house" are partially related. */
export function genreFamily(genre: string): string {
  const g = genre.toLowerCase();
  if (/techno/.test(g)) return 'techno';
  if (/house|garage|disco/.test(g)) return 'house';
  if (/drum|dnb|jungle/.test(g)) return 'dnb';
  return g;
}

export function normTag(t: string): string {
  return t.trim().toLowerCase().replace(/\s+/g, ' ').replace(/^late night$/, 'late-night').replace(/^laid back$/, 'laid-back').replace(/^peak time$/, 'peak-time');
}

export function normalizeTags(t: Partial<VibeTags> | undefined): VibeTags {
  const out = emptyTags();
  if (!t) return out;
  for (const c of TAG_CATEGORIES) {
    const vals = (t[c] ?? []).map(normTag).filter(Boolean);
    out[c] = Array.from(new Set(vals));
  }
  return out;
}

export function tagCount(t: VibeTags): number {
  return TAG_CATEGORIES.reduce((n, c) => n + t[c].length, 0);
}

/** Overlap of b's tags with a's tags for one category: |A∩B| / |A∪B|. */
export function jaccard(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const sa = new Set(a);
  let inter = 0;
  for (const x of b) if (sa.has(x)) inter++;
  return inter / (a.length + b.length - inter);
}

/**
 * Vibe continuity between two tracks. Only categories where both tracks have tags count.
 * Returns score 0..1 (0.5 when nothing is comparable) and the categories that overlap.
 */
export function vibeSimilarity(a: VibeTags, b: VibeTags): { score: number; shared: TagCategory[]; comparable: number } {
  let sum = 0;
  let n = 0;
  const shared: TagCategory[] = [];
  for (const c of TAG_CATEGORIES) {
    if (!a[c].length || !b[c].length) continue;
    const j = jaccard(a[c], b[c]);
    sum += j;
    n++;
    if (j > 0) shared.push(c);
  }
  if (!n) return { score: 0.5, shared, comparable: 0 };
  // soften: any overlap in a category is meaningful
  return { score: Math.min(1, 0.15 + (sum / n) * 1.1), shared, comparable: n };
}

export interface ParsedDescription {
  genre?: string;
  tags: VibeTags;
  bpm?: number;
  energy?: number;
  /** words that matched nothing - used for artist/title text search */
  leftover: string[];
  /** human readable summary of what was understood */
  understood: string[];
}

const SYNONYMS: Array<[RegExp, TagCategory, string]> = [
  [/\b(no vocals?|instrumental|dub)\b/, 'vocals', 'instrumental'],
  [/\bsparse vocals?|minimal vocals?|light vocals?\b/, 'vocals', 'sparse vocals'],
  [/\bvocal hooks?|hooky vocals?|catchy vocals?|sing-?along\b/, 'vocals', 'vocal hook'],
  [/\bchopped vocals?|vocal chops?\b/, 'vocals', 'chopped vocals'],
  [/\bspoken( word)?\b/, 'vocals', 'spoken word'],
  [/\bdiva\b/, 'vocals', 'diva vocal'],
  [/\bfull vocals?|vocal (track|song)\b/, 'vocals', 'full vocal'],
  [/\bfemale vocals?\b/, 'vocals', 'female vocal'],
  [/\bmale vocals?\b/, 'vocals', 'male vocal'],
  [/\blate[- ]night|after[- ]hours|2am|3am\b/, 'mood', 'late-night'],
  [/\bpeak[- ]time|banger|peak\b/, 'mood', 'peak-time'],
  [/\bsunny|sunset|daytime|summer(y)?\b/, 'mood', 'sunny'],
  [/\bbeach(y)?|island|caribbean\b/, 'mood', 'beachy'],
  [/\bchill(ed|y)?|mellow|relaxed\b/, 'mood', 'chill'],
  [/\bdark|moody\b/, 'mood', 'dark'],
  [/\beuphoric|hands in the air\b/, 'mood', 'euphoric'],
  [/\bsexy|sultry\b/, 'mood', 'sexy'],
  [/\bcheeky|playful|fun\b/, 'mood', 'cheeky'],
  [/\bwarm\b/, 'mood', 'warm'],
  [/\buplifting\b/, 'mood', 'uplifting'],
  [/\bnostalgic|throwback|retro\b/, 'mood', 'nostalgic'],
  [/\bsteel ?drums?|steelpan\b/, 'percussion', 'steel drums'],
  [/\bcongas?\b/, 'percussion', 'congas'],
  [/\bbongos?\b/, 'percussion', 'bongos'],
  [/\bshakers?\b/, 'percussion', 'shakers'],
  [/\bclaps?\b/, 'percussion', 'claps'],
  [/\bmarimbas?\b/, 'percussion', 'marimba'],
  [/\btribal\b/, 'percussion', 'tribal'],
  [/\bcowbells?\b/, 'percussion', 'cowbell'],
  [/\b(crisp|tight) hats|hi-?hats\b/, 'percussion', 'crisp hats'],
  [/\bopen hats\b/, 'percussion', 'open hats'],
];

const BASS_WORDS = /\b([a-z-]+)\s+(?:bass ?line|bassline|bass)\b/g;
const ENERGY_WORDS: Array<[RegExp, number]> = [
  [/\bhigh[- ]energy|peak[- ]time|banger|big room\b/, 8],
  [/\blow[- ]energy|chill|warm[- ]?up|opener\b/, 4],
  [/\bmid[- ]energy|steady\b/, 6],
];

/**
 * Turn a description like "funky tech house with a rolling bassline, a vocal hook,
 * and a late-night feel" into structured search terms.
 */
export function parseDescription(text: string, extraGenres: string[] = []): ParsedDescription {
  let s = ` ${text.toLowerCase().replace(/[.,;!]/g, ' ')} `;
  const tags = emptyTags();
  const understood: string[] = [];
  const out: ParsedDescription = { tags, leftover: [], understood };

  const bpm = /\b(\d{2,3})\s*bpm\b/.exec(s);
  if (bpm) {
    out.bpm = Number(bpm[1]);
    understood.push(`${out.bpm} BPM`);
    s = s.replace(bpm[0], ' ');
  }
  const energyNum = /\benergy\s*(\d{1,2})\b/.exec(s);
  if (energyNum) {
    out.energy = Math.min(10, Math.max(1, Number(energyNum[1])));
    s = s.replace(energyNum[0], ' ');
  }

  const genres = Array.from(new Set([...extraGenres.map((g) => g.toLowerCase()), ...KNOWN_GENRES])).sort((a, b) => b.length - a.length);
  for (const g of genres) {
    if (g && s.includes(` ${g} `)) {
      out.genre = g;
      understood.push(g);
      s = s.replace(` ${g} `, ' ');
      break;
    }
  }

  // "<adjective> bassline"
  for (const m of s.matchAll(BASS_WORDS)) {
    const adj = normTag(m[1]);
    if (['a', 'the', 'with', 'and', 'big'].includes(adj)) continue;
    tags.bassline.push(adj);
    understood.push(`${adj} bassline`);
  }
  s = s.replace(BASS_WORDS, ' ');

  for (const [re, cat, val] of SYNONYMS) {
    if (re.test(s)) {
      if (!tags[cat].includes(val)) {
        tags[cat].push(val);
        understood.push(cat === 'mood' ? `${val} mood` : val);
      }
      s = s.replace(re, ' ');
    }
  }
  if (out.energy === undefined) {
    for (const [re, e] of ENERGY_WORDS) if (re.test(text.toLowerCase())) { out.energy = e; break; }
  }

  // remaining single words that are groove vocabulary
  const words = s.split(/\s+/).filter(Boolean);
  const stop = new Set(['a', 'an', 'the', 'with', 'and', 'feel', 'vibe', 'vibes', 'track', 'tracks', 'some', 'of', 'that', 'has', 'like', 'sound', 'sounding', 'in', 'to', 'for', 'something', 'kind', 'bit', 'lots', 'more', 'similar', 'groove', 'energy', 'music', 'tune', 'tunes', 'song', 'songs', 'really', 'very', 'but', 'not', 'house', 'mix']);
  for (const w of words) {
    const t = normTag(w);
    if (VOCABULARY.groove.includes(t)) {
      if (!tags.groove.includes(t)) {
        tags.groove.push(t);
        understood.push(`${t} groove`);
      }
    } else if (VOCABULARY.mood.includes(t)) {
      if (!tags.mood.includes(t)) {
        tags.mood.push(t);
        understood.push(`${t} mood`);
      }
    } else if (!stop.has(t) && t.length > 2) {
      out.leftover.push(t);
    }
  }
  return out;
}
