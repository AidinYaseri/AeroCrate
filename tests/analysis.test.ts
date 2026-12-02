import { describe, expect, it } from 'vitest';
import { analyzeAudio, chromagram, detectKey, downsample, fft } from '../shared/analysis';

const SR = 44100;

/** Deterministic pseudo-random noise. */
function lcg(seed = 1) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32 - 0.5;
  };
}

const midiHz = (m: number) => 440 * 2 ** ((m - 69) / 12);

interface SynthOpts {
  bpm: number;
  seconds: number;
  /** chord progression as MIDI note lists, one chord per bar */
  chords?: number[][];
  kick?: number;
  hats?: number;
  claps?: number;
  pad?: number;
}

/** A small dance-track synthesiser: four-on-the-floor kick, off-beat hats, claps, chord pads + bass. */
function synth(o: SynthOpts): Float32Array {
  const n = Math.floor(o.seconds * SR);
  const out = new Float32Array(n);
  const beat = 60 / o.bpm;
  const rnd = lcg(7);
  const add = (start: number, len: number, f: (t: number) => number) => {
    const s0 = Math.floor(start * SR);
    const s1 = Math.min(n, s0 + Math.floor(len * SR));
    for (let i = s0; i < s1; i++) out[i] += f((i - s0) / SR);
  };
  for (let t = 0, b = 0; t < o.seconds; t += beat, b++) {
    if (o.kick) add(t, 0.25, (u) => o.kick! * Math.exp(-u * 18) * Math.sin(2 * Math.PI * (50 + 90 * Math.exp(-u * 30)) * u));
    if (o.hats) add(t + beat / 2, 0.05, (u) => o.hats! * Math.exp(-u * 80) * rnd());
    if (o.claps && b % 2 === 1) add(t, 0.12, (u) => o.claps! * Math.exp(-u * 30) * rnd());
  }
  if (o.chords && o.pad) {
    const bar = beat * 4;
    for (let t = 0, c = 0; t < o.seconds; t += bar, c++) {
      const chord = o.chords[c % o.chords.length];
      const root = chord[0] - 12;
      add(t, bar, (u) => {
        const env = Math.min(1, u * 20) * Math.min(1, (bar - u) * 20);
        let v = 0;
        for (const m of chord) for (let h = 1; h <= 3; h++) v += Math.sin(2 * Math.PI * midiHz(m) * h * u) / (h * h);
        v += 0.8 * Math.sin(2 * Math.PI * midiHz(root) * u); // bass on the root
        return (o.pad! * env * v) / (chord.length + 1);
      });
    }
  }
  return out;
}

// Chord progressions (MIDI). A minor: i-iv-v-i (Am Dm Em Am); C major: I-IV-V-I.
const A_MINOR = [
  [57, 60, 64],
  [62, 65, 69],
  [64, 67, 71],
  [57, 60, 64],
];
const C_MAJOR = [
  [60, 64, 67],
  [65, 69, 72],
  [67, 71, 74],
  [60, 64, 67],
];
const FS_MINOR = A_MINOR.map((c) => c.map((m) => m - 3)); // F#m Bm C#m F#m

describe('FFT', () => {
  it('finds the frequency of a pure tone', () => {
    const n = 1024;
    const re = new Float64Array(n);
    const im = new Float64Array(n);
    for (let i = 0; i < n; i++) re[i] = Math.sin((2 * Math.PI * 64 * i) / n);
    fft(re, im);
    let best = 0;
    for (let k = 1; k < n / 2; k++) if (Math.hypot(re[k], im[k]) > Math.hypot(re[best], im[best])) best = k;
    expect(best).toBe(64);
  });
});

describe('BPM detection', () => {
  for (const bpm of [128, 124, 122, 112, 100]) {
    it(`detects ${bpm} BPM on a synthetic groove`, () => {
      const r = analyzeAudio(synth({ bpm, seconds: 40, kick: 0.8, hats: 0.25, claps: 0.3, chords: A_MINOR, pad: 0.15 }), SR);
      expect(r.bpm).not.toBeNull();
      expect(Math.abs(r.bpm! - bpm)).toBeLessThanOrEqual(0.3);
    });
  }

  it('handles a fractional tempo', () => {
    const r = analyzeAudio(synth({ bpm: 126.5, seconds: 45, kick: 0.8, hats: 0.25 }), SR);
    expect(Math.abs(r.bpm! - 126.5)).toBeLessThanOrEqual(0.3);
  });

  it('works at a 48 kHz sample rate', () => {
    const x = synth({ bpm: 125, seconds: 30, kick: 0.8, hats: 0.2 });
    // crude 44.1k -> 48k resample by linear interpolation
    const out = new Float32Array(Math.floor((x.length * 48000) / SR));
    for (let i = 0; i < out.length; i++) {
      const p = (i * SR) / 48000;
      const j = Math.floor(p);
      out[i] = x[j] + (x[Math.min(j + 1, x.length - 1)] - x[j]) * (p - j);
    }
    expect(Math.abs(analyzeAudio(out, 48000).bpm! - 125)).toBeLessThanOrEqual(0.3);
  });
});

describe('Key detection', () => {
  it('detects A minor as 8A', () => {
    const r = analyzeAudio(synth({ bpm: 124, seconds: 40, kick: 0.5, hats: 0.15, chords: A_MINOR, pad: 0.5 }), SR);
    expect(r.camelot).toBe('8A');
    expect(r.keyName).toBe('Am');
  });
  it('detects C major as 8B', () => {
    const r = analyzeAudio(synth({ bpm: 124, seconds: 40, kick: 0.5, hats: 0.15, chords: C_MAJOR, pad: 0.5 }), SR);
    expect(r.camelot).toBe('8B');
  });
  it('detects F# minor as 11A', () => {
    const r = analyzeAudio(synth({ bpm: 120, seconds: 40, kick: 0.5, hats: 0.15, chords: FS_MINOR, pad: 0.5 }), SR);
    expect(r.camelot).toBe('11A');
  });
  it('reports no key for silence', () => {
    expect(detectKey(chromagram(new Float32Array(SR * 10), SR)).camelot).toBeNull();
  });
});

describe('Energy rating', () => {
  it('rates a loud, busy groove above a quiet, sparse one', () => {
    const busy = analyzeAudio(synth({ bpm: 128, seconds: 40, kick: 0.9, hats: 0.4, claps: 0.5, chords: A_MINOR, pad: 0.3 }), SR);
    const calm = analyzeAudio(synth({ bpm: 100, seconds: 40, kick: 0.08, chords: A_MINOR, pad: 0.06 }), SR);
    expect(busy.energy!).toBeGreaterThan(calm.energy!);
    expect(busy.energy!).toBeGreaterThanOrEqual(6);
    expect(calm.energy!).toBeLessThanOrEqual(4);
  });
  it('returns nothing for silence or very short clips', () => {
    expect(analyzeAudio(new Float32Array(SR * 20), SR)).toMatchObject({ bpm: null, camelot: null, energy: null });
    expect(analyzeAudio(new Float32Array(SR * 2), SR).bpm).toBeNull();
  });
});

describe('Helpers', () => {
  it('downsamples 44.1 kHz by a factor of 4', () => {
    const r = downsample(new Float32Array(44100), 44100);
    expect(r.rate).toBe(11025);
    expect(r.x.length).toBe(11025);
  });
});
