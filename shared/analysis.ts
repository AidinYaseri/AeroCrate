/**
 * Audio analysis: estimates BPM, musical key (Camelot) and a 1-10 energy rating from raw
 * mono PCM. Pure TypeScript, deterministic, no dependencies, so it runs in a Web Worker,
 * in Node tests, or anywhere else.
 *
 * - BPM: spectral-flux onset envelope -> autocorrelation (coarse) -> beat-grid fit over a
 *   fine tempo range (precise, ~0.1 BPM), folded into a DJ-friendly 85-175 BPM range.
 * - Key: chromagram (FFT bins folded onto 12 pitch classes) correlated with the 24 rotated
 *   Krumhansl-Kessler major/minor key profiles.
 * - Energy: loudness, onset density, brightness, low-end punch and tempo combined into 1-10.
 * Results are estimates; the app labels them "Estimated" and never overwrites real values.
 */
import { normalizeKey } from './camelot';

export interface AnalysisResult {
  bpm: number | null;
  /** 0..1, how clearly one tempo stood out */
  bpmConfidence: number;
  camelot: string | null;
  keyName: string;
  /** 0..1, margin of the best key over the runner-up */
  keyConfidence: number;
  energy: number | null;
  /** Seconds of audio that were analysed */
  analysedSeconds: number;
  features: { rmsDb: number; onsetsPerSec: number; centroidHz: number; lowRatio: number; loudnessStd: number; highRatio: number };
}

export interface AnalysisOptions {
  /** Analyse at most this many seconds (taken after the intro). Default 120. */
  maxSeconds?: number;
  /** Fold detected tempo into this range. Default [85, 175). */
  bpmRange?: [number, number];
}

/* ---------------- FFT ---------------- */

const twiddles = new Map<number, { cos: Float64Array; sin: Float64Array; rev: Uint32Array }>();
function tables(n: number) {
  let t = twiddles.get(n);
  if (t) return t;
  const cos = new Float64Array(n / 2);
  const sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / n);
    sin[i] = -Math.sin((2 * Math.PI * i) / n);
  }
  const rev = new Uint32Array(n);
  const bits = Math.log2(n);
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
    rev[i] = r;
  }
  t = { cos, sin, rev };
  twiddles.set(n, t);
  return t;
}

/** In-place iterative radix-2 FFT. n must be a power of two. */
export function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  const { cos, sin, rev } = tables(n);
  for (let i = 0; i < n; i++) {
    const j = rev[i];
    if (j > i) {
      let t = re[i];
      re[i] = re[j];
      re[j] = t;
      t = im[i];
      im[i] = im[j];
      im[j] = t;
    }
  }
  for (let size = 2; size <= n; size *= 2) {
    const half = size / 2;
    const step = n / size;
    for (let start = 0; start < n; start += size) {
      for (let k = 0; k < half; k++) {
        const wr = cos[k * step];
        const wi = sin[k * step];
        const a = start + k;
        const b = a + half;
        const tr = re[b] * wr - im[b] * wi;
        const ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
      }
    }
  }
}

function hann(n: number): Float64Array {
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
  return w;
}

/** Magnitude spectra of overlapping Hann-windowed frames. Calls `each(frameIndex, mags)`. */
function stft(x: Float32Array, n: number, hop: number, each: (i: number, mag: Float64Array) => void): number {
  const w = hann(n);
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  const mag = new Float64Array(n / 2);
  const frames = x.length >= n ? Math.floor((x.length - n) / hop) + 1 : 0;
  for (let f = 0; f < frames; f++) {
    const off = f * hop;
    for (let i = 0; i < n; i++) {
      re[i] = x[off + i] * w[i];
      im[i] = 0;
    }
    fft(re, im);
    for (let k = 0; k < n / 2; k++) mag[k] = Math.hypot(re[k], im[k]);
    each(f, mag);
  }
  return frames;
}

/* ---------------- Pre-processing ---------------- */

/** Average-and-decimate to roughly `target` Hz. Returns the new buffer and its rate. */
export function downsample(x: Float32Array, rate: number, target = 11025): { x: Float32Array; rate: number } {
  const factor = Math.max(1, Math.round(rate / target));
  if (factor === 1) return { x, rate };
  const out = new Float32Array(Math.floor(x.length / factor));
  for (let i = 0; i < out.length; i++) {
    let s = 0;
    const o = i * factor;
    for (let j = 0; j < factor; j++) s += x[o + j];
    out[i] = s / factor;
  }
  return { x: out, rate: rate / factor };
}

