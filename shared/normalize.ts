/** Build complete Track objects from partial input, with provenance labels. */
import { normalizeKey } from './camelot';
import { parseDuration } from './tempo';
import { emptyTags, TAG_CATEGORIES, type ProvField, type Provenance, type Track, type TrackSource, type VibeTags } from './types';
import { normalizeTags, tagCount } from './vibe';

export interface TrackInput {
  id?: string;
  artist?: string;
  title?: string;
  version?: string;
  isRemix?: boolean;
  bpm?: number | string | null;
  key?: string | null;
  genre?: string;
  subgenre?: string;
  tags?: Partial<VibeTags>;
  energy?: number | string | null;
  duration?: number | string | null;
  artworkUrl?: string;
  externalUrl?: string;
  filePath?: string;
  played?: boolean;
  crates?: string[];
}

const ORIGINAL_RE = /^(original|extended|club|radio|instrumental|album|main|vocal|dub)(\s+(mix|edit|version|cut))?$|^(mix|version)$/i;
const REMIX_RE = /remix|rework|bootleg|re-?edit|refix|flip|\bvip\b|\bedit\b|rmx|remake/i;

/** True when the version string marks a remix/edit rather than the original. */
export function detectRemix(version: string): boolean {
  const v = version.trim();
  if (!v) return false;
  if (ORIGINAL_RE.test(v)) return false;
  return REMIX_RE.test(v);
}

/** Split "Title (Someone Remix)" into title + version when no separate version is given. */
export function splitTitleVersion(title: string): { title: string; version: string } {
  const m = /^(.*?)\s*[([]([^()[\]]+)[)\]]\s*$/.exec(title.trim());
  if (m && /mix|edit|remix|version|dub|rework|bootleg|vip|refix/i.test(m[2])) return { title: m[1].trim(), version: m[2].trim() };
  return { title: title.trim(), version: '' };
}

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(',', '.').trim());
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Deterministic energy estimate (1-10) from BPM, genre and mood tags. */
export function estimateEnergy(bpm: number | null, genre: string, tags: VibeTags): number | null {
  if (bpm === null && !genre && tagCount(tags) === 0) return null;
  let e = 5.5;
  if (bpm !== null) {
    const b = bpm < 90 ? bpm * 2 : bpm;
    e = 5.5 + (b - 124) * 0.35;
  }
  const g = genre.toLowerCase();
  if (/tropical|deep|chill|downtempo/.test(g)) e -= 1;
  if (/tech|techno|peak/.test(g)) e += 0.5;
  const all = TAG_CATEGORIES.flatMap((c) => tags[c]);
  const adj: Record<string, number> = { 'peak-time': 1.5, euphoric: 1, driving: 1, chunky: 0.5, 'late-night': 0.3, chill: -1.5, 'laid-back': -1, warm: -0.5, sunny: -0.3, deep: -0.5 };
  for (const t of all) e += adj[t] ?? 0;
  return Math.max(1, Math.min(10, Math.round(e)));
}

/** Names live on one line: line breaks, tabs and runs of spaces become one space (CSV cells can hold Alt+Enter breaks). */
export const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
const TEXT_FIELDS = ['artist', 'title', 'version', 'genre', 'subgenre'] as const;

