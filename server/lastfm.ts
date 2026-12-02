/**
 * Crowd data from Last.fm ("people who listen to X also play Y").
 * Docs checked Nov 2026: track.getSimilar and artist.getSimilar need only an api_key
 * (no user login). Terms: non-commercial use, credit + link to Last.fm, cache responses,
 * stay under a 100 MB data cap. We cache per track for 7 days in SQLite (a few KB each).
 */
import express from 'express';
import type { CrowdArtist, CrowdData, CrowdTrack } from '../shared/recommend';
import { looseKey } from '../shared/recommend';
import type { Store } from './store';

const API = 'https://ws.audioscrobbler.com/2.0/';
const TTL = 7 * 24 * 3600 * 1000;
let last = 0;

type Json = Record<string, unknown>;
const arr = (v: unknown): Json[] => (Array.isArray(v) ? (v as Json[]) : v && typeof v === 'object' ? [v as Json] : []);
const num = (v: unknown) => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
};
const str = (v: unknown) => (typeof v === 'string' ? v : '');

function image(v: unknown): string {
  const imgs = arr(v);
  const big = imgs.find((i) => i.size === 'large') ?? imgs[imgs.length - 1];
  return big ? str(big['#text']) : '';
}

/** Tolerant parsers: Last.fm documents XML; the JSON form mirrors it (single items may not be arrays). */
export function parseSimilarTracks(json: Json): CrowdTrack[] {
  const st = (json.similartracks ?? {}) as Json;
  return arr(st.track)
    .map((t) => ({
      title: str(t.name),
      artist: typeof t.artist === 'object' && t.artist ? str((t.artist as Json).name) : str(t.artist),
      match: Math.max(0, Math.min(1, num(t.match))),
      url: str(t.url) || undefined,
      imageUrl: image(t.image) || undefined,
    }))
    .filter((t) => t.title && t.artist);
}

export function parseSimilarArtists(json: Json): CrowdArtist[] {
  const sa = (json.similarartists ?? {}) as Json;
  return arr(sa.artist)
    .map((a) => ({ name: str(a.name), match: Math.max(0, Math.min(1, num(a.match))), url: str(a.url) || undefined }))
    .filter((a) => a.name);
}

export function parseTopTags(json: Json): Array<{ name: string; count: number }> {
  const tt = (json.toptags ?? {}) as Json;
  return arr(tt.tag)
    .map((t) => ({ name: str(t.name).trim(), count: num(t.count) }))
    .filter((t) => t.name)
    .sort((a, b) => b.count - a.count);
}