/** Pick the analysis window: skip the first 20% (intro) and keep at most maxSeconds. */
export function analysisWindow(x: Float32Array, rate: number, maxSeconds: number): Float32Array {
  const max = Math.floor(maxSeconds * rate);
  if (x.length <= max) return x;
  const start = Math.min(Math.floor(x.length * 0.2), x.length - max);
  return x.subarray(start, start + max);
}

/* ---------------- Tempo ---------------- */

/** Spectral-flux onset strength envelope (log-compressed, locally de-trended, rectified). */
export function onsetEnvelope(x: Float32Array, rate: number): { env: Float64Array; fps: number } {
  const n = 512;
  const hop = 64;
  const frames = x.length >= n ? Math.floor((x.length - n) / hop) + 1 : 0;
  const raw = new Float64Array(frames);
  let prev: Float64Array | null = null;
  const maxBin = Math.min(n / 2, Math.floor((8000 / rate) * n));
  stft(x, n, hop, (f, mag) => {
    const cur = new Float64Array(maxBin);
    let flux = 0;
    for (let k = 1; k < maxBin; k++) {
      cur[k] = Math.log1p(100 * mag[k]);
      if (prev) {
        const d = cur[k] - prev[k];
        if (d > 0) flux += d;
      }
    }
    raw[f] = flux;
    prev = cur;
  });
  const fps = rate / hop;
  // subtract a ~0.25 s moving average and half-wave rectify
  const win = Math.max(1, Math.round(fps * 0.25));
  const env = new Float64Array(frames);
  let acc = 0;
  for (let i = 0; i < frames; i++) {
    acc += raw[i];
    if (i >= win) acc -= raw[i - win];
    const mean = acc / Math.min(i + 1, win);
    env[i] = Math.max(0, raw[i] - mean);
  }
  let max = 0;
  for (const v of env) if (v > max) max = v;
  if (max > 0) for (let i = 0; i < frames; i++) env[i] /= max;
  return { env, fps };
}

function interp(env: Float64Array, pos: number): number {
  const i = Math.floor(pos);
  if (i < 0 || i + 1 >= env.length) return 0;
  const f = pos - i;
  return env[i] * (1 - f) + env[i + 1] * f;
}

/** Best average onset strength along a beat grid of `period` frames, over all phases. */
function gridScore(env: Float64Array, period: number): number {
  let best = 0;
  const beats = Math.floor(env.length / period);
  if (beats < 4) return 0;
  for (let phase = 0; phase < period; phase += 0.5) {
    let s = 0;
    for (let k = 0; k < beats; k++) s += interp(env, phase + k * period);
    if (s > best) best = s;
  }
  return best / beats;
}

export function detectTempo(env: Float64Array, fps: number, range: [number, number] = [85, 175]): { bpm: number | null; confidence: number } {
  if (env.length < fps * 6) return { bpm: null, confidence: 0 };
  // Coarse: autocorrelation with a mild preference for ~120 BPM and the double-lag reinforced.
  const minLag = Math.floor((fps * 60) / 200);
  const maxLag = Math.ceil((fps * 60) / 55);
  const ac = new Float64Array(maxLag * 2 + 2);
  for (let lag = minLag; lag < ac.length && lag < env.length; lag++) {
    let s = 0;
    for (let i = 0; i + lag < env.length; i++) s += env[i] * env[i + lag];
    ac[lag] = s / (env.length - lag);
  }
  let bestLag = 0;
  let bestScore = 0;
  const scores: number[] = [];
  for (let lag = minLag; lag <= maxLag; lag++) {
    const bpm = (60 * fps) / lag;
    const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 120) / 0.8, 2));
    const s = (ac[lag] + 0.5 * (ac[2 * lag] ?? 0)) * prior;
    scores.push(s);
    if (s > bestScore) {
      bestScore = s;
      bestLag = lag;
    }
  }
  if (!bestLag || bestScore <= 0) return { bpm: null, confidence: 0 };
  let coarse = (60 * fps) / bestLag;
  while (coarse < range[0]) coarse *= 2;
  while (coarse >= range[1]) coarse /= 2;

  // Fine: beat-grid fit around the coarse estimate (±4%, 0.05 BPM steps).
  let fine = coarse;
  let fineScore = -1;
  const lo = coarse * 0.96;
  const hi = coarse * 1.04;
  const all: number[] = [];
  for (let bpm = lo; bpm <= hi; bpm += 0.05) {
    const s = gridScore(env, (60 * fps) / bpm);
    all.push(s);
    if (s > fineScore) {
      fineScore = s;
      fine = bpm;
    }
  }
  // Also test the half/double candidates inside the range and keep the clearest grid.
  for (const alt of [fine * 2, fine / 2, (fine * 3) / 2, (fine * 2) / 3]) {
    if (alt < range[0] || alt >= range[1]) continue;
    const s = gridScore(env, (60 * fps) / alt);
    if (s > fineScore * 1.15) {
      fineScore = s;
      fine = alt;
    }
  }
  const sorted = [...all].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] || 1e-9;
  const confidence = Math.max(0, Math.min(1, (fineScore / median - 1) / 1.5));
  const rounded = Math.abs(fine - Math.round(fine)) < 0.15 ? Math.round(fine) : Math.round(fine * 10) / 10;
  return { bpm: rounded, confidence: Math.round(confidence * 100) / 100 };
}

