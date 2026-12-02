import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { codeChallenge, newVerifier, safeReturnTo } from '../server/spotify';
import { Store } from '../server/store';
import { rekordboxToTracks } from '../shared/importers';
import { buildTrack, matchKey } from '../shared/normalize';
import { isValidClientId, mapSpotifyEntry, pickArtwork, pickGenre, splitSpotifyTitle, summarisePlaylist } from '../shared/spotify';

const dir = mkdtempSync(join(tmpdir(), 'aero-spotify-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('Spotify PKCE', () => {
  it('matches the RFC 7636 S256 example', () => {
    expect(codeChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });
  it('creates verifiers of a valid length and alphabet', () => {
    const v = newVerifier();
    expect(v.length).toBeGreaterThanOrEqual(43);
    expect(v.length).toBeLessThanOrEqual(128);
    expect(v).toMatch(/^[A-Za-z0-9_-]+$/);
  });
  it('only returns the browser to this app', () => {
    expect(safeReturnTo('http://localhost:4870', 4870)).toBe('http://localhost:4870');
    expect(safeReturnTo('http://127.0.0.1:4870', 4870)).toBe('http://127.0.0.1:4870');
    expect(safeReturnTo('https://evil.example', 4870)).toBe('http://localhost:4870');
    expect(safeReturnTo(undefined, 4870)).toBe('http://localhost:4870');
  });
  it('validates client IDs', () => {
    expect(isValidClientId('0123456789abcdef0123456789ABCDEF')).toBe(true);
    expect(isValidClientId('not-a-client-id')).toBe(false);
  });
});

describe('Spotify mapping', () => {
  it('splits Spotify " - Extended Mix" style versions', () => {
    expect(splitSpotifyTitle('Cola - Extended Mix')).toEqual({ title: 'Cola', version: 'Extended Mix' });
    expect(splitSpotifyTitle('Losing It - Fisher Rework')).toEqual({ title: 'Losing It', version: 'Fisher Rework' });
    expect(splitSpotifyTitle('Song (Someone Remix)')).toEqual({ title: 'Song', version: 'Someone Remix' });
    expect(splitSpotifyTitle('Up - Down')).toEqual({ title: 'Up - Down', version: '' });
  });

  it('picks artwork closest to the wanted size', () => {
    const imgs = [
      { url: 'big', width: 640 },
      { url: 'mid', width: 300 },
      { url: 'small', width: 64 },
    ];
    expect(pickArtwork(imgs)).toBe('mid');
    expect(pickArtwork(imgs, 64)).toBe('small');
    expect(pickArtwork([])).toBe('');
  });

  it('maps playlist items (new `item` field and legacy `track`), skipping local files and episodes', () => {
    const track = {
      id: 'abc',
      type: 'track',
      name: 'Night Drive - Extended Mix',
      duration_ms: 381_500,
      artists: [{ id: 'a1', name: 'First' }, { name: 'Second' }],
      album: { images: [{ url: 'img300', width: 300 }] },
      external_urls: { spotify: 'https://open.spotify.com/track/abc' },
    };
    const m = mapSpotifyEntry({ item: track }, 'Friday')!;
    expect(m).toMatchObject({ artist: 'First, Second', title: 'Night Drive', version: 'Extended Mix', duration: 382, artworkUrl: 'img300', crates: ['Friday'], spotifyArtistId: 'a1' });
    expect(mapSpotifyEntry({ track }, 'x')!.title).toBe('Night Drive');
    expect(mapSpotifyEntry({ is_local: true, item: track }, 'x')).toBeNull();
    expect(mapSpotifyEntry({ item: { ...track, type: 'episode' } }, 'x')).toBeNull();
    expect(mapSpotifyEntry({ item: null }, 'x')).toBeNull();
  });

  it('imports with BPM and key marked missing, never invented', () => {
    const m = mapSpotifyEntry({ track: { id: 'z', name: 'Tune', artists: [{ name: 'A' }], duration_ms: 300000 } }, 'Liked')!;
    const t = buildTrack(m, 'spotify');
    expect(t.bpm).toBeNull();
    expect(t.camelot).toBeNull();
    expect(t.prov.bpm).toBe('missing');
    expect(t.prov.key).toBe('missing');
    expect(t.externalUrl).toBe('https://open.spotify.com/track/z');
    expect(t.durationSec).toBe(300);
  });

  it('maps artist genres to DJ genres', () => {
    expect(pickGenre(['house', 'tech house', 'uk dance'])).toBe('Tech House');
    expect(pickGenre(['tropical house'])).toBe('Tropical House');
    expect(pickGenre(['moombahton'])).toBe('Moombahton');
    expect(pickGenre([])).toBe('');
  });

  it('marks playlists owned by others as not importable', () => {
    expect(summarisePlaylist({ id: 'p', name: 'Mine', owner: { id: 'me' }, items: { total: 12 } }, 'me')).toMatchObject({ importable: true, total: 12, ownerName: 'You' });
    expect(summarisePlaylist({ id: 'q', name: 'Collab', collaborative: true, owner: { id: 'friend' }, tracks: { total: 3 } }, 'me')).toMatchObject({ importable: true, total: 3 });
    expect(summarisePlaylist({ id: 'r', name: 'Theirs', owner: { id: 'other', display_name: 'Other' } }, 'me')).toMatchObject({ importable: false, ownerName: 'Other' });
  });
});

describe('Spotify import storage', () => {
  it('adds playlist crates to tracks already in the library instead of duplicating them', () => {
    const store = new Store(join(dir, 'merge.db'));
    store.addTracks([{ artist: 'A', title: 'Song', version: 'Extended Mix', bpm: 126, key: '8A' }], 'csv');
    const r = store.addTracks([{ artist: 'A', title: 'Song', version: 'Extended Mix', crates: ['Friday'], externalUrl: 'https://open.spotify.com/track/1' }], 'spotify');
    expect(r).toMatchObject({ skipped: 0, merged: 1 });
    const [t] = store.listTracks();
    expect(t.crates).toEqual(['Friday']);
    expect(t.bpm).toBe(126); // existing data kept
    expect(t.externalUrl).toBe('https://open.spotify.com/track/1');
    store.close();
  });

  it('fills BPM, key and energy on Spotify tracks from a later Rekordbox import, matching loosely', () => {
    const store = new Store(join(dir, 'fill.db'));
    const sp = mapSpotifyEntry({ item: { id: 's1', type: 'track', name: 'Night Drive - Extended Mix', artists: [{ name: 'Alpha' }, { name: 'Beta' }], duration_ms: 380000 } }, 'Friday')!;
    store.addTracks([sp], 'spotify');
    const xml = `<DJ_PLAYLISTS><COLLECTION><TRACK Name="Night Drive (feat. Gamma)" Artist="Alpha &amp; Beta" Mix="Extended Mix" AverageBpm="126.00" Tonality="Am" Genre="Tech House" TotalTime="380" Comments="Energy 7"/></COLLECTION></DJ_PLAYLISTS>`;
    const r = store.addTracks(rekordboxToTracks(xml).rows, 'rekordbox');
    expect(r).toMatchObject({ added: [], merged: 1 });
    const [t] = store.listTracks();
    expect(t).toMatchObject({ bpm: 126, camelot: '8A', genre: 'Tech House', energy: 7, source: 'spotify', crates: ['Friday'] });
    expect(t.prov).toMatchObject({ bpm: 'imported', key: 'imported', energy: 'imported' });
    // a second import changes nothing and never overwrites
    expect(store.addTracks(rekordboxToTracks(xml.replace('126.00', '128.00')).rows, 'rekordbox')).toMatchObject({ merged: 0, skipped: 1 });
    expect(store.listTracks()[0].bpm).toBe(126);
    store.close();
  });

  it('keeps Spotify tokens in private storage', () => {
    const store = new Store(join(dir, 'kv.db'));
    store.setKV('spotify.clientId', 'abc');
    expect(store.getKV('spotify.clientId')).toBe('abc');
    store.deleteKV('spotify.clientId');
    expect(store.getKV('spotify.clientId')).toBeNull();
    store.close();
  });
});

describe('Spotify login redirect', () => {
  it('sends the browser to Spotify with PKCE, scopes and the 127.0.0.1 callback', async () => {
    const { default: express } = await import('express');
    const { createApi } = await import('../server/app');
    const store = new Store(join(dir, 'login.db'));
    const app = express().use('/api', createApi(store, 4870));
    const server = app.listen(0);
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/spotify`;
    try {
      const put = await fetch(`${base}/client`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ clientId: '0123456789abcdef0123456789abcdef' }) });
      expect(put.status).toBe(200);
      const res = await fetch(`${base}/login?return=http://localhost:4870`, { redirect: 'manual' });
      expect(res.status).toBe(302);
      const loc = new URL(res.headers.get('location')!);
      expect(loc.origin + loc.pathname).toBe('https://accounts.spotify.com/authorize');
      expect(loc.searchParams.get('client_id')).toBe('0123456789abcdef0123456789abcdef');
      expect(loc.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:4870/api/spotify/callback');
      expect(loc.searchParams.get('code_challenge_method')).toBe('S256');
      expect(loc.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(loc.searchParams.get('scope')).toBe('user-library-read playlist-read-private playlist-read-collaborative');
      expect(loc.searchParams.get('state')).toBeTruthy();
      const status = await fetch(`${base}/status`).then((r) => r.json());
      expect(status).toMatchObject({ connected: false });
      expect(JSON.stringify(status)).not.toMatch(/token/i);
    } finally {
      server.close();
      store.close();
    }
  });
});

describe('Track matching across sources', () => {
  it('treats name variants of the same recording as one track', () => {
    const k = (artist: string, title: string, version = '') => matchKey({ artist, title, version });
    expect(k('Alpha, Beta', 'Night Drive', 'Extended Mix')).toBe(k('Alpha & Beta', 'Night Drive (feat. Gamma)', 'Extended Mix'));
    expect(k('Alpha', 'Song', 'Original Mix')).toBe(k('alpha', 'Song!'));
    expect(k('Beyoncé', 'Halo')).toBe(k('Beyonce', 'Halo'));
    expect(k('Alpha', 'Song', 'Extended Mix')).not.toBe(k('Alpha', 'Song', 'Dub Mix'));
    expect(k('Кино', 'Группа крови')).not.toBe(k('Кино', 'Звезда'));
  });
});
