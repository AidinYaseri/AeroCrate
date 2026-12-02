/**
 * Set Builder: target energy curves, running-order generation (beam search with
 * look-ahead), evaluation of an order (timing + transitions) and replacement options.
 */
import { csvCell } from './exporters';
import { formatTime } from './tempo';
import { scoreTransition, WEAK_TRANSITION, type TransitionResult } from './transition';
import { DEFAULT_MIX_PREFS, type CurvePreset, type MixPrefs, type SetConfig, type SetSlot, type Track } from './types';

export const CURVE_LABEL: Record<CurvePreset, string> = {
  warmup: 'Warm-Up',
  steady: 'Steady Groove',
  peak: 'Build to Peak',
  custom: 'Custom',
};

export const DEFAULT_SET_CONFIG: SetConfig = {
  name: 'Untitled set',
  targetMinutes: 60,
  tempoMin: 120,
  tempoMax: 130,
  startBpm: null,
  curve: 'peak',
  customPoints: [4, 6, 7, 9, 6],
  defaultPlaySec: 0,
  defaultOverlapSec: 45,
  poolIds: [],
  crate: '',
};

/** Fallback length for tracks with no duration. */
export const ASSUMED_DURATION = 360;

/** Allowed ranges for the Set Builder inputs (bigger targets make generation hang). */
export const TARGET_MINUTES = { min: 5, max: 600 } as const;
export const OVERLAP_SEC = { min: 0, max: 180 } as const;
const clamp = (v: number, lo: number, hi: number, fallback: number) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback);
export const clampTargetMinutes = (v: number) => clamp(v, TARGET_MINUTES.min, TARGET_MINUTES.max, DEFAULT_SET_CONFIG.targetMinutes);
export const clampOverlapSec = (v: number) => clamp(v, OVERLAP_SEC.min, OVERLAP_SEC.max, DEFAULT_SET_CONFIG.defaultOverlapSec);

/** True when "BPM from" is higher than "BPM to". */
export const tempoReversed = (cfg: SetConfig) => cfg.tempoMin > cfg.tempoMax;

/**
 * The config with values in range: target length and overlap clamped, and a reversed
 * BPM range (from > to, e.g. while typing) read the right way round.
 */
export function saneConfig(cfg: SetConfig): SetConfig {
  const lo = Math.min(cfg.tempoMin, cfg.tempoMax);
  const hi = Math.max(cfg.tempoMin, cfg.tempoMax);
  return { ...cfg, targetMinutes: clampTargetMinutes(cfg.targetMinutes), defaultOverlapSec: clampOverlapSec(cfg.defaultOverlapSec), tempoMin: lo, tempoMax: hi };
}

function interp(points: Array<[number, number]>, t: number): number {
  if (t <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    const [t1, v1] = points[i];
    const [t0, v0] = points[i - 1];
    if (t <= t1) {
      const u = (t - t0) / (t1 - t0);
      const s = u * u * (3 - 2 * u); // smooth
      return v0 + (v1 - v0) * s;
    }
  }
  return points[points.length - 1][1];
}

/** Target energy (1-10) at position t in [0,1]. */
export function targetEnergy(preset: CurvePreset, t: number, custom: number[] = DEFAULT_SET_CONFIG.customPoints): number {
  switch (preset) {
    case 'warmup':
      return interp([[0, 3], [0.5, 4.5], [1, 6]], t);
    case 'steady':
      return 6 + 0.5 * Math.sin(t * Math.PI * 3);
    case 'peak':
      // warm-up, build, peak, cooldown
      return interp([[0, 4], [0.2, 5], [0.55, 7.5], [0.78, 9], [0.9, 8], [1, 6.5]], t);
    case 'custom': {
      const pts = custom.length >= 2 ? custom : DEFAULT_SET_CONFIG.customPoints;
      return interp(pts.map((v, i) => [i / (pts.length - 1), v] as [number, number]), t);
    }
  }
}

/** Index of the slot where the target curve peaks. */
export function peakIndex(preset: CurvePreset, n: number, custom?: number[]): number {
  if (n <= 1) return 0;
  let best = 0;
  let bestV = -Infinity;
  for (let i = 0; i < n; i++) {
    const v = targetEnergy(preset, i / (n - 1), custom);
    if (v > bestV + 1e-9) {
      bestV = v;
      best = i;
    }
  }
  return best;
}

