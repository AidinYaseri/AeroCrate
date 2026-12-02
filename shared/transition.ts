/**
 * Transition scoring shared by Play Next and Set Builder: key, tempo, vibe and energy.
 */
import { scoreKey, type KeyMatch } from './camelot';
import { effectiveTempo, formatBpmDelta, formatPitch, pitchAdjustPct, scoreTempo } from './tempo';
import { DEFAULT_MIX_PREFS, type MixPrefs, type TagCategory, type Track } from './types';
import { CATEGORY_LABEL, genreFamily, vibeSimilarity } from './vibe';

export type FlagKind = 'tempo' | 'key' | 'missing' | 'energy' | 'vibe';
export interface Flag {
  kind: FlagKind;
  text: string;
}

export interface TransitionResult {
  score: number; // 0..1
  key: KeyMatch;
  /** BPM the incoming track must play at (deck tempo) */
  targetBpm: number | null;
  /** candidate BPM after half/double-time correction */
  effectiveBpm: number | null;
  bpmDelta: number | null;
  pitchPct: number | null;
  tempoScore: number;
  vibeScore: number;
  sharedVibe: TagCategory[];
  energyFrom: number | null;
  energyTo: number | null;
  energyDelta: number | null;
  flags: Flag[];
  /** e.g. "8A → 9A, +1 BPM, similar percussion, energy 6 → 7" */
  reason: string;
}

export const TRANSITION_WEIGHTS = { key: 0.4, tempo: 0.35, vibe: 0.25 };

export interface TransitionOptions {
  prefs?: MixPrefs;
  /** Current deck tempo; defaults to the outgoing track's BPM */
  deckBpm?: number | null;
}

export function scoreTransition(from: Track, to: Track, opts: TransitionOptions = {}): TransitionResult {
  const prefs = opts.prefs ?? DEFAULT_MIX_PREFS;
  const flags: Flag[] = [];
  const key = scoreKey(from.camelot, to.camelot, prefs.keyStrictness, prefs.allowEnergyBoostKeys);
  if (key.relation === 'unknown') flags.push({ kind: 'missing', text: to.camelot ? 'Playing track has no key' : 'Key missing' });
  else if (key.relation === 'clash') flags.push({ kind: 'key', text: `Key clash ${from.camelot} → ${to.camelot}` });
  else if (key.tone === 'warn') flags.push({ kind: 'key', text: `${key.label} (${from.camelot} → ${to.camelot})` });

  const deck = opts.deckBpm ?? from.bpm;
  let tempoScore = 0.5;
  let pitchPct: number | null = null;
  let bpmDelta: number | null = null;
  let effectiveBpm: number | null = null;
  if (to.bpm === null) flags.push({ kind: 'missing', text: 'BPM missing' });
  else if (deck === null || deck === undefined) flags.push({ kind: 'missing', text: 'Playing track has no BPM' });
  else {
    const eff = effectiveTempo(to.bpm, deck);
    effectiveBpm = eff.bpm;
    pitchPct = pitchAdjustPct(eff.bpm, deck);
    bpmDelta = eff.bpm - deck;
    tempoScore = scoreTempo(pitchPct, prefs.tempoTolerancePct);
    if (Math.abs(pitchPct) > prefs.tempoTolerancePct) flags.push({ kind: 'tempo', text: `Large tempo change ${formatPitch(pitchPct)}` });
    if (eff.factor !== 1) flags.push({ kind: 'tempo', text: eff.factor === 2 ? 'Mix in double time' : 'Mix in half time' });
  }

  const vibe = vibeSimilarity(from.tags, to.tags);
  let vibeScore = vibe.score;
  if (from.genre && to.genre) {
    if (from.genre.toLowerCase() === to.genre.toLowerCase()) vibeScore = Math.min(1, vibeScore + 0.1);
    else if (genreFamily(from.genre) !== genreFamily(to.genre)) vibeScore = Math.max(0, vibeScore - 0.15);
  }
  if (vibe.comparable === 0 && (!to.tags || Object.values(to.tags).every((v) => !v.length))) flags.push({ kind: 'missing', text: 'No vibe tags' });
  else if (vibe.comparable > 0 && vibe.shared.length === 0) flags.push({ kind: 'vibe', text: 'Different vibe' });

  const energyDelta = from.energy !== null && to.energy !== null ? to.energy - from.energy : null;
  if (to.energy === null) flags.push({ kind: 'missing', text: 'Energy missing' });
  else if (energyDelta !== null && Math.abs(energyDelta) >= 3) flags.push({ kind: 'energy', text: `Energy jump ${from.energy} → ${to.energy}` });

  const score = key.score * TRANSITION_WEIGHTS.key + tempoScore * TRANSITION_WEIGHTS.tempo + vibeScore * TRANSITION_WEIGHTS.vibe;

  // Reason string
  const parts: string[] = [];
  parts.push(from.camelot && to.camelot ? `${from.camelot} → ${to.camelot}` : 'key unknown');
  if (bpmDelta !== null) parts.push(formatBpmDelta(bpmDelta));
  else parts.push('BPM unknown');
  if (vibe.shared.length) parts.push(`similar ${vibe.shared.slice(0, 2).map((c) => CATEGORY_LABEL[c].toLowerCase()).join(' & ')}`);
  if (from.energy !== null && to.energy !== null) parts.push(`energy ${from.energy} → ${to.energy}`);

  return {
    score: Math.round(score * 1000) / 1000,
    key,
    targetBpm: deck ?? null,
    effectiveBpm,
    bpmDelta,
    pitchPct,
    tempoScore,
    vibeScore: Math.round(vibeScore * 1000) / 1000,
    sharedVibe: vibe.shared,
    energyFrom: from.energy,
    energyTo: to.energy,
    energyDelta,
    flags,
    reason: parts.join(', '),
  };
}

/** Transitions below this score are flagged as weak in Set Builder. */
export const WEAK_TRANSITION = 0.58;

export function transitionGrade(score: number): { label: string; tone: 'good' | 'ok' | 'warn' | 'bad'; icon: string } {
  if (score >= 0.8) return { label: 'Smooth', tone: 'good', icon: '●' };
  if (score >= 0.68) return { label: 'Workable', tone: 'ok', icon: '◐' };
  if (score >= WEAK_TRANSITION) return { label: 'Tricky', tone: 'warn', icon: '◔' };
  return { label: 'Weak', tone: 'bad', icon: '○' };
}
