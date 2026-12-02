/**
 * External discovery provider: Apple iTunes Search API.
 * Verified against https://performance-partners.apple.com/search-api (Nov 2026):
 *   GET https://itunes.apple.com/search?term=...&media=music&entity=song&limit=..&country=..
 *   GET https://itunes.apple.com/lookup?id=<artistId>&entity=song&limit=200
 *   No API key. Roughly 20 calls/minute. Song results include artistName, trackName,
 *   collectionName, primaryGenreName, trackTimeMillis, artworkUrl100, trackViewUrl,
 *   previewUrl, releaseDate. It does NOT supply BPM, key or energy, so we never show them.
 */
import type { ExternalResult } from '../shared/types';
import { splitTitleVersion } from '../shared/normalize';

export const PROVIDER_NAME = 'Apple iTunes Search';

type Raw = Record<string, unknown>;
const cache = new Map<string, { at: number; data: unknown }>();
let lastCalls: number[] = [];
const CACHE_MS = 30 * 60_000;

/** GET an Apple URL with caching and a shared ~18 requests/minute limiter. */
async function appleGet(url: URL): Promise<Raw[]> {
  const key = url.toString();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.data as Raw[];
  const now = Date.now();
  lastCalls = lastCalls.filter((t) => now - t < 60_000);
  if (lastCalls.length >= 18) throw Object.assign(new Error('Apple limits searches to about 20 per minute. Wait a moment and try again.'), { status: 429 });
  lastCalls.push(now);
  const res = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': 'AeroCrate/1.0 (local DJ planner)' } });
  if (res.status === 403 || res.status === 429) throw Object.assign(new Error('Apple is limiting requests right now. Wait a minute and try again.'), { status: 429 });
  if (!res.ok) throw new Error(`Apple search returned HTTP ${res.status}.`);
  const json = (await res.json()) as { results?: Raw[] };
  const data = json.results ?? [];
  cache.set(key, { at: Date.now(), data });
  return data;
}

function toResult(r: Raw): ExternalResult {
  const { title, version } = splitTitleVersion(String(r.trackName ?? ''));
  const art = typeof r.artworkUrl100 === 'string' ? r.artworkUrl100.replace('100x100bb', '300x300bb') : undefined;
  const year = typeof r.releaseDate === 'string' ? Number(r.releaseDate.slice(0, 4)) : undefined;
  return {
    externalId: String(r.trackId ?? `${r.artistName}-${r.trackName}`),
    source: PROVIDER_NAME,
    artist: String(r.artistName ?? ''),
    title,
    version,
    album: typeof r.collectionName === 'string' ? r.collectionName : undefined,
    genre: typeof r.primaryGenreName === 'string' ? r.primaryGenreName : undefined,
    durationSec: typeof r.trackTimeMillis === 'number' ? Math.round(r.trackTimeMillis / 1000) : undefined,
    artworkUrl: art,
    url: String(r.trackViewUrl ?? ''),
    previewUrl: typeof r.previewUrl === 'string' ? r.previewUrl : undefined,
    releaseYear: year && Number.isFinite(year) ? year : undefined,
  };
}

export async function searchItunes(term: string, country = 'US', limit = 25): Promise<ExternalResult[]> {
  const q = term.trim();
  if (!q) return [];
  const url = new URL('https://itunes.apple.com/search');
  url.searchParams.set('term', q);
  url.searchParams.set('media', 'music');
  url.searchParams.set('entity', 'song');
  url.searchParams.set('limit', String(limit));
  url.searchParams.set('country', country);
  return (await appleGet(url)).filter((r) => r.kind === 'song' || r.wrapperType === 'track').map(toResult);
}

/**
 * An artist's own songs (up to 200). Search ranking often puts karaoke/cover versions above
 * the original, so this is the fallback for finding the real recording.
 */
export async function artistSongs(artist: string, country = 'US'): Promise<ExternalResult[]> {
  const find = new URL('https://itunes.apple.com/search');
  find.searchParams.set('term', artist);
  find.searchParams.set('media', 'music');
  find.searchParams.set('entity', 'musicArtist');
  find.searchParams.set('limit', '3');
  find.searchParams.set('country', country);
  const artists = await appleGet(find);
  const want = artist.toLowerCase().replace(/[^a-z0-9]+/g, '');
  const best = artists.find((a) => String(a.artistName ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '') === want) ?? artists[0];
  if (!best?.artistId) return [];
  const look = new URL('https://itunes.apple.com/lookup');
  look.searchParams.set('id', String(best.artistId));
  look.searchParams.set('entity', 'song');
  look.searchParams.set('limit', '200');
  look.searchParams.set('country', country);
  return (await appleGet(look)).filter((r) => r.wrapperType === 'track').map(toResult);
}