export function slotPlaySec(slot: SetSlot, track: Track | undefined, cfg: SetConfig): number {
  if (slot.playSec && slot.playSec > 0) return slot.playSec;
  const full = track?.durationSec ?? ASSUMED_DURATION;
  return cfg.defaultPlaySec > 0 ? Math.min(cfg.defaultPlaySec, full) : full;
}

export function slotOverlapSec(slot: SetSlot, cfg: SetConfig): number {
  return slot.overlapSec !== undefined && slot.overlapSec >= 0 ? Math.min(OVERLAP_SEC.max, slot.overlapSec) : clampOverlapSec(cfg.defaultOverlapSec);
}

export interface EvaluatedRow {
  /** Position in the visible running order, after skipping missing tracks. */
  index: number;
  /** Position in the original slots, used when editing the running order. */
  slotIndex: number;
  slot: SetSlot;
  track: Track;
  startSec: number;
  playSec: number;
  overlapSec: number;
  targetEnergy: number;
  /** Transition INTO this track from the previous one */
  transition: TransitionResult | null;
  weak: boolean;
  durationAssumed: boolean;
}

export interface SetEvaluation {
  rows: EvaluatedRow[];
  totalSec: number;
  avgTransition: number;
  energyError: number;
  weakCount: number;
  warnings: string[];
}

/** Candidates considered per position in large pools (keeps generation fast with thousands of tracks). */
export const MAX_CANDIDATES = 150;

/**
 * A tempo range that fits the pool: the 10th–90th percentile of known BPMs, padded by 2 BPM.
 * Used so a hip-hop or drum & bass crate isn't filtered out by the house-music default.
 */
export function poolTempoRange(pool: Track[]): { min: number; max: number } | null {
  const bpms = pool.map((t) => t.bpm).filter((b): b is number => b !== null).sort((a, b) => a - b);
  if (bpms.length < 3) return null;
  const at = (q: number) => bpms[Math.min(bpms.length - 1, Math.max(0, Math.round(q * (bpms.length - 1))))];
  return { min: Math.floor(at(0.1) - 2), max: Math.ceil(at(0.9) + 2) };
}

/** Share of the pool (with BPM) inside the configured range. */
export function shareInRange(pool: Track[], cfg: SetConfig): number {
  const known = pool.filter((t) => t.bpm !== null);
  if (!known.length) return 1;
  return known.filter((t) => inTempoRange(t, cfg)).length / known.length;
}

export function inTempoRange(t: Track, cfg: SetConfig): boolean {
  if (t.bpm === null) return true;
  return t.bpm >= Math.min(cfg.tempoMin, cfg.tempoMax) - 0.01 && t.bpm <= Math.max(cfg.tempoMin, cfg.tempoMax) + 0.01;
}

