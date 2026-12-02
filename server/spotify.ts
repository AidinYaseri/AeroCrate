/**
 * Spotify login (Authorization Code with PKCE, no client secret) and library import.
 * Tokens stay on this computer in the SQLite settings table and are never sent to the browser.
 */
import { createHash, randomBytes } from 'node:crypto';
import express, { type Request, type Response } from 'express';
import {
  LIKED_SONGS_CRATE,
  LIKED_SONGS_ID,
  SPOTIFY_SCOPES,
  isValidClientId,
  mapSpotifyEntry,
  playlistSummaries,
  summarisePlaylist,
  type SpotifyListEntry,
  type SpotifyTrackObject,
} from '../shared/spotify';
import type { TrackInput } from '../shared/normalize';
import type { Store } from './store';

const ACCOUNTS = 'https://accounts.spotify.com';
const API = 'https://api.spotify.com/v1';

interface SpotifyAuth {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  userId: string;
  displayName: string;
}

export function base64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** RFC 7636 S256 code challenge. */
export function codeChallenge(verifier: string): string {
  return base64url(createHash('sha256').update(verifier).digest());
}

export function newVerifier(): string {
  return base64url(randomBytes(48)); // 64 chars, within the 43-128 range
}

/** Only send the browser back to this app (never to an arbitrary site). */
export function safeReturnTo(raw: unknown, port: number): string {
  const allowed = [`http://localhost:${port}`, `http://127.0.0.1:${port}`];
  return typeof raw === 'string' && allowed.includes(raw) ? raw : allowed[0];
}

class SpotifyError extends Error {
  constructor(message: string, public status = 502) {
    super(message);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function createSpotifyRouter(store: Store, port: number) {
  const router = express.Router();
  const redirectUri = `http://127.0.0.1:${port}/api/spotify/callback`;
  const pending = new Map<string, { verifier: string; returnTo: string; at: number }>();

  const clientId = () => store.getKV<string>('spotify.clientId') ?? '';
  const auth = () => store.getKV<SpotifyAuth>('spotify.auth');

  async function tokenRequest(body: Record<string, string>) {
    const res = await fetch(`${ACCOUNTS}/api/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new SpotifyError(`Spotify refused the login (${String(json.error_description ?? json.error ?? res.status)}).`, 401);
    return json as { access_token: string; refresh_token?: string; expires_in: number };
  }

  async function accessToken(force = false): Promise<string> {
    const a = auth();
    if (!a) throw new SpotifyError('Spotify isn’t connected. Click Connect Spotify in Library → Import.', 401);
    if (!force && a.expiresAt - Date.now() > 60_000) return a.accessToken;
    const t = await tokenRequest({ grant_type: 'refresh_token', refresh_token: a.refreshToken, client_id: clientId() });
    const next: SpotifyAuth = { ...a, accessToken: t.access_token, refreshToken: t.refresh_token ?? a.refreshToken, expiresAt: Date.now() + t.expires_in * 1000 };
    store.setKV('spotify.auth', next);
    return next.accessToken;
  }

  /** GET a Web API URL with token refresh and one polite retry on 429. */
  async function api<T>(pathOrUrl: string, attempt = 0): Promise<T> {
    const url = pathOrUrl.startsWith('http') ? pathOrUrl : `${API}${pathOrUrl}`;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${await accessToken(attempt === 1)}` } });
    if (res.status === 401 && attempt === 0) return api<T>(pathOrUrl, 1);
    if (res.status === 429) {
      const wait = Number(res.headers.get('Retry-After') ?? '5');
      if (attempt < 2 && wait <= 10) {
        await sleep(wait * 1000);
        return api<T>(pathOrUrl, attempt + 2);
      }
      throw new SpotifyError(`Spotify is rate-limiting this app. Try again in about ${Math.ceil(wait / 60)} minute(s).`, 429);
    }
    if (res.status === 403) {
      const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      throw new SpotifyError(`Spotify blocked this request: ${body.error?.message ?? 'forbidden'}. Development-mode apps need the app owner to have Premium, and your account must be added under User Management.`, 403);
    }
    if (!res.ok) throw new SpotifyError(`Spotify returned HTTP ${res.status} for ${new URL(url).pathname}.`);
    return (await res.json()) as T;
  }

  async function paged<T>(first: string, max = 5000): Promise<T[]> {
    const out: T[] = [];
    let next: string | null = first;
    while (next && out.length < max) {
      const page: { items: T[]; next: string | null } = await api(next);
      out.push(...page.items);
      next = page.next;
    }
    return out;
  }

  router.get('/status', (_req, res) => {
    const a = auth();
    res.json({ clientId: clientId(), connected: !!a, displayName: a?.displayName ?? '', redirectUri, scopes: SPOTIFY_SCOPES });
  });

  router.put('/client', express.json(), (req: Request, res: Response) => {
    const id = String(req.body?.clientId ?? '').trim();
    if (!isValidClientId(id)) return void res.status(400).json({ error: 'That doesn’t look like a Client ID. Copy the 32-character Client ID from your app’s page on the Spotify dashboard.' });
    if (id !== clientId()) store.deleteKV('spotify.auth');
    store.setKV('spotify.clientId', id);
    res.json({ ok: true });
  });

