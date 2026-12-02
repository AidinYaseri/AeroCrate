/**
 * Playlist exports for DJ software and sharing.
 * M3U8 (UTF-8 M3U) opens in Rekordbox, Serato and Traktor. Tracks imported from audio files carry
 * their real path; other tracks are listed with #EXTINF info and their web link so nothing is lost.
 */
import { formatTime } from './tempo';
import type { Track } from './types';

export interface HistoryEntry {
  trackId: string;
  /** ISO time the track started */
  at: string;
}

const pad = (n: number) => String(n).padStart(2, '0');
/** Local calendar date, "2026-11-10" (not UTC, so an evening gig keeps its own date). */
export function localDate(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
/** Local date and time, "2026-11-10 22:10:01", as shown in the app. */
export function localDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${localDate(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
/** The gig's date: when its first track played (local time), else today. */
export function gigDate(entries: HistoryEntry[], now = new Date()): string {
  const first = entries[0] ? new Date(entries[0].at) : now;
  return localDate(Number.isNaN(first.getTime()) ? now : first);
}

/** One line of text: a line break inside a name would start a new playlist entry or CSV row. */
const flat = (s: string) => s.replace(/[\r\n]+/g, ' ');
const name = (t: Track) => flat(`${t.artist || 'Unknown artist'} - ${t.title || 'Untitled'}${t.version ? ` (${t.version})` : ''}`);

/** A CSV cell, quoted when it holds a comma, quote or line break (\r too: Excel and our importer split rows on it). */
export function csvCell(v: string | number): string {
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Byte order mark so Excel on Windows reads a UTF-8 CSV as UTF-8 ("Röyksopp", not "RÃ¶yksopp"). */
export const CSV_BOM = '﻿';

/**
 * A file name Windows accepts. Drops only what Windows forbids (< > : " / \ | ? * and control
 * characters, trailing dots and spaces), so accented and non-Latin names are kept ("Café del Mar", "テクノ").
 */
export function safeFileName(fileName: string, fallback = 'export'): string {
  const cleaned = fileName.replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '');
  const stem = cleaned.replace(/\.[^.]*$/, '').trim();
  if (!stem || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(stem)) return fallback;
  return cleaned;
}

/** Extended M3U (UTF-8). */
export function toM3U(tracks: Track[], title = 'Aero Crate'): string {
  const lines = ['#EXTM3U', `#PLAYLIST:${title.replace(/[\r\n]+/g, ' ')}`];
  for (const t of tracks) {
    lines.push(`#EXTINF:${t.durationSec ?? -1},${name(t)}`);
    if (t.filePath) lines.push(flat(t.filePath));
    else if (t.externalUrl) lines.push(flat(t.externalUrl));
    else lines.push(`# not on this computer: ${name(t)}`);
  }
  return lines.join('\r\n') + '\r\n';
}

/** "21:04  Artist - Title (Version)" per line, for posting a tracklist. */
export function historyText(entries: HistoryEntry[], byId: Map<string, Track>, gigName = 'Tonight'): string {
  const rows = entries
    .map((e) => ({ e, t: byId.get(e.trackId) }))
    .filter((x): x is { e: HistoryEntry; t: Track } => !!x.t)
    .map(({ e, t }, i) => `${String(i + 1).padStart(2, '0')}. ${new Date(e.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}  ${name(t)}`);
  return [`${gigName} (${rows.length} tracks)`, ...rows].join('\n') + '\n';
}

export function historyCsv(entries: HistoryEntry[], byId: Map<string, Track>): string {
  const esc = csvCell;
  const lines = ['#,Played at,Artist,Title,Version,BPM,Key,Energy,Length'];
  let n = 0;
  for (const e of entries) {
    const t = byId.get(e.trackId);
    if (!t) continue;
    n++;
    lines.push([n, localDateTime(e.at), t.artist, t.title, t.version, t.bpm ?? '', t.camelot ?? t.keyRaw, t.energy ?? '', t.durationSec ? formatTime(t.durationSec) : ''].map(esc).join(','));
  }
  return lines.join('\r\n') + '\r\n';
}