/** Compute timing, transitions and warnings for a running order. */
export function evaluateSet(slots: SetSlot[], tracksById: Map<string, Track>, config: SetConfig, prefs: MixPrefs = DEFAULT_MIX_PREFS): SetEvaluation {
  const cfg = saneConfig(config);
  const rows: EvaluatedRow[] = [];
  let t = 0;
  let transSum = 0;
  let transN = 0;
  let errSum = 0;
  const valid = slots.map((slot, slotIndex) => ({ slot, slotIndex })).filter(({ slot }) => tracksById.has(slot.trackId));
  const n = valid.length;
  valid.forEach(({ slot, slotIndex }, i) => {
    const track = tracksById.get(slot.trackId)!;
    const playSec = slotPlaySec(slot, track, cfg);
    const overlapSec = i < n - 1 ? Math.min(slotOverlapSec(slot, cfg), playSec * 0.5) : 0;
    const prev = i > 0 ? rows[i - 1].track : null;
    const transition = prev ? scoreTransition(prev, track, { prefs }) : null;
    const te = targetEnergy(cfg.curve, n <= 1 ? 0 : i / (n - 1), cfg.customPoints);
    if (transition) {
      transSum += transition.score;
      transN++;
    }
    if (track.energy !== null) errSum += Math.abs(track.energy - te);
    rows.push({
      index: i,
      slotIndex,
      slot,
      track,
      startSec: t,
      playSec,
      overlapSec,
      targetEnergy: te,
      transition,
      weak: !!transition && transition.score < WEAK_TRANSITION,
      durationAssumed: track.durationSec === null && !(slot.playSec && slot.playSec > 0),
    });
    t += playSec - overlapSec;
  });
  const totalSec = t;
  const warnings: string[] = [];
  const target = cfg.targetMinutes * 60;
  if (n > 0) {
    const diff = totalSec - target;
    const avgLen = totalSec / n;
    if (diff < -avgLen * 0.5) warnings.push(`Running order is ${formatTime(totalSec)}, ${formatTime(-diff)} short of the ${formatTime(target)} target.`);
    if (diff > avgLen * 0.6) warnings.push(`Running order is ${formatTime(totalSec)}, ${formatTime(diff)} over the ${formatTime(target)} target.`);
    const assumed = rows.filter((r) => r.durationAssumed).length;
    if (assumed) warnings.push(`${assumed} track${assumed > 1 ? 's have' : ' has'} no duration; timing assumes ${formatTime(ASSUMED_DURATION)} each.`);
    const noKey = rows.filter((r) => !r.track.camelot).length;
    if (noKey) warnings.push(`${noKey} track${noKey > 1 ? 's have' : ' has'} no key, so ${noKey > 1 ? 'their' : 'its'} transitions can’t be key-checked.`);
    const out = rows.filter((r) => !inTempoRange(r.track, cfg));
    if (out.length) warnings.push(`${out.length} track${out.length > 1 ? 's are' : ' is'} outside ${cfg.tempoMin}–${cfg.tempoMax} BPM.`);
  }
  const weakCount = rows.filter((r) => r.weak).length;
  return {
    rows,
    totalSec,
    avgTransition: transN ? transSum / transN : 0,
    energyError: n ? errSum / n : 0,
    weakCount,
    warnings,
  };
}

export interface GenerateInput {
  pool: Track[];
  config: SetConfig;
  prefs?: MixPrefs;
  /** Existing slots; locked ones keep their role/position. */
  current?: SetSlot[];
  beamWidth?: number;
}

export interface GenerateResult {
  slots: SetSlot[];
  evaluation: SetEvaluation;
  /** Constraint problems found before / during generation */
  notes: string[];
}

interface BeamState {
  order: string[];
  used: Set<string>;
  score: number;
}

/** Resolve where each locked slot should go in an order of length n. */
function resolveLocks(current: SetSlot[] | undefined, n: number, cfg: SetConfig): Map<number, SetSlot> {
  const locks = new Map<number, SetSlot>();
  if (!current) return locks;
  const lockedSlots = current.map((s, i) => ({ s, i })).filter((x) => x.s.locked);
  const place = (idx: number, s: SetSlot) => {
    let i = Math.max(0, Math.min(n - 1, idx));
    // find nearest free index
    for (let d = 0; d < n; d++) {
      for (const c of [i + d, i - d]) {
        if (c >= 0 && c < n && !locks.has(c)) {
          locks.set(c, s);
          return;
        }
      }
    }
  };
  // roles first so opener/closer get exact ends
  for (const { s } of lockedSlots.filter((x) => x.s.role === 'opener')) place(0, s);
  for (const { s } of lockedSlots.filter((x) => x.s.role === 'closer')) place(n - 1, s);
  for (const { s } of lockedSlots.filter((x) => x.s.role === 'peak')) place(peakIndex(cfg.curve, n, cfg.customPoints), s);
  for (const { s, i } of lockedSlots.filter((x) => !x.s.role || x.s.role === 'pinned')) {
    const scaled = current.length > 1 ? Math.round((i / (current.length - 1)) * (n - 1)) : i;
    place(scaled, s);
  }
  return locks;
}

function energyFit(track: Track, target: number): number {
  if (track.energy === null) return 0.45;
  return Math.max(0, 1 - Math.abs(track.energy - target) / 4);
}

function tempoFit(track: Track, cfg: SetConfig): number {
  if (track.bpm === null) return 0.6;
  if (inTempoRange(track, cfg)) return 1;
  const lo = Math.min(cfg.tempoMin, cfg.tempoMax);
  const hi = Math.max(cfg.tempoMin, cfg.tempoMax);
  const d = track.bpm < lo ? lo - track.bpm : track.bpm - hi;
  return Math.max(0, 1 - d / 6);
}