// Most specific first; the first crowd tag matching one of these becomes the genre.
const GENRES: Array<[RegExp, string]> = [
  [/^tech[- ]?house$/, 'Tech House'],
  [/^funky[- ]?house$/, 'Funky House'],
  [/^tropical[- ]?house$/, 'Tropical House'],
  [/^deep[- ]?house$/, 'Deep House'],
  [/^afro[- ]?house$/, 'Afro House'],
  [/^progressive[- ]?house$/, 'Progressive House'],
  [/^melodic[- ]?techno$/, 'Melodic Techno'],
  [/^(drum (and|n|&) bass|dnb|d&b|drum'?n'?bass)$/, 'Drum and Bass'],
  [/^(uk garage|ukg|2-?step)$/, 'UK Garage'],
  [/^jersey club$/, 'Jersey Club'],
  [/^(drill|uk drill|ny drill)$/, 'Drill'],
  [/^trap$/, 'Trap'],
  [/^phonk$/, 'Phonk'],
  [/^(rage|plugg|pluggnb)$/, 'Rage'],
  [/^(hip[- ]?hop|hiphop|rap|gangsta rap|southern rap|trap rap|cloud rap|emo rap)$/, 'Hip-Hop'],
  [/^(r&b|rnb|r and b|contemporary r&b)$/, 'R&B'],
  [/^(reggaeton|latin trap|urbano latino)$/, 'Reggaeton'],
  [/^(afrobeats?|afropop|amapiano)$/, 'Afrobeats'],
  [/^dancehall$/, 'Dancehall'],
  [/^dubstep$/, 'Dubstep'],
  [/^techno$/, 'Techno'],
  [/^house$/, 'House'],
  [/^(disco|nu[- ]?disco)$/, 'Disco'],
  [/^(edm|electro house|big room)$/, 'EDM'],
  [/^hyperpop$/, 'Hyperpop'],
  [/^(pop|dance-?pop|electropop)$/, 'Pop'],
  [/^reggae$/, 'Reggae'],
  [/^(rock|alternative rock|indie rock)$/, 'Rock'],
  [/^(indie|indie pop)$/, 'Indie'],
  [/^(electronic|electronica|dance)$/, 'Electronic'],
];
const MOODS: Array<[RegExp, string]> = [
  [/^(chill|chillout|mellow|relaxing|laid back|smooth)$/, 'chill'],
  [/^(party|club|banger|bangers|turn up|hype)$/, 'peak-time'],
  [/^(dark|sinister|eerie)$/, 'dark'],
  [/^(happy|upbeat|feel good|uplifting|fun)$/, 'uplifting'],
  [/^(sad|melancholic|melancholy|emotional)$/, 'sad'],
  [/^(aggressive|hard|heavy|hardcore)$/, 'aggressive'],
  [/^(summer|sunny|beach|tropical)$/, 'sunny'],
  [/^(sexy|sensual|romantic|love)$/, 'sexy'],
  [/^(energetic|euphoric|anthem)$/, 'euphoric'],
  [/^(late night|night|nocturnal)$/, 'late-night'],
  [/^(nostalgic|throwback|oldschool|old school)$/, 'nostalgic'],
];

/** Turn crowd tags into a DJ genre plus up to three mood tags. */
export function mapCrowdTags(tags: Array<{ name: string }>): { genre: string; moods: string[] } {
  const norm = tags.map((t) => t.name.toLowerCase().replace(/\s+/g, ' ').trim());
  let genre = '';
  for (const n of norm) {
    const g = GENRES.find(([re]) => re.test(n));
    if (g) {
      genre = g[1];
      break;
    }
  }
  const moods: string[] = [];
  for (const n of norm) {
    const m = MOODS.find(([re]) => re.test(n));
    if (m && !moods.includes(m[1])) moods.push(m[1]);
    if (moods.length >= 3) break;
  }
  return { genre, moods };
}

class CrowdError extends Error {
  constructor(message: string, public status = 502) {
    super(message);
  }
}

async function call(method: string, params: Record<string, string>, apiKey: string): Promise<Json> {
  const wait = 250 - (Date.now() - last); // stay well under Last.fm's limits
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  last = Date.now();
  const url = new URL(API);
  url.searchParams.set('method', method);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  url.searchParams.set('api_key', apiKey);
  url.searchParams.set('format', 'json');
  const res = await fetch(url, { headers: { 'User-Agent': 'AeroCrate/1.0 (local DJ planner)' } });
  const json = (await res.json().catch(() => ({}))) as Json;
  if (json.error) {
    const code = num(json.error);
    if (code === 10 || code === 26) throw new CrowdError('Last.fm rejected the API key. Check it on last.fm/api/accounts.', 401);
    if (code === 29) throw new CrowdError('Last.fm is rate-limiting requests. Try again in a minute.', 429);
    if (code === 6) return {}; // track/artist not found: no crowd data
    throw new CrowdError(`Last.fm error ${code}: ${str(json.message)}`);
  }
  if (!res.ok) throw new CrowdError(`Last.fm returned HTTP ${res.status}.`);
  return json;
}