/* ---------------- Key ---------------- */

// Krumhansl & Kessler (1982) probe-tone profiles, tonic first.
const KK_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KK_MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
const NOTE = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

/** Summed, per-frame-normalised 12-bin chroma vector (C = index 0). */
export function chromagram(x: Float32Array, rate: number): Float64Array {
  const n = 8192;
  const hop = 4096;
  const chroma = new Float64Array(12);
  const binHz = rate / n;
  const kLo = Math.ceil(60 / binHz);
  const kHi = Math.min(n / 2 - 1, Math.floor(2100 / binHz));
  const pc = new Int8Array(kHi + 1);
  const weight = new Float64Array(kHi + 1);
  for (let k = kLo; k <= kHi; k++) {
    const midi = 69 + 12 * Math.log2((k * binHz) / 440);
    const r = Math.round(midi);
    pc[k] = ((r % 12) + 12) % 12;
    weight[k] = Math.max(0, 1 - 2 * Math.abs(midi - r)); // favour bins close to a pitch centre
  }
  const frame = new Float64Array(12);
  stft(x, n, hop, (_f, mag) => {
    frame.fill(0);
    for (let k = kLo; k <= kHi; k++) if (weight[k] > 0) frame[pc[k]] += Math.sqrt(mag[k]) * weight[k];
    let max = 0;
    for (const v of frame) if (v > max) max = v;
    if (max > 0) for (let i = 0; i < 12; i++) chroma[i] += frame[i] / max;
  });
  return chroma;
}

function pearson(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const n = a.length;
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < n; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= n;
  mb /= n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return da && db ? num / Math.sqrt(da * db) : 0;
}

export function detectKey(chroma: Float64Array): { camelot: string | null; name: string; confidence: number } {
  const total = chroma.reduce((s, v) => s + v, 0);
  if (!total) return { camelot: null, name: '', confidence: 0 };
  const results: Array<{ tonic: number; minor: boolean; r: number }> = [];
  for (let tonic = 0; tonic < 12; tonic++) {
    const rotated = Array.from({ length: 12 }, (_, i) => chroma[(i + tonic) % 12]);
    results.push({ tonic, minor: false, r: pearson(rotated, KK_MAJOR) });
    results.push({ tonic, minor: true, r: pearson(rotated, KK_MINOR) });
  }
  results.sort((a, b) => b.r - a.r);
  const best = results[0];
  const name = `${NOTE[best.tonic]}${best.minor ? 'm' : ''}`;
  const confidence = Math.max(0, Math.min(1, (best.r - results[1].r) * 5 + Math.max(0, best.r - 0.5)));
  return { camelot: normalizeKey(name), name, confidence: Math.round(confidence * 100) / 100 };
}

/* ---------------- Energy ---------------- */

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const norm = (v: number, lo: number, hi: number) => clamp01((v - lo) / (hi - lo));

export interface EnergyFeatures {
  rmsDb: number;
  onsetsPerSec: number;
  centroidHz: number;
  lowRatio: number;
  /** Std-dev of 400 ms loudness in dB: club tracks stay ~1.5 dB, ballads swing 4-6 dB */
  loudnessStd: number;
  /** Share of spectral power above 4 kHz (hats, air, distortion) */
  highRatio: number;
}

