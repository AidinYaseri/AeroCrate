import express, { type NextFunction, type Request, type Response } from 'express';
import { existsSync } from 'node:fs';
import { extname } from 'node:path';
import { normalizeKey } from '../shared/camelot';
import { csvToTracks, rekordboxToTracks } from '../shared/importers';
import { matchKey, type TrackInput } from '../shared/normalize';
import type { Settings } from '../shared/types';
import { PROVIDER_NAME, artistSongs, searchItunes } from './provider';
import { createCrowdRouter } from './lastfm';
import { createSpotifyRouter } from './spotify';
import { createLiveRouter, LiveLink } from './live';
import { AUDIO_FILE_RE, type Store } from './store';

type Handler = (req: Request, res: Response) => unknown;
const wrap = (fn: Handler) => async (req: Request, res: Response, next: NextFunction) => {
  try {
    const out = await fn(req, res);
    if (out !== undefined && !res.headersSent) res.json(out);
  } catch (e) {
    next(e);
  }
};

const LOCAL_NAMES = new Set(['localhost', '127.0.0.1', '[::1]']);
/** Is `origin` (e.g. "http://localhost:4870") this server itself, reached on `port`? */
function isLocalOrigin(origin: string, port: number | undefined): boolean {
  try {
    const u = new URL(origin);
    return u.protocol === 'http:' && LOCAL_NAMES.has(u.hostname) && Number(u.port || 80) === port && u.username === '' && u.password === '';
  } catch {
    return false;
  }
}

/**
 * Only this PC's own app may use the API. Blocks DNS rebinding (a foreign Host header) and
 * cross-site requests from web pages (form posts, fetches): changes need a same-origin JSON request.
 * Plain GETs stay open to top-level navigation so the Spotify login can redirect back to /api/spotify/callback.
 */
export function localOnly(req: Request, res: Response, next: NextFunction) {
  const port = req.socket.localPort;
  const deny = (why: string) => void res.status(403).json({ error: `Blocked: ${why}. Aero Crate only accepts requests from its own window.` });
  if (!isLocalOrigin(`http://${req.headers.host ?? ''}`, port)) return deny('unknown host');
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  const origin = req.headers.origin;
  if (origin !== undefined && !isLocalOrigin(origin, port)) return deny('request from another site');
  const site = req.headers['sec-fetch-site'];
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return deny('request from another site');
  const type = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') return deny('changes must be sent as JSON');
  next();
}

export { AUDIO_FILE_RE };

/** Client input never chooses a track id: an id would overwrite whichever track already has it. */
function withoutId(input: unknown): TrackInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const { id: _id, ...rest } = input as TrackInput;
  void _id;
  return rest;
}

