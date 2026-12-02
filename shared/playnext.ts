/** Play Next: rank what to mix in from the current track, given an energy direction. */
import { missingFields } from './normalize';
import { scoreTransition, type Flag, type TransitionResult } from './transition';
import { DEFAULT_MIX_PREFS, type EnergyDirection, type MixPrefs, type Track } from './types';

export interface NextOptions {
  direction: EnergyDirection;
  deckBpm?: number | null;
  prefs?: MixPrefs;
  includePlayed?: boolean;
  limit?: number;
}

export interface NextCandidate {
  track: Track;
  score: number;
  energyFit: number;
  transition: TransitionResult;
  flags: Flag[];
  missing: string[];
  reason: string;
}

export const DIRECTION_LABEL: Record<EnergyDirection, string> = {
  hold: 'Hold Energy',
  build: 'Build Energy',
  cool: 'Cool Down',
};

/** How well an energy change follows the chosen direction (0..1). */
export function energyDirectionFit(delta: number | null, direction: EnergyDirection): number {
  if (delta === null) return 0.5;
  switch (direction) {
    case 'hold':
      return Math.max(0, 1 - Math.abs(delta) / 2.5);
    case 'build':
      if (delta >= 1 && delta <= 2) return 1;
      if (delta === 3) return 0.65;
      if (delta > 3) return 0.3;
      if (delta === 0) return 0.35;
      return 0.05;
    case 'cool':
      if (delta <= -1 && delta >= -2) return 1;
      if (delta === -3) return 0.65;
      if (delta < -3) return 0.3;
      if (delta === 0) return 0.35;
      return 0.05;
  }
}

export const NEXT_WEIGHTS = { transition: 0.66, energy: 0.34 };

export function rankNext(current: Track, library: Track[], opts: NextOptions): NextCandidate[] {
  const prefs = opts.prefs ?? DEFAULT_MIX_PREFS;
  const out: NextCandidate[] = [];
  for (const t of library) {
    if (t.id === current.id) continue;
    if (!opts.includePlayed && t.played) continue;
    const tr = scoreTransition(current, t, { prefs, deckBpm: opts.deckBpm ?? current.bpm });
    const energyFit = energyDirectionFit(tr.energyDelta, opts.direction);
    // Missing data is ranked on what's available but slightly discounted so complete tracks win ties.
    const missing = missingFields(t).filter((m) => m === 'BPM' || m === 'key' || m === 'energy');
    const score = (tr.score * NEXT_WEIGHTS.transition + energyFit * NEXT_WEIGHTS.energy) * (1 - 0.04 * missing.length);
    const flags = [...tr.flags];
    if (tr.energyDelta !== null && energyFit < 0.4) {
      flags.push({ kind: 'energy', text: opts.direction === 'hold' ? 'Changes the energy' : opts.direction === 'build' ? 'Doesn’t build energy' : 'Doesn’t cool down' });
    }
    out.push({ track: t, score: Math.round(score * 1000) / 1000, energyFit, transition: tr, flags, missing, reason: tr.reason });
  }
  out.sort((a, b) => b.score - a.score || a.track.artist.localeCompare(b.track.artist) || a.track.id.localeCompare(b.track.id));
  return opts.limit ? out.slice(0, opts.limit) : out;
}