let counter = 0;
export function newId(prefix = 't'): string {
  counter = (counter + 1) % 1e6;
  return `${prefix}_${Date.now().toString(36)}${counter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * Create a Track from loose input. Values present in the input are labeled
 * `given` ('imported' for files, 'user' for manual entry); absent ones are 'missing'
 * unless we can estimate them (energy).
 */
export function buildTrack(input: TrackInput, source: TrackSource, now = new Date().toISOString()): Track {
  const given: Provenance = source === 'manual' ? 'user' : 'imported';
  const prov: Partial<Record<ProvField, Provenance>> = {};
  const mark = (f: ProvField, present: boolean) => (prov[f] = present ? given : 'missing');

  let title = oneLine(input.title ?? '');
  let version = oneLine(input.version ?? '');
  if (!version && title) {
    const split = splitTitleVersion(title);
    title = split.title;
    version = split.version;
  }
  const artist = oneLine(input.artist ?? '');
  mark('artist', !!artist);
  mark('title', !!title);
  mark('version', !!version);

  const bpm = num(input.bpm);
  mark('bpm', bpm !== null);

  const keyRaw = (input.key ?? '').toString().trim();
  const camelot = normalizeKey(keyRaw);
  mark('key', camelot !== null);

  const genre = oneLine(input.genre ?? '');
  mark('genre', !!genre);

  const tags = normalizeTags(input.tags ?? emptyTags());
  mark('tags', tagCount(tags) > 0);

  let energy = num(input.energy);
  if (energy !== null) energy = Math.max(1, Math.min(10, Math.round(energy)));
  if (energy !== null) prov.energy = given;
  else {
    energy = estimateEnergy(bpm, genre, tags);
    prov.energy = energy === null ? 'missing' : 'estimated';
  }

  const durationSec = parseDuration(input.duration ?? null);
  mark('duration', durationSec !== null);

  return {
    id: input.id ?? newId(),
    artist,
    title,
    version,
    isRemix: input.isRemix ?? detectRemix(version),
    bpm: bpm === null ? null : Math.round(bpm * 100) / 100,
    keyRaw,
    camelot,
    genre,
    subgenre: oneLine(input.subgenre ?? ''),
    tags,
    energy,
    durationSec,
    artworkUrl: (input.artworkUrl ?? '').trim(),
    externalUrl: (input.externalUrl ?? '').trim(),
    filePath: (input.filePath ?? '').trim(),
    source,
    prov,
    played: !!input.played,
    crates: (input.crates ?? []).map((c) => c.trim()).filter(Boolean),
    createdAt: now,
  };
}

/** Apply a user edit; every changed field becomes 'user'. Re-normalizes key and remix flag. */
export function applyEdit(track: Track, edit: Partial<Track>): Track {
  const patch: Partial<Track> = { ...edit };
  for (const k of TEXT_FIELDS) if (typeof patch[k] === 'string') patch[k] = oneLine(patch[k]);
  const next: Track = { ...track, ...patch, prov: { ...track.prov } };
  const p = next.prov;
  const changed = (k: keyof Track) => k in patch && JSON.stringify(patch[k]) !== JSON.stringify(track[k]);
  if (changed('artist')) p.artist = next.artist ? 'user' : 'missing';
  if (changed('title')) p.title = next.title ? 'user' : 'missing';
  if (changed('version')) {
    p.version = next.version ? 'user' : 'missing';
    if (!('isRemix' in patch)) next.isRemix = detectRemix(next.version);
  }
  if (changed('bpm')) p.bpm = next.bpm ? 'user' : 'missing';
  if (changed('keyRaw')) {
    next.camelot = normalizeKey(next.keyRaw);
    p.key = next.camelot ? 'user' : 'missing';
  }
  if (changed('genre')) p.genre = next.genre ? 'user' : 'missing';
  if (changed('energy')) p.energy = next.energy ? 'user' : 'missing';
  if (changed('durationSec')) p.duration = next.durationSec ? 'user' : 'missing';
  if (changed('tags')) {
    next.tags = normalizeTags(next.tags);
    p.tags = tagCount(next.tags) ? 'user' : 'missing';
  }
  return next;
}

/** Plain list of what a track is missing, for flags. */
export function missingFields(t: Track): string[] {
  const out: string[] = [];
  if (t.bpm === null) out.push('BPM');
  if (t.camelot === null) out.push('key');
  if (t.energy === null) out.push('energy');
  if (!t.genre) out.push('genre');
  if (t.durationSec === null) out.push('duration');
  if (tagCount(t.tags) === 0) out.push('vibe tags');
  return out;
}

export function displayName(t: Pick<Track, 'artist' | 'title' | 'version'>): string {
  return `${t.artist || 'Unknown artist'} – ${t.title || 'Untitled'}${t.version ? ` (${t.version})` : ''}`;
}

/**
 * Loose identity for matching the same recording across sources
 * (e.g. Spotify "A, B – Song - Extended Mix" vs Rekordbox "A & B – Song (Extended Mix)").
 * Uses the first artist, the title without featuring credits, and the version
 * ("Original Mix" counts as no version).
 */
export function matchKey(t: Pick<Track, 'artist' | 'title' | 'version'>): string {
  const clean = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '');
  const firstArtist = t.artist.toLowerCase().split(/,|&|\s+x\s+|\s+feat\.?\s+|\s+ft\.?\s+|\s+featuring\s+|\s+and\s+|\s+vs\.?\s+/)[0];
  const title = t.title.toLowerCase().replace(/[([](feat|ft|featuring)\.?[^)\]]*[)\]]/g, '').replace(/\s+(feat|ft)\.?\s.*$/, '');
  let version = t.version.toLowerCase().trim();
  if (/^(original( mix)?|main( mix)?)?$/.test(version)) version = '';
  const a = clean(firstArtist);
  const ti = clean(title);
  // Names in non-Latin scripts clean to nothing; fall back to the raw lowercase text for those parts
  return `${a || t.artist.toLowerCase().trim()}|${ti || t.title.toLowerCase().trim()}|${clean(version)}`;
}

/**
 * Fill fields that are missing (or only estimated) on an existing track from a newly imported copy.
 * Never overwrites values that were imported or edited. Returns null when nothing changed.
 */
export function fillMissing(cur: Track, incoming: Track): Track | null {
  const next: Track = { ...cur, prov: { ...cur.prov }, tags: { ...cur.tags } };
  let changed = false;
  if (cur.bpm === null && incoming.bpm !== null) {
    next.bpm = incoming.bpm;
    next.prov.bpm = 'imported';
    changed = true;
  }
  if (cur.camelot === null && incoming.camelot !== null) {
    next.camelot = incoming.camelot;
    next.keyRaw = incoming.keyRaw;
    next.prov.key = 'imported';
    changed = true;
  }
  if (!cur.genre && incoming.genre) {
    next.genre = incoming.genre;
    next.prov.genre = 'imported';
    changed = true;
  }
  if (!cur.subgenre && incoming.subgenre) {
    next.subgenre = incoming.subgenre;
    changed = true;
  }
  if (cur.durationSec === null && incoming.durationSec !== null) {
    next.durationSec = incoming.durationSec;
    next.prov.duration = 'imported';
    changed = true;
  }
  const curEnergyWeak = cur.energy === null || cur.prov.energy === 'missing' || cur.prov.energy === 'estimated';
  const incomingEnergyReal = incoming.energy !== null && (incoming.prov.energy === 'imported' || incoming.prov.energy === 'user');
  if (curEnergyWeak && incomingEnergyReal) {
    next.energy = incoming.energy;
    next.prov.energy = 'imported';
    changed = true;
  }
  if (tagCount(cur.tags) === 0 && tagCount(incoming.tags) > 0) {
    next.tags = incoming.tags;
    next.prov.tags = 'imported';
    changed = true;
  }
  const newCrates = incoming.crates.filter((c) => !cur.crates.includes(c));
  if (newCrates.length) {
    next.crates = [...cur.crates, ...newCrates];
    changed = true;
  }
  if (!cur.filePath && incoming.filePath) {
    next.filePath = incoming.filePath;
    changed = true;
  }
  if (!cur.externalUrl && incoming.externalUrl) {
    next.externalUrl = incoming.externalUrl;
    changed = true;
  }
  if (!cur.artworkUrl && incoming.artworkUrl) {
    next.artworkUrl = incoming.artworkUrl;
    changed = true;
  }
  // When BPM or genre arrive and energy was never rated, refresh the estimate
  if (changed && next.prov.energy !== 'imported' && next.prov.energy !== 'user') {
    const est = estimateEnergy(next.bpm, next.genre, next.tags);
    if (est !== null) {
      next.energy = est;
      next.prov.energy = 'estimated';
    }
  }
  return changed ? next : null;
}