const STEP_WEIGHTS = { energy: 0.42, transition: 0.43, tempo: 0.15 };

/**
 * Beam search over running orders. Every partial order is scored step by step; keeping the
 * best `beamWidth` partial orders means a locally weaker pick can win if it leads to better
 * transitions later (e.g. into a locked peak or closer).
 */
function beamSearch(n: number, candidates: Track[], locks: Map<number, Track>, cfg: SetConfig, prefs: MixPrefs, beamWidth: number): string[] {
  const byId = new Map(candidates.map((t) => [t.id, t] as const));
  for (const t of locks.values()) byId.set(t.id, t);
  const lockedIds = new Set(Array.from(locks.values()).map((t) => t.id));
  const free = candidates.filter((t) => !lockedIds.has(t.id));
  const cache = new Map<string, number>();
  const trans = (a: Track, b: Track) => {
    const k = `${a.id}>${b.id}`;
    let v = cache.get(k);
    if (v === undefined) {
      v = scoreTransition(a, b, { prefs }).score;
      cache.set(k, v);
    }
    return v;
  };

  let beam: BeamState[] = [{ order: [], used: new Set(), score: 0 }];
  for (let pos = 0; pos < n; pos++) {
    const te = targetEnergy(cfg.curve, n <= 1 ? 0 : pos / (n - 1), cfg.customPoints);
    const next: BeamState[] = [];
    const locked = locks.get(pos);
    // Big pools: shortlist the most plausible tracks for this position once (energy + tempo fit),
    // with headroom for tracks already used earlier in a partial order.
    const shortlist =
      locked || free.length <= MAX_CANDIDATES
        ? free
        : free
            .map((t) => ({ t, q: energyFit(t, te) + 0.5 * tempoFit(t, cfg) }))
            .sort((a, b) => b.q - a.q || a.t.id.localeCompare(b.t.id))
            .slice(0, MAX_CANDIDATES + n)
            .map((x) => x.t);
    for (const st of beam) {
      const prev = st.order.length ? byId.get(st.order[st.order.length - 1])! : null;
      const opts = locked ? [locked] : shortlist.filter((t) => !st.used.has(t.id)).slice(0, MAX_CANDIDATES);
      const scored = opts.map((t) => {
        let tr: number;
        if (prev) tr = trans(prev, t);
        else if (cfg.startBpm && t.bpm !== null) tr = Math.max(0, 1 - Math.abs(t.bpm - cfg.startBpm) / 6);
        else tr = 0.75;
        // one-step look-ahead into an upcoming lock
        const nextLock = locks.get(pos + 1);
        const ahead = nextLock && !locked ? trans(t, nextLock) : null;
        const step = STEP_WEIGHTS.energy * energyFit(t, te) + STEP_WEIGHTS.transition * (ahead !== null ? (tr + ahead) / 2 : tr) + STEP_WEIGHTS.tempo * tempoFit(t, cfg);
        return { t, step };
      });
      scored.sort((a, b) => b.step - a.step || a.t.id.localeCompare(b.t.id));
      for (const { t, step } of scored.slice(0, 10)) {
        const used = new Set(st.used);
        used.add(t.id);
        next.push({ order: [...st.order, t.id], used, score: st.score + step });
      }
    }
    next.sort((a, b) => b.score - a.score || a.order.join().localeCompare(b.order.join()));
    // de-duplicate identical tails to keep diversity
    const seen = new Set<string>();
    beam = [];
    for (const s of next) {
      const sig = `${s.order[s.order.length - 1]}|${[...s.used].sort().join(',')}`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      beam.push(s);
      if (beam.length >= beamWidth) break;
    }
    if (!beam.length) break;
  }
  return beam[0]?.order ?? [];
}