export function energyFeatures(xFull: Float32Array, rate: number, env: Float64Array, fps: number): EnergyFeatures {
  // ignore 2 s at each end (fades on previews and edits)
  const trim = Math.floor(2 * rate);
  const x = xFull.length > trim * 4 ? xFull.subarray(trim, xFull.length - trim) : xFull;
  let sq = 0;
  for (let i = 0; i < x.length; i++) sq += x[i] * x[i];
  const rms = Math.sqrt(sq / Math.max(1, x.length));
  const rmsDb = 20 * Math.log10(rms + 1e-9);
  const w = Math.max(1, Math.floor(0.4 * rate));
  const st: number[] = [];
  for (let i = 0; i + w <= x.length; i += w) {
    let s = 0;
    for (let j = i; j < i + w; j++) s += x[j] * x[j];
    st.push(10 * Math.log10(s / w + 1e-12));
  }
  const stMean = st.reduce((a, b) => a + b, 0) / Math.max(1, st.length);
  const loudnessStd = st.length ? Math.sqrt(st.reduce((a, b) => a + (b - stMean) ** 2, 0) / st.length) : 0;
  // onsets: local maxima of the envelope above 0.3
  let onsets = 0;
  for (let i = 1; i + 1 < env.length; i++) if (env[i] > 0.3 && env[i] >= env[i - 1] && env[i] > env[i + 1]) onsets++;
  const onsetsPerSec = onsets / Math.max(1, env.length / fps);
  // spectral centroid and low-end ratio
  const n = 2048;
  let cSum = 0;
  let cW = 0;
  let low = 0;
  let high = 0;
  let all = 0;
  const lowBin = Math.floor((150 / rate) * n);
  const highBin = Math.floor((4000 / rate) * n);
  stft(x, n, n, (_f, mag) => {
    for (let k = 1; k < n / 2; k++) {
      const p = mag[k] * mag[k];
      cSum += ((k * rate) / n) * p;
      cW += p;
      all += p;
      if (k <= lowBin) low += p;
      if (k >= highBin) high += p;
    }
  });
  return { rmsDb, onsetsPerSec, centroidHz: cW ? cSum / cW : 0, lowRatio: all ? low / all : 0, loudnessStd, highRatio: all ? high / all : 0 };
}

/**
 * 1-10 energy from features and tempo. Weights were tuned on Apple previews of a dozen
 * reference tracks (ballads through peak-time club records); it's a starting point, so
 * treat it as an estimate and adjust by ear.
 */
export function energyScore(f: EnergyFeatures, bpm: number | null): number {
  const steady = 1 - norm(f.loudnessStd, 1.5, 5); // constant loudness = driving dance music
  const tempo = bpm ? norm(bpm, 90, 128) : 0.4;
  const bright = norm(Math.log10(f.highRatio * 1000 + 1), Math.log10(5), Math.log10(80));
  const loud = norm(f.rmsDb, -22, -10);
  const busy = norm(f.onsetsPerSec, 1, 6);
  const s = 0.3 * steady + 0.25 * tempo + 0.2 * bright + 0.15 * loud + 0.1 * busy;
  return Math.max(1, Math.min(10, Math.round(1 + 9 * s)));
}

/* ---------------- Entry point ---------------- */

export function analyzeAudio(samples: Float32Array, sampleRate: number, opts: AnalysisOptions = {}): AnalysisResult {
  const { x, rate } = downsample(samples, sampleRate);
  const seg = analysisWindow(x, rate, opts.maxSeconds ?? 120);
  const seconds = seg.length / rate;
  const empty: AnalysisResult = { bpm: null, bpmConfidence: 0, camelot: null, keyName: '', keyConfidence: 0, energy: null, analysedSeconds: seconds, features: { rmsDb: -120, onsetsPerSec: 0, centroidHz: 0, lowRatio: 0, loudnessStd: 0, highRatio: 0 } };
  if (seconds < 6) return empty;
  const { env, fps } = onsetEnvelope(seg, rate);
  const tempo = detectTempo(env, fps, opts.bpmRange);
  const key = detectKey(chromagram(seg, rate));
  const features = energyFeatures(seg, rate, env, fps);
  if (features.rmsDb < -60) return { ...empty, features }; // silence
  return {
    bpm: tempo.bpm,
    bpmConfidence: tempo.confidence,
    camelot: key.camelot,
    keyName: key.name,
    keyConfidence: key.confidence,
    energy: energyScore(features, tempo.bpm),
    analysedSeconds: Math.round(seconds),
    features: {
      rmsDb: Math.round(features.rmsDb * 10) / 10,
      onsetsPerSec: Math.round(features.onsetsPerSec * 100) / 100,
      centroidHz: Math.round(features.centroidHz),
      lowRatio: Math.round(features.lowRatio * 100) / 100,
      loudnessStd: Math.round(features.loudnessStd * 10) / 10,
      highRatio: Math.round(features.highRatio * 10000) / 10000,
    },
  };
}
