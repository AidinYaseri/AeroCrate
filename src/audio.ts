/** Browser-side audio helpers: decoding, analysis in a worker, and identifying files. */
import type { AnalysisResult } from '../shared/analysis';
import { splitTitleVersion } from '../shared/normalize';
import { splitSpotifyTitle } from '../shared/spotify';

const DECODE_RATE = 22050;

/** Decode any browser-supported audio (MP3, WAV, FLAC, AAC/M4A, OGG) to mono PCM. */
export async function decodeToMono(data: ArrayBuffer): Promise<{ samples: Float32Array; sampleRate: number }> {
  const ctx = new OfflineAudioContext(1, 1, DECODE_RATE);
  const buf = await ctx.decodeAudioData(data);
  const n = buf.length;
  const out = new Float32Array(n);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const ch = buf.getChannelData(c);
    for (let i = 0; i < n; i++) out[i] += ch[i] / buf.numberOfChannels;
  }
  return { samples: out, sampleRate: buf.sampleRate };
}

let worker: Worker | null = null;
let nextId = 1;
const waiting = new Map<number, { resolve: (r: AnalysisResult) => void; reject: (e: Error) => void }>();

function getWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (e: MessageEvent<{ id: number; result?: AnalysisResult; error?: string }>) => {
    const w = waiting.get(e.data.id);
    if (!w) return;
    waiting.delete(e.data.id);
    if (e.data.result) w.resolve(e.data.result);
    else w.reject(new Error(e.data.error ?? 'Analysis failed'));
  };
  return worker;
}

/** Analyse decoded audio in the background worker. */
export function analyzeInWorker(samples: Float32Array, sampleRate: number): Promise<AnalysisResult> {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    getWorker().postMessage({ id, samples, sampleRate }, [samples.buffer]);
  });
}

/** Decode + analyse an audio file or fetched bytes. */
export async function analyzeBytes(data: ArrayBuffer): Promise<AnalysisResult> {
  const { samples, sampleRate } = await decodeToMono(data);
  return analyzeInWorker(samples, sampleRate);
}

/* ---------- identifying files ---------- */

function decodeText(bytes: Uint8Array, enc: number): string {
  const strip = (s: string) => s.replace(/\u0000+$/g, '').split('\u0000')[0].trim();
  if (enc === 0) return strip(new TextDecoder('latin1').decode(bytes));
  if (enc === 3) return strip(new TextDecoder('utf-8').decode(bytes));
  if (enc === 2) return strip(new TextDecoder('utf-16be').decode(bytes));
  // enc 1: UTF-16 with BOM
  const le = bytes[0] === 0xff && bytes[1] === 0xfe;
  return strip(new TextDecoder(le ? 'utf-16le' : 'utf-16be').decode(bytes.subarray(2)));
}

/** Tags we understand from MP3 (ID3v2), FLAC (Vorbis comments) and WAV (RIFF INFO). */
export interface FileTags {
  artist?: string;
  title?: string;
  album?: string;
  genre?: string;
  bpm?: number;
  key?: string;
  picture?: { mime: string; data: Uint8Array };
}

const u32be = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const u32le = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

/** ID3 genre "(17)" or "17" style references -> name for the few dance-relevant IDs; otherwise text as-is. */
function cleanGenre(g: string): string {
  const m = /^\(?(\d+)\)?$/.exec(g.trim());
  if (!m) return g.replace(/^\(\d+\)/, '').trim();
  const ids: Record<string, string> = { '18': 'Techno', '35': 'House', '52': 'Electronic', '26': 'Ambient', '16': 'Reggae', '7': 'Hip-Hop', '13': 'Pop', '3': 'Dance' };
  return ids[m[1]] ?? '';
}

