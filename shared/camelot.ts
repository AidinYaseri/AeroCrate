/**
 * Camelot key handling: normalization from Camelot, Open Key and musical notation,
 * and key-relationship scoring shared by Play Next and Set Builder.
 */
import type { KeyStrictness } from './types';

export interface CamelotKey {
  num: number; // 1-12
  letter: 'A' | 'B'; // A = minor, B = major
}

// Pitch class (C=0) -> Camelot number, for minor (A) and major (B)
const MINOR_TO_CAMELOT: Record<number, number> = { 8: 1, 3: 2, 10: 3, 5: 4, 0: 5, 7: 6, 2: 7, 9: 8, 4: 9, 11: 10, 6: 11, 1: 12 };
const MAJOR_TO_CAMELOT: Record<number, number> = { 11: 1, 6: 2, 1: 3, 8: 4, 3: 5, 10: 6, 5: 7, 0: 8, 7: 9, 2: 10, 9: 11, 4: 12 };

const NOTE_PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

const MINOR_NAMES = ['G#m/Abm', 'D#m/Ebm', 'A#m/Bbm', 'Fm', 'Cm', 'Gm', 'Dm', 'Am', 'Em', 'Bm', 'F#m', 'C#m/Dbm'];
const MAJOR_NAMES = ['B', 'F#/Gb', 'Db', 'Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E'];

export function formatCamelot(k: CamelotKey): string {
  return `${k.num}${k.letter}`;
}

export function parseCamelotString(s: string | null | undefined): CamelotKey | null {
  if (!s) return null;
  const m = /^\s*(\d{1,2})\s*([ABab])\s*$/.exec(s);
  if (!m) return null;
  const num = Number(m[1]);
  if (num < 1 || num > 12) return null;
  return { num, letter: m[2].toUpperCase() as 'A' | 'B' };
}

/** Musical name of a Camelot key, e.g. 8A -> "Am". */
export function musicalName(camelot: string | null): string {
  const k = parseCamelotString(camelot);
  if (!k) return '';
  return k.letter === 'A' ? MINOR_NAMES[k.num - 1] : MAJOR_NAMES[k.num - 1];
}

/**
 * Normalize any common key notation to Camelot ("8A").
 * Accepts: Camelot ("8A", "08a"), Open Key ("1m", "6d"), and musical notation
 * ("Am", "A minor", "F#m", "Gbmin", "Db", "C major", "Ebmaj", "A min").
 * Returns null when it cannot be parsed.
 */
export function normalizeKey(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!s) return null;

  const camelot = parseCamelotString(s);
  if (camelot) return formatCamelot(camelot);

  // Open Key: 1d = 8B (C major), 1m = 8A (A minor)
  const ok = /^\s*(\d{1,2})\s*([dmDM])\s*$/.exec(s);
  if (ok) {
    const n = Number(ok[1]);
    if (n >= 1 && n <= 12) {
      const num = ((n + 6) % 12) + 1;
      return `${num}${ok[2].toLowerCase() === 'm' ? 'A' : 'B'}`;
    }
  }

  // Musical notation
  const mm = /^\s*([A-Ga-g])\s*(#|♯|b|♭)?\s*(m|min|minor|maj|major|M)?\s*$/.exec(s.replace(/-/g, ' '));
  if (mm) {
    let pc = NOTE_PC[mm[1].toUpperCase()];
    if (mm[2] === '#' || mm[2] === '♯') pc += 1;
    if (mm[2] === 'b' || mm[2] === '♭') pc -= 1;
    pc = (pc + 12) % 12;
    const q = mm[3];
    const minor = q === 'm' || q === 'min' || q === 'minor';
    const num = minor ? MINOR_TO_CAMELOT[pc] : MAJOR_TO_CAMELOT[pc];
    return `${num}${minor ? 'A' : 'B'}`;
  }
  return null;
}

/** Wrap a Camelot number into 1..12 (so 12 + 1 = 1 and 1 - 1 = 12). */
export function wrapNum(n: number): number {
  return ((((n - 1) % 12) + 12) % 12) + 1;
}

/** Signed distance on the Camelot wheel from a to b, in -5..6 (12 <-> 1 is +1). */
export function wheelStep(a: number, b: number): number {
  let d = (b - a) % 12;
  if (d > 6) d -= 12;
  if (d <= -6) d += 12;
  return d;
}

export type KeyRelation =
  | 'same'
  | 'adjacent'
  | 'relative'
  | 'diagonal'
  | 'boost'
  | 'clash'
  | 'unknown';