export function createApi(store: Store, port = Number(process.env.PORT ?? 4870), live: LiveLink = new LiveLink(store)) {
  const api = express.Router();
  api.use(localOnly);
  const spotify = createSpotifyRouter(store, port);
  live.lookupSpotify = spotify.lookupTrack;
  api.use('/spotify', spotify);
  api.use('/live', createLiveRouter(live));
  api.use('/crowd', createCrowdRouter(store));
  // A whole rekordbox collection export (tempo and cue lines included) can be far bigger than other requests.
  const json = express.json({ limit: '25mb' });
  const bigJson = express.json({ limit: '250mb' });
  api.use((req, res, next) => (req.path === '/import/rekordbox' ? bigJson : json)(req, res, next));

  api.get('/tracks', wrap(() => store.listTracks()));
  /** Stream a track's own audio file (desktop app; only paths saved for that track). Supports seeking. */
  api.get('/audio/:id', (req, res) => {
    const t = store.getTrack(String(req.params.id));
    if (!t?.filePath || !AUDIO_FILE_RE.test(extname(t.filePath)) || !existsSync(t.filePath)) return void res.status(404).json({ error: 'The audio file for this track wasn’t found. It may have been moved or deleted.' });
    res.sendFile(t.filePath, { dotfiles: 'allow', headers: { 'Cache-Control': 'no-store' } });
  });
  api.get('/artwork/:id', (req, res) => {
    const art = store.getArtwork(String(req.params.id));
    if (!art) return void res.status(404).end();
    res.setHeader('Content-Type', art.mime);
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    res.end(Buffer.from(art.data));
  });
  api.post('/tracks', wrap((req) => {
    const input = withoutId(req.body);
    if (!input.artist && !input.title) throw Object.assign(new Error('Enter at least an artist or a title.'), { status: 400 });
    const { added, skipped, results } = store.addTracks([input], 'manual');
    if (skipped) throw Object.assign(new Error('That track is already in your library.'), { status: 409 });
    // A duplicate may fill missing metadata instead of adding a new row.
    // Return that updated track too, so the request always receives a response.
    return added[0] ?? store.getTrack(results[0].id);
  }));
  api.patch('/tracks/:id', wrap((req, res) => {
    const t = store.updateTrack(String(req.params.id), req.body ?? {});
    if (!t) return res.status(404).json({ error: 'Track not found.' });
    return t;
  }));
  api.delete('/tracks/:id', wrap((req) => {
    store.deleteTrack(String(req.params.id));
    return { ok: true };
  }));
  api.post('/tracks/played', wrap((req) => {
    const { ids, played } = req.body as { ids: string[]; played: boolean };
    store.setPlayed(ids ?? [], !!played);
    return { ok: true };
  }));
  api.post('/tracks/reset-played', wrap(() => {
    store.resetPlayed();
    return { ok: true };
  }));
  api.post('/library/clear', wrap(() => {
    store.clearTracks();
    return { ok: true };
  }));

  api.post('/import/csv', wrap((req) => {
    const { rows, warnings } = csvToTracks(String(req.body?.text ?? ''));
    const { added, skipped, merged } = store.addTracks(rows, 'csv');
    if (merged) warnings.push(`${merged} track${merged > 1 ? 's' : ''} already in your library got missing details (BPM, key, energy…) filled in.`);
    if (skipped) warnings.push(`${skipped} duplicate${skipped > 1 ? 's' : ''} already in your library ${skipped > 1 ? 'were' : 'was'} skipped.`);
    return { added: added.length, warnings };
  }));
  api.post('/import/rekordbox', wrap((req) => {
    const { rows, warnings } = rekordboxToTracks(String(req.body?.text ?? ''));
    const { added, skipped, merged } = store.addTracks(rows, 'rekordbox');
    if (merged) warnings.push(`${merged} track${merged > 1 ? 's' : ''} already in your library (e.g. from Spotify) got BPM, key and other missing details filled in.`);
    if (skipped) warnings.push(`${skipped} duplicate${skipped > 1 ? 's' : ''} skipped.`);
    return { added: added.length, warnings };
  }));

  api.get('/wishlist', wrap(() => store.listWishlist()));
  api.post('/wishlist', wrap((req) => store.addWishlist(req.body)));
  api.delete('/wishlist/:id', wrap((req) => {
    store.deleteWishlist(String(req.params.id));
    return { ok: true };
  }));

  api.get('/sets', wrap(() => store.listSets()));
  api.post('/sets', wrap((req) => store.saveSet(req.body)));
  api.delete('/sets/:id', wrap((req) => {
    store.deleteSet(String(req.params.id));
    return { ok: true };
  }));

  api.get('/settings', wrap(() => store.getSettings()));
  api.put('/settings', wrap((req) => store.saveSettings(req.body as Partial<Settings>)));

  api.get('/provider/search', wrap(async (req, res) => {
    if (!store.getSettings().providerEnabled) return res.status(403).json({ error: `Connect ${PROVIDER_NAME} in Library → Settings first.` });
    const q = String(req.query.q ?? '');
    const country = String(req.query.country ?? 'US').slice(0, 2).toUpperCase();
    return { source: PROVIDER_NAME, results: await searchItunes(q, country) };
  }));

  // ----- tonight's history (what you played, in order) -----
  api.get('/history', wrap(() => store.getHistory()));
  api.post('/history', wrap((req) => {
    const trackId = String(req.body?.trackId ?? '');
    if (!store.getTrack(trackId)) throw Object.assign(new Error('Track not found.'), { status: 404 });
    return store.appendHistory(trackId);
  }));
  api.delete('/history/:index', wrap((req) => {
    const list = store.getHistory();
    const i = Number(req.params.index);
    if (!Number.isInteger(i) || i < 0 || i >= list.length) throw Object.assign(new Error('That history entry doesn’t exist.'), { status: 400 });
    list.splice(i, 1);
    store.setHistory(list);
    return list;
  }));
  /** New gig: clear the history and every "played" flag. */
  api.post('/history/new-gig', wrap(() => {
    store.setHistory([]);
    store.resetPlayed();
    return [];
  }));

  // ----- audio files (tags read in the browser; audio never leaves it) -----
  api.post('/import/files', wrap((req) => {
    const rows = (Array.isArray(req.body?.rows) ? req.body.rows : []).map(withoutId);
    if (!rows.length) throw Object.assign(new Error('No files to import.'), { status: 400 });
    return { results: store.addTracks(rows.slice(0, 500), 'file').results };
  }));

  // ----- deleting -----
  api.post('/tracks/delete', wrap((req) => {
    const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(String);
    return { deleted: store.deleteTracks(ids) };
  }));
  api.post('/library/delete-source', wrap((req) => {
    const source = String(req.body?.source ?? '');
    if (!['demo', 'csv', 'rekordbox', 'manual', 'spotify', 'file', 'serato'].includes(source)) throw Object.assign(new Error('Unknown source.'), { status: 400 });
    return { deleted: store.deleteBySource(source) };
  }));
  api.post('/library/delete-crate', wrap((req) => {
    const crate = String(req.body?.crate ?? '');
    if (!crate) throw Object.assign(new Error('Which crate?'), { status: 400 });
    return store.deleteCrate(crate, !!req.body?.deleteTracks);
  }));

  // ----- audio analysis -----
  api.post('/tracks/:id/analysis', wrap((req, res) => {
    const { bpm, camelot, energy, overwrite } = (req.body ?? {}) as { bpm?: number; camelot?: string; energy?: number; overwrite?: boolean };
    const key = camelot ? normalizeKey(camelot) : null;
    const t = store.applyAnalysis(String(req.params.id), { bpm: Number(bpm) || null, camelot: key, energy: Number(energy) || null }, !!overwrite);
    if (!t) return res.status(404).json({ error: 'Track not found.' });
    return t;
  }));

  /** Find Apple's 30-second preview for a track (used to analyse tracks you don't have as files). */
  api.get('/provider/preview', wrap(async (req, res) => {
    if (!store.getSettings().providerEnabled) return res.status(403).json({ error: `Turn on ${PROVIDER_NAME} in Library → Settings to analyse previews.` });
    const artist = String(req.query.artist ?? '');
    // Plain song title: drop "(feat. …)", "[with …]" and " - Bonus Track" style endings
    const title = String(req.query.title ?? '')
      .replace(/\s*[([](feat|ft|featuring|with)\b[^)\]]*[)\]]/gi, '')
      .replace(/\s+-\s+.*$/, '')
      .trim();
    const version = String(req.query.version ?? '');
    const firstArtist = artist.split(/,|&| feat/i)[0].trim();
    const want = matchKey({ artist, title, version: '' }).split('|');
    const pick = (results: Awaited<ReturnType<typeof searchItunes>>) =>
      results
        .filter((r) => r.previewUrl && !/karaoke|originally performed|tribute|instrumental/i.test(`${r.title} ${r.version} ${r.artist}`))
        .map((r) => {
          const k = matchKey({ artist: r.artist, title: r.title, version: '' }).split('|');
          const artistOk = k[0] === want[0] || k[0].includes(want[0]) || want[0].includes(k[0]);
          const titleOk = k[1] === want[1] || k[1].startsWith(want[1]) || want[1].startsWith(k[1]);
          const versionOk = !version || (r.version || '').toLowerCase().includes(version.toLowerCase().replace(/ mix$/, ''));
          return { r, score: (artistOk ? 2 : 0) + (titleOk ? 2 : 0) + (versionOk ? 1 : 0) };
        })
        .filter((x) => x.score >= 4)
        .sort((a, b) => b.score - a.score);
    let scored = pick(await searchItunes(`${firstArtist} ${title}`.trim(), 'US', 25));
    // Search often ranks covers above the original: fall back to the artist's own catalogue
    if (!scored.length && firstArtist) scored = pick(await artistSongs(firstArtist));
    if (!scored.length) return res.status(404).json({ error: 'No matching Apple preview found.' });
    const best = scored[0].r;
    return { previewUrl: best.previewUrl, artist: best.artist, title: best.title, version: best.version, url: best.url, exactVersion: scored[0].score === 5 };
  }));

  /** Proxy Apple preview audio so the browser can decode it (Apple's audio host doesn't allow cross-origin reads). */
  api.get('/provider/preview-audio', wrap(async (req, res) => {
    if (!store.getSettings().providerEnabled) return res.status(403).json({ error: 'Apple previews are turned off.' });
    let u: URL;
    try {
      u = new URL(String(req.query.url ?? ''));
    } catch {
      return res.status(400).json({ error: 'Bad preview URL.' });
    }
    if (u.protocol !== 'https:' || !/(^|\.)(itunes\.apple\.com|mzstatic\.com|apple\.com)$/.test(u.hostname)) return res.status(400).json({ error: 'Only Apple preview URLs are allowed.' });
    const r = await fetch(u);
    if (!r.ok) return res.status(502).json({ error: `Apple returned HTTP ${r.status} for the preview.` });
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 8 * 1024 * 1024) return res.status(502).json({ error: 'Preview file is unexpectedly large.' });
    res.setHeader('Content-Type', r.headers.get('content-type') ?? 'audio/mp4');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.end(buf);
    return undefined;
  }));

  api.use((err: Error & { status?: number }, _req: Request, res: Response, _next: NextFunction) => {
    void _next;
    res.status(err.status ?? 500).json({ error: err.message || 'Something went wrong.' });
  });
  return api;
}
