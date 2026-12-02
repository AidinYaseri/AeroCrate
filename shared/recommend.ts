/**
 * Recommend: "what should I play after this?"
 * Combines three signals, all explainable:
 *  1. Mixability — the shared Play Next score (Camelot key, BPM/pitch, vibe, energy direction).
 *  2. Other people's listening — Last.fm "similar tracks" / "similar artists" for the playing track
 *     (built from what millions of listeners play together).
 *  3. Your own feedback — thumbs up / down you gave a transition before.
 */
import { matchKey } from './normalize';
import { rankNext, type NextCandidate, type NextOptions } from './playnext';
import type { TransitionResult } from './transition';
import type { Track } from './types';

export type ReasonTone = 'good' | 'warn' | 'bad' | 'crowd';
/** How a "why this track" line reads: a plus, a caution (unknown, less compatible, over tolerance), a minus, or crowd data. */
export function reasonTone(reason: string, tr: TransitionResult): ReasonTone {
  if (/listeners|similar to|Same artist/.test(reason)) return 'crowd';
  if (/disliked/.test(reason)) return 'bad';
  if (reason === 'Key unknown' || reason === 'BPM unknown') return 'warn';
  if (tr.key.relation !== 'unknown' && reason.endsWith(`: ${tr.key.label.toLowerCase()}`)) return tr.key.tone === 'bad' ? 'bad' : tr.key.tone === 'warn' ? 'warn' : 'good';
  if (/% pitch to match$/.test(reason)) return tr.flags.some((f) => f.kind === 'tempo' && f.text.startsWith('Large')) ? 'warn' : 'good';
  if (/^Energy \d+ → \d+$/.test(reason)) return tr.flags.some((f) => f.kind === 'energy') ? 'warn' : 'good';
  return 'good';
}
const TONE_ICON: Record<ReasonTone, string> = { good: '✓', warn: '!', bad: '✕', crowd: '♫' };
export const reasonIcon = (tone: ReasonTone) => TONE_ICON[tone];

export interface CrowdTrack {
  artist: string;
  title: string;
  /** 0..1 similarity from the crowd source */
  match: number;
  url?: string;
  imageUrl?: string;
}

export interface CrowdArtist {
  name: string;
  match: number;
  url?: string;
}

export interface CrowdData {
  source: string; // e.g. "Last.fm"
  sourceUrl?: string; // page for the playing track
  similarTracks: CrowdTrack[];
  similarArtists: CrowdArtist[];
}

/** pairKey -> +1 (liked) or -1 (disliked) */
export type Feedback = Record<string, number>;

export interface Recommendation extends NextCandidate {
  /** final score 0..1 */
  total: number;
  mixScore: number;
  crowdScore: number | null;
  crowdReason: string | null;
  feedback: number;
  reasons: string[];
}

export interface RecommendResult {
  picks: Recommendation[];
  /** Crowd favourites that aren't in your library (save them to the wishlist) */
  notOwned: CrowdTrack[];
  usedCrowd: boolean;
}

export const RECOMMEND_WEIGHTS = { mix: 0.6, crowd: 0.4, like: 0.12, dislike: 0.35 };

/** Identity of a recording ignoring version (crowd sources rarely list mix names). */
export function looseKey(artist: string, title: string): string {
  const [a, t] = matchKey({ artist, title, version: '' }).split('|');
  return `${a}|${t}`;
}

const firstArtist = (artist: string) => matchKey({ artist, title: 'x', version: '' }).split('|')[0];

export function pairKey(from: Pick<Track, 'artist' | 'title' | 'version'>, to: Pick<Track, 'artist' | 'title' | 'version'>): string {
  return `${matchKey(from)}>${matchKey(to)}`;
}