/** Generate (or regenerate unlocked positions of) a running order. */
export function generateSet(input: GenerateInput): GenerateResult {
  const cfg = saneConfig(input.config);
  const prefs = input.prefs ?? DEFAULT_MIX_PREFS;
  const notes: string[] = [];
  if (tempoReversed(input.config)) notes.push(`Min BPM (${input.config.tempoMin}) is higher than Max BPM (${input.config.tempoMax}), so the range was read as ${cfg.tempoMin}–${cfg.tempoMax} BPM.`);
  const beamWidth = input.beamWidth ?? 48;

  const lockedSlots = (input.current ?? []).filter((s) => s.locked);
  const poolById = new Map(input.pool.map((t) => [t.id, t] as const));
  const lockedTracks = lockedSlots.map((s) => poolById.get(s.trackId)).filter((t): t is Track => !!t);
  if (lockedTracks.length < lockedSlots.length) notes.push('A locked track is no longer in the pool, so its lock was dropped.');

  if (!input.pool.length) {
    return { slots: [], evaluation: evaluateSet([], poolById, cfg, prefs), notes: ['Pick some tracks or a crate first — the pool is empty.'] };
  }

  const inRange = input.pool.filter((t) => inTempoRange(t, cfg) || lockedTracks.includes(t));
  const outOfRange = input.pool.length - inRange.length;
  if (outOfRange) notes.push(`${outOfRange} track${outOfRange > 1 ? 's sit' : ' sits'} outside ${cfg.tempoMin}–${cfg.tempoMax} BPM and ${outOfRange > 1 ? 'were' : 'was'} left out.`);
  for (const t of lockedTracks) if (!inTempoRange(t, cfg)) notes.push(`Locked track “${t.title}” is outside the tempo range; it was kept anyway.`);
  const usable = inRange;

  const target = cfg.targetMinutes * 60;
  const eff = (t: Track) => slotPlaySec({ trackId: t.id, locked: false }, t, cfg) - cfg.defaultOverlapSec;
  const avgEff = usable.reduce((s, t) => s + eff(t), 0) / Math.max(1, usable.length);
  const totalAvailable = usable.reduce((s, t) => s + eff(t), 0) + cfg.defaultOverlapSec;
  let n = Math.max(1, Math.round((target - cfg.defaultOverlapSec) / Math.max(60, avgEff)));
  n = Math.max(n, lockedTracks.length);
  if (!usable.length) {
    notes.push(`No tracks in the pool are inside ${cfg.tempoMin}–${cfg.tempoMax} BPM. Widen the tempo range or use Fit to tracks.`);
    n = 0;
  } else if (n > usable.length) {
    notes.push(`The ${usable.length} usable track${usable.length === 1 ? '' : 's'} run about ${formatTime(totalAvailable)} with ${cfg.defaultOverlapSec}s overlaps — not enough for ${formatTime(target)}. Add about ${Math.ceil((target - totalAvailable) / Math.max(60, avgEff))} more, lengthen play times, or shorten the target.`);
    n = usable.length;
  }

  const maxE = Math.max(...usable.map((t) => t.energy ?? 0));
  const minE = Math.min(...usable.map((t) => t.energy ?? 10));
  let curveMax = -Infinity;
  let curveMin = Infinity;
  for (let i = 0; i <= 20; i++) {
    const v = targetEnergy(cfg.curve, i / 20, cfg.customPoints);
    curveMax = Math.max(curveMax, v);
    curveMin = Math.min(curveMin, v);
  }
  if (maxE > 0 && maxE < curveMax - 1.5) notes.push(`The highest energy in the pool is ${maxE}, but the curve peaks at ${Math.round(curveMax)} — the peak will fall short.`);
  if (minE < 10 && minE > curveMin + 1.5) notes.push(`The calmest track in the pool is energy ${minE}, but the curve starts around ${Math.round(curveMin)}.`);

  // Try n-1, n, n+1 and keep the order whose duration is closest to target with the best quality.
  const tryN = Array.from(new Set([n - 1, n, n + 1])).filter((k) => k >= Math.max(1, lockedTracks.length) && k <= usable.length);
  let best: { slots: SetSlot[]; ev: SetEvaluation; cost: number } | null = null;
  for (const k of tryN) {
    const lockMap = resolveLocks(lockedSlots.filter((s) => poolById.has(s.trackId)), k, cfg);
    const lockTracks = new Map<number, Track>();
    for (const [i, s] of lockMap) lockTracks.set(i, poolById.get(s.trackId)!);
    const order = beamSearch(k, usable, lockTracks, cfg, prefs, beamWidth);
    const slots: SetSlot[] = order.map((id, i) => {
      const lock = lockMap.get(i);
      const prev = (input.current ?? []).find((s) => s.trackId === id);
      return lock ? { ...lock } : { trackId: id, locked: false, playSec: prev?.playSec, overlapSec: prev?.overlapSec };
    });
    const ev = evaluateSet(slots, poolById, cfg, prefs);
    const durErr = Math.abs(ev.totalSec - target) / 60; // minutes
    const cost = durErr * 0.6 + ev.energyError * 1.2 + (1 - ev.avgTransition) * 8 + ev.weakCount * 0.8;
    if (!best || cost < best.cost - 1e-9) best = { slots, ev, cost };
  }
  if (!best) return { slots: [], evaluation: evaluateSet([], poolById, cfg, prefs), notes };
  if (best.ev.weakCount) notes.push(`${best.ev.weakCount} weak transition${best.ev.weakCount > 1 ? 's' : ''} — the pool has few compatible options there. Try Replace on the flagged track.`);
  return { slots: best.slots, evaluation: best.ev, notes };
}