  router.get('/login', (req: Request, res: Response) => {
    const id = clientId();
    if (!id) return void res.status(400).send('Add your Spotify Client ID in Library → Import first.');
    for (const [k, v] of pending) if (Date.now() - v.at > 10 * 60_000) pending.delete(k);
    const verifier = newVerifier();
    const state = base64url(randomBytes(16));
    pending.set(state, { verifier, returnTo: safeReturnTo(req.query.return, port), at: Date.now() });
    const url = new URL(`${ACCOUNTS}/authorize`);
    url.searchParams.set('client_id', id);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('code_challenge_method', 'S256');
    url.searchParams.set('code_challenge', codeChallenge(verifier));
    url.searchParams.set('state', state);
    url.searchParams.set('scope', SPOTIFY_SCOPES.join(' '));
    res.redirect(url.toString());
  });

  router.get('/callback', async (req: Request, res: Response) => {
    const state = String(req.query.state ?? '');
    const p = pending.get(state);
    const back = (status: string, reason = '') => `${p?.returnTo ?? safeReturnTo(null, port)}/?spotify=${status}${reason ? `&reason=${encodeURIComponent(reason)}` : ''}#library`;
    if (!p) return void res.redirect(back('error', 'The login link expired. Try Connect Spotify again.'));
    pending.delete(state);
    if (req.query.error) return void res.redirect(back('error', req.query.error === 'access_denied' ? 'You cancelled the Spotify login.' : String(req.query.error)));
    try {
      const t = await tokenRequest({ grant_type: 'authorization_code', code: String(req.query.code ?? ''), redirect_uri: redirectUri, client_id: clientId(), code_verifier: p.verifier });
      if (!t.refresh_token) throw new SpotifyError('Spotify didn’t return a refresh token.');
      store.setKV('spotify.auth', { accessToken: t.access_token, refreshToken: t.refresh_token, expiresAt: Date.now() + t.expires_in * 1000, userId: '', displayName: '' } satisfies SpotifyAuth);
      const me = await api<{ id: string; display_name?: string | null }>('/me');
      store.setKV('spotify.auth', { ...auth()!, userId: me.id, displayName: me.display_name || me.id });
      res.redirect(back('connected'));
    } catch (e) {
      store.deleteKV('spotify.auth');
      res.redirect(back('error', (e as Error).message));
    }
  });

  router.post('/disconnect', (_req, res) => {
    store.deleteKV('spotify.auth');
    res.json({ ok: true });
  });

  router.get('/playlists', async (_req, res, next) => {
    try {
      const a = auth();
      if (!a) throw new SpotifyError('Spotify isn’t connected.', 401);
      const liked = await api<{ total: number }>('/me/tracks?limit=1');
      const lists = await paged<Parameters<typeof summarisePlaylist>[0]>('/me/playlists?limit=50', 1000);
      res.json(playlistSummaries(lists, liked.total, a.userId));
    } catch (e) {
      next(e);
    }
  });

  router.post('/import', express.json(), async (req, res, next) => {
    try {
      const ids: string[] = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
      if (!ids.length) throw new SpotifyError('Pick at least one playlist to import.', 400);
      const a = auth();
      if (!a) throw new SpotifyError('Spotify isn’t connected.', 401);
      const warnings: string[] = [];
      const rows: Array<TrackInput & { spotifyArtistId?: string }> = [];
      let localOrEpisodes = 0;
      const names = new Map<string, string>((req.body?.names ?? []).map((n: { id: string; name: string }) => [n.id, n.name]));
      for (const id of ids) {
        const crate = id === LIKED_SONGS_ID ? LIKED_SONGS_CRATE : names.get(id) ?? 'Spotify playlist';
        const entries = id === LIKED_SONGS_ID ? await paged<SpotifyListEntry>('/me/tracks?limit=50') : await paged<SpotifyListEntry>(`/playlists/${encodeURIComponent(id)}/items?limit=50&additional_types=track`);
        for (const e of entries) {
          const m = mapSpotifyEntry(e, crate);
          if (m) rows.push(m);
          else localOrEpisodes++;
        }
      }
      if (localOrEpisodes) warnings.push(`${localOrEpisodes} local file${localOrEpisodes > 1 ? 's' : ''} or podcast episode${localOrEpisodes > 1 ? 's were' : ' was'} skipped.`);

      const { added, skipped, merged } = store.addTracks(
        rows.map(({ spotifyArtistId, ...r }) => (void spotifyArtistId, r)), 'spotify');
      if (merged) warnings.push(`${merged} track${merged > 1 ? 's' : ''} already in your library got the playlist added as a crate or missing details filled in.`);
      if (skipped) warnings.push(`${skipped} duplicate${skipped > 1 ? 's' : ''} skipped.`);
      warnings.push('Spotify doesn’t share BPM, key or energy. Add them in Library, or import a Rekordbox XML of the same tracks.');
      res.json({ added: added.length, warnings });
    } catch (e) {
      next(e);
    }
  });

  /** Title, artist and length of one Spotify track (for DJ-app history that only has its id). Null when not connected. */
  async function lookupTrack(id: string): Promise<TrackInput | null> {
    if (!auth() || !/^[A-Za-z0-9]{22}$/.test(id)) return null;
    const t = await api<SpotifyTrackObject>(`/tracks/${id}`);
    const m = mapSpotifyEntry({ track: t }, '');
    if (!m) return null;
    const { spotifyArtistId, ...row } = m;
    void spotifyArtistId;
    return row;
  }

  return Object.assign(router, { lookupTrack });
}