export function createCrowdRouter(store: Store) {
  const r = express.Router();
  r.use(express.json());
  const key = () => store.getKV<string>('lastfm.apiKey') ?? '';

  r.get('/status', (_req, res) => {
    res.json({ configured: !!key(), source: 'Last.fm' });
  });

  r.put('/key', async (req, res, next) => {
    try {
      const k = String(req.body?.apiKey ?? '').trim();
      if (!/^[0-9a-f]{32}$/i.test(k)) throw new CrowdError('A Last.fm API key is 32 letters and numbers. Copy it from last.fm/api/accounts.', 400);
      await call('artist.getsimilar', { artist: 'Daft Punk', limit: '1' }, k); // validates the key
      store.setKV('lastfm.apiKey', k);
      res.json({ ok: true });
    } catch (e) {
      next(e);
    }
  });

  r.delete('/key', (_req, res) => {
    store.deleteKV('lastfm.apiKey');
    res.json({ ok: true });
  });

  r.get('/similar', async (req, res, next) => {
    try {
      const k = key();
      if (!k) throw new CrowdError('Connect Last.fm in Library → Settings to include what other listeners play.', 403);
      const artist = String(req.query.artist ?? '').split(/,|&| feat\.? /i)[0].trim();
      // Last.fm knows the plain song title: drop "(feat. …)", "[with …]" and " - Remix" style suffixes
      const title = String(req.query.title ?? '')
        .replace(/\s*[([](feat|ft|featuring|with)\b[^)\]]*[)\]]/gi, '')
        .replace(/\s+-\s+.*$/, '')
        .trim();
      if (!artist || !title) throw new CrowdError('Artist and title are needed.', 400);
      const cacheKey = `lastfm.cache:${looseKey(artist, title)}`;
      const hit = store.getKV<{ at: number; data: CrowdData }>(cacheKey);
      if (hit && Date.now() - hit.at < TTL) return void res.json({ ...hit.data, cached: true });
      const [tracks, artists] = await Promise.all([
        call('track.getsimilar', { artist, track: title, limit: '100', autocorrect: '1' }, k),
        call('artist.getsimilar', { artist, limit: '60', autocorrect: '1' }, k),
      ]);
      const data: CrowdData = {
        source: 'Last.fm',
        sourceUrl: `https://www.last.fm/music/${encodeURIComponent(artist)}/_/${encodeURIComponent(title)}`,
        similarTracks: parseSimilarTracks(tracks),
        similarArtists: parseSimilarArtists(artists),
      };
      store.setKV(cacheKey, { at: Date.now(), data });
      res.json(data);
    } catch (e) {
      next(e);
    }
  });

  /** Fill a track's missing genre and mood tags from Last.fm's crowd tags (track tags, then artist tags). */
  r.post('/tags/:id', async (req, res, next) => {
    try {
      const k = key();
      if (!k) throw new CrowdError('Connect Last.fm in Library → Settings first.', 403);
      const t = store.getTrack(String(req.params.id));
      if (!t) throw new CrowdError('Track not found.', 404);
      const artist = t.artist.split(/,|&| feat\.? /i)[0].trim();
      const title = t.title.replace(/\s*[([](feat|ft|featuring|with)\b[^)\]]*[)\]]/gi, '').replace(/\s+-\s+.*$/, '').trim();
      let tags = artist && title ? parseTopTags(await call('track.gettoptags', { artist, track: title, autocorrect: '1' }, k)) : [];
      let from = 'track';
      if (tags.length < 2 && artist) {
        tags = parseTopTags(await call('artist.gettoptags', { artist, autocorrect: '1' }, k));
        from = 'artist';
      }
      const { genre, moods } = mapCrowdTags(tags);
      const updated = store.applyCrowdTags(t.id, genre, moods);
      res.json({ genre, moods, from, changed: !!updated, tags: tags.slice(0, 8).map((x) => x.name) });
    } catch (e) {
      next(e);
    }
  });

  // Your own thumbs up/down on transitions
  r.get('/feedback', (_req, res) => {
    res.json(store.getKV<Record<string, number>>('feedback') ?? {});
  });
  r.put('/feedback', (req, res) => {
    const k = String(req.body?.key ?? '');
    const v = Number(req.body?.value);
    if (!k.includes('>') || ![-1, 0, 1].includes(v)) return void res.status(400).json({ error: 'Bad feedback.' });
    const all = store.getKV<Record<string, number>>('feedback') ?? {};
    if (v === 0) delete all[k];
    else all[k] = v;
    store.setKV('feedback', all);
    res.json(all);
  });

  return r;
}