/** Read an ID3v2.3 / v2.4 tag at the start of an MP3. */
export function readId3(buf: ArrayBuffer): FileTags {
  const b = new Uint8Array(buf);
  if (b.length < 10 || b[0] !== 0x49 || b[1] !== 0x44 || b[2] !== 0x33) return {};
  const major = b[3];
  if (major !== 3 && major !== 4) return {};
  const syncsafe = (o: number) => (b[o] << 21) | (b[o + 1] << 14) | (b[o + 2] << 7) | b[o + 3];
  const size = syncsafe(6);
  let p = 10;
  if (b[5] & 0x40) p += major === 4 ? syncsafe(10) : u32be(b, 10) + 4;
  const end = Math.min(b.length, 10 + size);
  const out: FileTags = {};
  while (p + 10 <= end) {
    const id = String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]);
    if (!/^[A-Z0-9]{4}$/.test(id)) break;
    const fsize = major === 4 ? syncsafe(p + 4) : u32be(b, p + 4);
    if (fsize <= 0 || p + 10 + fsize > end) break;
    const body = b.subarray(p + 10, p + 10 + fsize);
    const text = () => decodeText(body.subarray(1), body[0]);
    if (id === 'TIT2') out.title = text();
    else if (id === 'TPE1') out.artist = text();
    else if (id === 'TALB') out.album = text();
    else if (id === 'TCON') out.genre = cleanGenre(text()) || undefined;
    else if (id === 'TBPM') {
      const n = Number(text().replace(',', '.'));
      if (n > 40 && n < 250) out.bpm = n;
    } else if (id === 'TKEY') out.key = text() || undefined;
    else if (id === 'APIC' && !out.picture) {
      // enc, mime\0, picture type, description\0 (in enc), data
      const enc = body[0];
      let q = 1;
      while (q < body.length && body[q] !== 0) q++;
      const mime = new TextDecoder('latin1').decode(body.subarray(1, q)) || 'image/jpeg';
      q += 2; // null + picture type
      if (enc === 1 || enc === 2) {
        while (q + 1 < body.length && !(body[q] === 0 && body[q + 1] === 0)) q += 2;
        q += 2;
      } else {
        while (q < body.length && body[q] !== 0) q++;
        q += 1;
      }
      if (q < body.length) out.picture = { mime: mime.includes('/') ? mime : `image/${mime.toLowerCase()}`, data: body.slice(q) };
    }
    p += 10 + fsize;
  }
  return out;
}

/** Read Vorbis comments (+ first PICTURE block) from a FLAC file. */
export function readFlac(buf: ArrayBuffer): FileTags {
  const b = new Uint8Array(buf);
  if (b.length < 8 || String.fromCharCode(b[0], b[1], b[2], b[3]) !== 'fLaC') return {};
  const out: FileTags = {};
  let p = 4;
  for (let guard = 0; guard < 64 && p + 4 <= b.length; guard++) {
    const last = (b[p] & 0x80) !== 0;
    const type = b[p] & 0x7f;
    const len = (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3];
    const body = b.subarray(p + 4, Math.min(b.length, p + 4 + len));
    if (type === 4 && body.length >= 8) {
      const td = new TextDecoder('utf-8');
      let q = 4 + u32le(body, 0); // skip vendor string
      const count = u32le(body, q);
      q += 4;
      for (let i = 0; i < count && q + 4 <= body.length; i++) {
        const l = u32le(body, q);
        const s = td.decode(body.subarray(q + 4, q + 4 + l));
        q += 4 + l;
        const eq = s.indexOf('=');
        if (eq < 0) continue;
        const k = s.slice(0, eq).toUpperCase();
        const v = s.slice(eq + 1).trim();
        if (!v) continue;
        if (k === 'TITLE') out.title = v;
        else if (k === 'ARTIST' && !out.artist) out.artist = v;
        else if (k === 'ALBUM') out.album = v;
        else if (k === 'GENRE') out.genre = v;
        else if (k === 'BPM' || k === 'TEMPO') {
          const n = Number(v.replace(',', '.'));
          if (n > 40 && n < 250) out.bpm = n;
        } else if (k === 'INITIALKEY' || k === 'KEY') out.key = v;
      }
    } else if (type === 6 && !out.picture && body.length > 32) {
      let q = 4;
      const mlen = u32be(body, q);
      const mime = new TextDecoder('latin1').decode(body.subarray(q + 4, q + 4 + mlen));
      q += 4 + mlen;
      q += 4 + u32be(body, q); // description
      q += 16; // width, height, depth, colours
      const dlen = u32be(body, q);
      q += 4;
      if (q + dlen <= body.length) out.picture = { mime: mime || 'image/jpeg', data: body.slice(q, q + dlen) };
    }
    p += 4 + len;
    if (last) break;
  }
  return out;
}

