/** CSV and Rekordbox XML import. Both produce TrackInput rows for buildTrack(). */
import type { TrackInput } from './normalize';
import { TAG_CATEGORIES, type TagCategory } from './types';

/** Mixed In Key style energy in a comment ("8A - Energy 6", "Energy: 7"), as text, or undefined. */
export function energyFromComment(comment: string): string | undefined {
  return /energy\s*[:-]?\s*(\d{1,2})/i.exec(comment)?.[1];
}

/** RFC 4180-ish CSV parser (quotes, escaped quotes, CRLF, BOM). Auto-detects ; or tab delimiters. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, '');
  const firstLine = src.split(/\r?\n/, 1)[0] ?? '';
  const delim = [',', ';', '\t'].map((d) => ({ d, n: firstLine.split(d).length })).sort((a, b) => b.n - a.n)[0].d;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let q = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else q = false;
      } else field += c;
    } else if (c === '"' && field === '') q = true; // a quote mid-field (e.g. 12" Version) is just a character
    else if (c === delim) {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some((f) => f.trim() !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== '')) rows.push(row);
  return rows;
}

const ALIASES: Record<string, string[]> = {
  artist: ['artist', 'artists', 'artist name'],
  title: ['title', 'name', 'track', 'track title', 'song'],
  version: ['version', 'mix', 'mix name', 'remix'],
  bpm: ['bpm', 'tempo', 'average bpm', 'averagebpm'],
  key: ['key', 'camelot', 'tonality', 'initial key', 'musical key'],
  genre: ['genre'],
  subgenre: ['subgenre', 'sub-genre', 'style'],
  energy: ['energy', 'energy level', 'dj energy'],
  duration: ['duration', 'time', 'length', 'total time'],
  artworkUrl: ['artwork', 'artwork url', 'art', 'image', 'cover'],
  crates: ['crate', 'crates', 'playlist'],
  played: ['played'],
  tags: ['tags', 'vibe', 'vibe tags'],
  groove: ['groove'],
  vocals: ['vocals', 'vocal'],
  percussion: ['percussion', 'perc'],
  bassline: ['bassline', 'bass'],
  mood: ['mood'],
};

export const CSV_COLUMNS = ['artist', 'title', 'version', 'bpm', 'key', 'genre', 'subgenre', 'energy', 'duration', 'groove', 'vocals', 'percussion', 'bassline', 'mood', 'crates', 'artworkUrl'];

const splitList = (s: string) => s.split(/[;|]/).map((x) => x.trim()).filter(Boolean);

export interface ImportResult {
  rows: TrackInput[];
  warnings: string[];
}

/** Parse a track CSV. Header names are matched case-insensitively against common aliases. */
export function csvToTracks(text: string): ImportResult {
  const rows = parseCsv(text);
  const warnings: string[] = [];
  if (rows.length < 2) return { rows: [], warnings: ['The file has no data rows. The first row must be a header such as: artist,title,bpm,key'] };
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const col: Record<string, number> = {};
  for (const [field, names] of Object.entries(ALIASES)) {
    const i = header.findIndex((h) => names.includes(h));
    if (i >= 0) col[field] = i;
  }
  if (col.title === undefined && col.artist === undefined) {
    return { rows: [], warnings: [`Couldn't find an "artist" or "title" column. Found: ${header.join(', ')}`] };
  }
  const unknown = header.filter((h) => !Object.values(ALIASES).some((a) => a.includes(h)));
  if (unknown.length) warnings.push(`Ignored column${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}`);

  const out: TrackInput[] = [];
  for (let r = 1; r < rows.length; r++) {
    const cells = rows[r];
    const get = (f: string) => (col[f] !== undefined ? (cells[col[f]] ?? '').trim() : '');
    const tags: Partial<Record<TagCategory, string[]>> = {};
    for (const c of TAG_CATEGORIES) if (get(c)) tags[c] = splitList(get(c));
    // generic "tags" column: "groove:funky; mood:sunny" or bare words (go to mood)
    if (get('tags')) {
      for (const item of splitList(get('tags'))) {
        const m = /^(\w+)\s*:\s*(.+)$/.exec(item);
        if (m && (TAG_CATEGORIES as string[]).includes(m[1].toLowerCase())) {
          const c = m[1].toLowerCase() as TagCategory;
          (tags[c] ??= []).push(m[2]);
        } else (tags.mood ??= []).push(item);
      }
    }
    const playedRaw = get('played').toLowerCase();
    const row: TrackInput = {
      artist: get('artist'),
      title: get('title'),
      version: get('version'),
      bpm: get('bpm') || null,
      key: get('key'),
      genre: get('genre'),
      subgenre: get('subgenre'),
      energy: get('energy') || null,
      duration: get('duration') || null,
      artworkUrl: get('artworkUrl'),
      crates: get('crates') ? splitList(get('crates')) : [],
      played: ['1', 'yes', 'true', 'y', 'x'].includes(playedRaw),
      tags,
    };
    if (!row.artist && !row.title) {
      warnings.push(`Row ${r + 1} skipped: no artist or title.`);
      continue;
    }
    out.push(row);
  }
  return { rows: out, warnings };
}

function decodeXml(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, '&');
}

/**
 * Read a Rekordbox "Export Collection in xml format" file. Uses TRACK attributes:
 * Name, Artist, Mix, AverageBpm, Tonality, Genre, TotalTime (seconds), Comments.
 * Energy is read from comments like "Energy 7" (written by Mixed In Key) when present.
 */
export function rekordboxToTracks(xml: string): ImportResult {
  const warnings: string[] = [];
  if (!/<DJ_PLAYLISTS/i.test(xml)) return { rows: [], warnings: ['This does not look like a Rekordbox XML export (no DJ_PLAYLISTS element). In Rekordbox use File → Export Collection in xml format.'] };
  const collection = /<COLLECTION[^>]*>([\s\S]*?)<\/COLLECTION>/i.exec(xml)?.[1] ?? xml;
  const out: TrackInput[] = [];
  const trackRe = /<TRACK\s([^>]*?)\/?>/g;
  for (const m of collection.matchAll(trackRe)) {
    const attrs: Record<string, string> = {};
    for (const a of m[1].matchAll(/(\w+)="([^"]*)"/g)) attrs[a[1]] = decodeXml(a[2]);
    if (!attrs.Name && !attrs.Artist) continue;
    const comments = attrs.Comments ?? '';
    const energy = energyFromComment(comments);
    const bpm = Number(attrs.AverageBpm);
    out.push({
      artist: attrs.Artist ?? '',
      title: attrs.Name ?? '',
      version: attrs.Mix ?? '',
      bpm: bpm > 0 ? bpm : null,
      key: attrs.Tonality ?? '',
      genre: attrs.Genre ?? '',
      duration: attrs.TotalTime ? Number(attrs.TotalTime) : null,
      energy: energy ? Number(energy) : null,
      crates: [],
    });
  }
  if (!out.length) warnings.push('No TRACK entries were found in the COLLECTION.');
  return { rows: out, warnings };
}