export interface KeyMatch {
  relation: KeyRelation;
  score: number; // 0..1
  label: string; // plain language
  icon: string; // non-color cue
  tone: 'good' | 'ok' | 'warn' | 'bad' | 'unknown';
}

export function keyRelation(fromCamelot: string | null, toCamelot: string | null): KeyRelation {
  const a = parseCamelotString(fromCamelot);
  const b = parseCamelotString(toCamelot);
  if (!a || !b) return 'unknown';
  const step = wheelStep(a.num, b.num);
  if (a.letter === b.letter) {
    if (step === 0) return 'same';
    if (Math.abs(step) === 1) return 'adjacent';
    if (step === 2) return 'boost';
    return 'clash';
  }
  if (step === 0) return 'relative';
  if (Math.abs(step) === 1) return 'diagonal';
  return 'clash';
}

const BASE_SCORES: Record<KeyRelation, number> = {
  same: 1,
  adjacent: 0.9,
  relative: 0.85,
  diagonal: 0.55,
  boost: 0.5,
  clash: 0.1,
  unknown: 0.5,
};

/**
 * Score a key move. Strictness widens or narrows the gap between good and poor moves;
 * allowEnergyBoost lifts deliberate +2 / diagonal moves to "acceptable".
 */
export function scoreKey(
  fromCamelot: string | null,
  toCamelot: string | null,
  strictness: KeyStrictness = 'normal',
  allowEnergyBoost = false,
): KeyMatch {
  const relation = keyRelation(fromCamelot, toCamelot);
  let score = BASE_SCORES[relation];
  if (allowEnergyBoost && (relation === 'boost' || relation === 'diagonal')) score = 0.78;
  if (relation !== 'unknown') {
    if (strictness === 'strict') score = Math.pow(score, 1.8);
    if (strictness === 'loose') score = 0.45 + score * 0.55;
  }
  const meta: Record<KeyRelation, Omit<KeyMatch, 'relation' | 'score'>> = {
    same: { label: 'Same key', icon: '✓', tone: 'good' },
    adjacent: { label: 'Adjacent key', icon: '↔', tone: 'good' },
    relative: { label: 'Relative major/minor', icon: '⇅', tone: 'good' },
    diagonal: { label: allowEnergyBoost ? 'Diagonal move (allowed)' : 'Diagonal move, less compatible', icon: '⤢', tone: allowEnergyBoost ? 'ok' : 'warn' },
    boost: { label: allowEnergyBoost ? 'Energy boost +2 (allowed)' : 'Energy boost +2, less compatible', icon: '⇈', tone: allowEnergyBoost ? 'ok' : 'warn' },
    clash: { label: 'Key clash', icon: '⚠', tone: 'bad' },
    unknown: { label: 'Key missing', icon: '?', tone: 'unknown' },
  };
  return { relation, score: Math.round(score * 1000) / 1000, ...meta[relation] };
}

/** Keys that mix well from a given key (same, ±1, relative). */
export function compatibleKeys(camelot: string | null): string[] {
  const k = parseCamelotString(camelot);
  if (!k) return [];
  const other = k.letter === 'A' ? 'B' : 'A';
  return [
    `${k.num}${k.letter}`,
    `${wrapNum(k.num - 1)}${k.letter}`,
    `${wrapNum(k.num + 1)}${k.letter}`,
    `${k.num}${other}`,
  ];
}

/* ---------- Display notation ---------- */

export type KeyNotation = 'camelot' | 'openkey' | 'musical';

export const KEY_NOTATION_LABEL: Record<KeyNotation, string> = {
  camelot: 'Camelot (8A)',
  openkey: 'Open Key (1m)',
  musical: 'Musical (Am)',
};

/** Show a Camelot key in the chosen notation. Camelot 8A = Open Key 1m = A minor. */
export function formatKey(camelot: string | null | undefined, mode: KeyNotation): string {
  const k = parseCamelotString(camelot ?? null);
  if (!k) return '';
  if (mode === 'camelot') return `${k.num}${k.letter}`;
  if (mode === 'openkey') return `${((k.num + 4) % 12) + 1}${k.letter === 'A' ? 'm' : 'd'}`;
  return musicalName(`${k.num}${k.letter}`);
}

/** Rewrite every Camelot key inside a sentence (e.g. "8A → 9A, +1 BPM") into the chosen notation. */
export function formatKeysInText(text: string, mode: KeyNotation): string {
  if (mode === 'camelot') return text;
  return text.replace(/\b(1[0-2]|[1-9])([AB])\b/g, (m) => formatKey(m, mode) || m);
}
