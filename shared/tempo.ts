/** Tempo maths shared by Play Next and Set Builder. */

/** Pitch adjustment (%) needed to play a `trackBpm` track at `targetBpm`. 126 -> 128 = +1.59%. */
export function pitchAdjustPct(trackBpm: number, targetBpm: number): number {
  if (!trackBpm || !targetBpm) return 0;
  return (targetBpm / trackBpm - 1) * 100;
}

/** "+1.6%", "-0.8%", "±0.0%" */
export function formatPitch(pct: number): string {
  const r = Math.round(pct * 10) / 10;
  if (r === 0) return '±0.0%';
  return `${r > 0 ? '+' : '−'}${Math.abs(r).toFixed(1)}%`;
}

export function formatBpmDelta(d: number): string {
  const r = Math.round(d * 10) / 10;
  if (r === 0) return '±0 BPM';
  const v = Number.isInteger(r) ? Math.abs(r).toFixed(0) : Math.abs(r).toFixed(1);
  return `${r > 0 ? '+' : '−'}${v} BPM`;
}

/**
 * Compare a candidate with the current deck tempo, allowing half/double-time matches
 * (e.g. a 64 BPM track against a 128 BPM deck).
 */
export function effectiveTempo(candidateBpm: number, deckBpm: number): { bpm: number; factor: 1 | 0.5 | 2 } {
  const options: Array<{ bpm: number; factor: 1 | 0.5 | 2 }> = [
    { bpm: candidateBpm, factor: 1 },
    { bpm: candidateBpm * 2, factor: 2 },
    { bpm: candidateBpm / 2, factor: 0.5 },
  ];
  let best = options[0];
  for (const o of options) if (Math.abs(o.bpm - deckBpm) < Math.abs(best.bpm - deckBpm) - 0.0001) best = o;
  // only use half/double when it is a clear improvement
  if (best.factor !== 1 && Math.abs(pitchAdjustPct(best.bpm, deckBpm)) > 8) best = options[0];
  return best;
}

/**
 * 1 when no pitch change is needed, falling linearly to 0 at 2.5x the tolerance.
 * Inside the tolerance the score stays above ~0.6.
 */
export function scoreTempo(pitchPct: number, tolerancePct = 4): number {
  const a = Math.abs(pitchPct);
  const zeroAt = tolerancePct * 2.5;
  if (a >= zeroAt) return 0;
  return Math.round((1 - a / zeroAt) * 1000) / 1000;
}

/** mm:ss or h:mm:ss */
export function formatTime(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** Parse "6:12", "1:02:03", "372" (seconds), "372000" ms-ish values are left to callers. */
export function parseDuration(v: string | number | null | undefined): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? Math.round(v) : null;
  const s = v.trim();
  if (!s) return null;
  if (/^\d+(\.\d+)?$/.test(s)) {
    const n = Number(s);
    return n > 0 ? Math.round(n) : null;
  }
  const parts = s.split(':').map(Number);
  if (parts.some((p) => !Number.isFinite(p))) return null;
  let total = 0;
  for (const p of parts) total = total * 60 + p;
  return total > 0 ? Math.round(total) : null;
}