export function recommend(current: Track, library: Track[], opts: NextOptions & { crowd?: CrowdData | null; feedback?: Feedback; limit?: number }): RecommendResult {
  const ranked = rankNext(current, library, { ...opts, limit: undefined });
  const crowd = opts.crowd;
  const trackMatch = new Map<string, CrowdTrack>();
  const artistMatch = new Map<string, CrowdArtist>();
  for (const t of crowd?.similarTracks ?? []) {
    const k = looseKey(t.artist, t.title);
    const prev = trackMatch.get(k);
    if (!prev || prev.match < t.match) trackMatch.set(k, t);
  }
  for (const a of crowd?.similarArtists ?? []) artistMatch.set(firstArtist(a.name), a);
  const usedCrowd = !!crowd && (trackMatch.size > 0 || artistMatch.size > 0);
  const currentArtist = firstArtist(current.artist);

  const picks: Recommendation[] = ranked.map((c) => {
    const t = c.track;
    let crowdScore: number | null = null;
    let crowdReason: string | null = null;
    if (usedCrowd) {
      const tm = trackMatch.get(looseKey(t.artist, t.title));
      const am = artistMatch.get(firstArtist(t.artist));
      const sameArtist = firstArtist(t.artist) === currentArtist;
      const fromTrack = tm ? 0.35 + 0.65 * Math.min(1, tm.match) : 0;
      const fromArtist = am ? 0.55 * Math.min(1, am.match) : sameArtist ? 0.4 : 0;
      crowdScore = Math.max(fromTrack, fromArtist);
      if (tm) crowdReason = `${crowd!.source} listeners of “${current.title}” also play this (${Math.round(tm.match * 100)}% match)`;
      else if (am) crowdReason = `${crowd!.source}: ${t.artist.split(',')[0]} is similar to ${current.artist.split(',')[0]} (${Math.round(am.match * 100)}%)`;
      else if (sameArtist) crowdReason = 'Same artist';
    }
    const fb = opts.feedback?.[pairKey(current, t)] ?? 0;
    const mixScore = c.score;
    // Other listeners' taste only counts when the transition is actually mixable:
    // full weight within the tempo tolerance, half up to twice that, none beyond;
    // reduced when BPM/key are unknown or the keys clash.
    const tol = opts.prefs?.tempoTolerancePct ?? 4;
    const tr0 = c.transition;
    let gate = 1;
    if (tr0.pitchPct === null) gate *= 0.5;
    else {
      const a = Math.abs(tr0.pitchPct);
      gate *= a <= tol ? 1 : a <= tol * 2 ? 0.5 : 0;
    }
    if (tr0.key.relation === 'unknown') gate *= 0.7;
    else if (tr0.key.relation === 'clash') gate *= 0.4;
    if (crowdReason && gate === 0) crowdReason += ', but the tempo is too far apart to mix';
    let total = usedCrowd ? RECOMMEND_WEIGHTS.mix * mixScore + RECOMMEND_WEIGHTS.crowd * (crowdScore ?? 0) * gate : mixScore;
    if (fb > 0) total += RECOMMEND_WEIGHTS.like;
    if (fb < 0) total -= RECOMMEND_WEIGHTS.dislike;
    total = Math.max(0, Math.min(1, total));

    const reasons: string[] = [];
    const tr = c.transition;
    reasons.push(tr.key.relation === 'unknown' ? 'Key unknown' : `${current.camelot} → ${t.camelot}: ${tr.key.label.toLowerCase()}`);
    if (tr.bpmDelta !== null && tr.pitchPct !== null) reasons.push(`${t.bpm} BPM, ${tr.pitchPct >= 0 ? '+' : '−'}${Math.abs(Math.round(tr.pitchPct * 10) / 10)}% pitch to match`);
    else reasons.push('BPM unknown');
    if (crowdReason) reasons.push(crowdReason);
    if (tr.sharedVibe.length) reasons.push(`Similar ${tr.sharedVibe.slice(0, 2).join(' and ')}`);
    if (tr.energyFrom !== null && tr.energyTo !== null) reasons.push(`Energy ${tr.energyFrom} → ${tr.energyTo}`);
    if (fb > 0) reasons.push('You liked this transition before');
    if (fb < 0) reasons.push('You disliked this transition before');
    return { ...c, total: Math.round(total * 1000) / 1000, mixScore, crowdScore, crowdReason, feedback: fb, reasons };
  });
  picks.sort((a, b) => b.total - a.total || b.mixScore - a.mixScore || a.track.id.localeCompare(b.track.id));

  const owned = new Set(library.map((t) => looseKey(t.artist, t.title)));
  const notOwned = [...trackMatch.values()].filter((t) => !owned.has(looseKey(t.artist, t.title))).sort((a, b) => b.match - a.match).slice(0, 8);
  return { picks: opts.limit ? picks.slice(0, opts.limit) : picks, notOwned, usedCrowd };
}