export interface ReplacementOption {
  track: Track;
  score: number;
  inTransition: TransitionResult | null;
  outTransition: TransitionResult | null;
  energyFit: number;
  reason: string;
}

/** Tracks that fit both neighbors of slot `index`. */
export function replacementOptions(index: number, slots: SetSlot[], pool: Track[], cfg: SetConfig, prefs: MixPrefs = DEFAULT_MIX_PREFS, limit = 6): ReplacementOption[] {
  const byId = new Map(pool.map((t) => [t.id, t] as const));
  const inSet = new Set(slots.map((s) => s.trackId));
  const prev = index > 0 ? byId.get(slots[index - 1].trackId) : undefined;
  const next = index < slots.length - 1 ? byId.get(slots[index + 1].trackId) : undefined;
  const te = targetEnergy(cfg.curve, slots.length <= 1 ? 0 : index / (slots.length - 1), cfg.customPoints);
  const out: ReplacementOption[] = [];
  for (const t of pool) {
    if (inSet.has(t.id)) continue;
    const inT = prev ? scoreTransition(prev, t, { prefs }) : null;
    const outT = next ? scoreTransition(t, next, { prefs }) : null;
    const ts = [inT?.score, outT?.score].filter((x): x is number => x !== undefined);
    const tr = ts.length ? ts.reduce((a, b) => a + b, 0) / ts.length : 0.7;
    const ef = energyFit(t, te);
    const score = tr * 0.6 + ef * 0.3 + tempoFit(t, cfg) * 0.1;
    const parts: string[] = [];
    if (inT) parts.push(`in: ${inT.reason}`);
    if (outT) parts.push(`out: ${outT.key.relation !== 'unknown' ? `${t.camelot} → ${next!.camelot}` : 'key unknown'}`);
    parts.push(`energy ${t.energy ?? '?'} vs target ${Math.round(te)}`);
    out.push({ track: t, score: Math.round(score * 1000) / 1000, inTransition: inT, outTransition: outT, energyFit: ef, reason: parts.join(' · ') });
  }
  out.sort((a, b) => b.score - a.score || a.track.id.localeCompare(b.track.id));
  return out.slice(0, limit);
}

/** Indexes of transitions (by incoming index) touched by moving/replacing tracks. */
export function affectedTransitions(before: string[], after: string[]): number[] {
  const pairs = (o: string[]) => new Set(o.slice(1).map((id, i) => `${o[i]}>${id}`));
  const old = pairs(before);
  const res: number[] = [];
  for (let i = 1; i < after.length; i++) if (!old.has(`${after[i - 1]}>${after[i]}`)) res.push(i);
  return res;
}

/** CSV export of a running order. */
export function setToCsv(ev: SetEvaluation): string {
  const esc = csvCell;
  const header = ['#', 'Planned start', 'Artist', 'Title', 'Version', 'BPM', 'Key', 'Energy', 'Play time', 'Transition'];
  const lines = [header.join(',')];
  for (const r of ev.rows) {
    lines.push(
      [
        r.index + 1,
        formatTime(r.startSec),
        r.track.artist,
        r.track.title,
        r.track.version,
        r.track.bpm ?? '',
        r.track.camelot ?? r.track.keyRaw,
        r.track.energy ?? '',
        formatTime(r.playSec),
        r.transition ? r.transition.reason : 'Opener',
      ]
        .map(esc)
        .join(','),
    );
  }
  return lines.join('\r\n') + '\r\n';
}