/** Read RIFF LIST/INFO tags (IART, INAM, IGNR, IPRD) from a WAV file. */
export function readWavInfo(buf: ArrayBuffer): FileTags {
  const b = new Uint8Array(buf);
  const str = (o: number, n: number) => String.fromCharCode(...b.subarray(o, o + n));
  if (b.length < 12 || str(0, 4) !== 'RIFF' || str(8, 4) !== 'WAVE') return {};
  const out: FileTags = {};
  let p = 12;
  while (p + 8 <= b.length) {
    const id = str(p, 4);
    const len = u32le(b, p + 4);
    if (id === 'LIST' && str(p + 8, 4) === 'INFO') {
      let q = p + 12;
      const end = Math.min(b.length, p + 8 + len);
      while (q + 8 <= end) {
        const sub = str(q, 4);
        const sl = u32le(b, q + 4);
        const v = new TextDecoder('utf-8').decode(b.subarray(q + 8, q + 8 + sl)).replace(/\u0000+$/g, '').trim();
        if (sub === 'IART') out.artist = v;
        else if (sub === 'INAM') out.title = v;
        else if (sub === 'IGNR') out.genre = v;
        else if (sub === 'IPRD') out.album = v;
        q += 8 + sl + (sl % 2);
      }
    }
    if (id === 'data' && p + 8 + len > b.length) break; // tags after a big data chunk aren't in this slice
    p += 8 + len + (len % 2);
  }
  return out;
}

/** Read whatever tags the file format carries. */
export function readTags(head: ArrayBuffer): FileTags {
  const b = new Uint8Array(head, 0, Math.min(12, head.byteLength));
  const sig = String.fromCharCode(...b.subarray(0, 4));
  if (sig === 'fLaC') return readFlac(head);
  if (sig === 'RIFF') return readWavInfo(head);
  return readId3(head);
}

/** Shrink embedded cover art to a small JPEG data URL (keeps the database small). */
export async function thumbnailFromPicture(pic: FileTags['picture'], size = 160): Promise<string> {
  if (!pic || typeof createImageBitmap === 'undefined') return '';
  try {
    const bmp = await createImageBitmap(new Blob([new Uint8Array(pic.data)], { type: pic.mime }));
    const scale = size / Math.max(bmp.width, bmp.height);
    const w = Math.max(1, Math.round(bmp.width * Math.min(1, scale)));
    const h = Math.max(1, Math.round(bmp.height * Math.min(1, scale)));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.getContext('2d')?.drawImage(bmp, 0, 0, w, h);
    bmp.close();
    return canvas.toDataURL('image/jpeg', 0.82);
  } catch {
    return '';
  }
}

/** "01 - Artist - Title (Extended Mix).mp3" -> { artist, title, version } */
export function parseFileName(name: string): { artist: string; title: string; version: string } {
  let s = name.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/_/g, ' ').trim();
  s = s.replace(/^\d{1,3}\s*[-.)]\s*/, ''); // leading track number
  const i = s.indexOf(' - ');
  if (i < 0) return { artist: '', ...splitTitleVersion(s) };
  const artist = s.slice(0, i).trim();
  const rest = s.slice(i + 3).trim();
  const paren = splitTitleVersion(rest);
  return { artist, ...(paren.version ? paren : splitSpotifyTitle(rest)) };
}

/** Best guess of artist / title / version for a file, preferring ID3 tags over the name. */
export function identifyFile(name: string, head: ArrayBuffer): { artist: string; title: string; version: string } {
  const fromName = parseFileName(name);
  const tag = readTags(head);
  if (tag.title) {
    const tv = splitTitleVersion(tag.title).version ? splitTitleVersion(tag.title) : splitSpotifyTitle(tag.title);
    return { artist: tag.artist || fromName.artist, title: tv.title, version: tv.version || fromName.version };
  }
  return fromName;
}
