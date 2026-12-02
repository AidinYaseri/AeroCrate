/**
 * Spotify Web API mapping (pure functions, unit tested).
 *
 * Verified against developer.spotify.com (Nov 2026):
 * - Auth: Authorization Code with PKCE, no client secret. Redirect URIs must use a loopback IP
 *   literal such as http://127.0.0.1:PORT ("localhost is not allowed").
 * - GET /me/tracks (Liked Songs, scope user-library-read), GET /me/playlists, and
 *   GET /playlists/{id}/items (scope playlist-read-private). Since Feb 2026 playlist contents are
 *   only returned for playlists the user owns or collaborates on, and the playlist item field is
 *   `item` (formerly `track`).
 * - Spotify does not give new apps BPM, key or energy, so those are left missing.
 */
import type { TrackInput } from './normalize';
import { KNOWN_GENRES } from './vibe';

export const SPOTIFY_SCOPES = ['user-library-read', 'playlist-read-private', 'playlist-read-collaborative'];
export const LIKED_SONGS_ID = 'liked';
export const LIKED_SONGS_CRATE = 'Spotify Liked Songs';

export interface SpotifyImage {
  url: string;
  width?: number | null;
  height?: number | null;
}

export interface SpotifyTrackObject {
  id?: string | null;
  type?: string;
  name?: string;
  duration_ms?: number;
  is_local?: boolean;
  artists?: Array<{ id?: string; name?: string }>;
  album?: { name?: string; images?: SpotifyImage[] };
  external_urls?: { spotify?: string };
}

/** An entry from /me/tracks ({ track }) or /playlists/{id}/items ({ item } or legacy { track }). */
export interface SpotifyListEntry {
  is_local?: boolean;
  item?: SpotifyTrackObject | null;
  track?: SpotifyTrackObject | null;
}

export interface SpotifyPlaylistSummary {
  id: string;
  name: string;
  total: number | null;
  ownerName: string;
  importable: boolean;
  reason?: string;
  imageUrl?: string;
}

/** Choose the artwork closest to `target` px wide (Spotify lists images widest first). */
export function pickArtwork(images: SpotifyImage[] | undefined, target = 300): string {
  if (!images?.length) return '';
  const sized = images.filter((i) => i.width);
  if (!sized.length) return images[0].url;
  return sized.reduce((best, i) => (Math.abs((i.width ?? 0) - target) < Math.abs((best.width ?? 0) - target) ? i : best)).url;
}

/**
 * Spotify writes versions as "Title - Extended Mix" or "Title - Someone Remix".
 * Split that suffix into a version when it looks like a mix/edit/remix.
 */
export function splitSpotifyTitle(name: string): { title: string; version: string } {
  const s = name.trim();
  const dash = /^(.*?)\s+-\s+([^-]+)$/.exec(s);
  if (dash && /\b(mix|edit|remix|version|dub|rework|bootleg|vip|refix|remaster(ed)?|radio|extended|instrumental|live)\b/i.test(dash[2])) {
    return { title: dash[1].trim(), version: dash[2].trim() };
  }
  const paren = /^(.*?)\s*[([]([^()[\]]+)[)\]]\s*$/.exec(s);
  if (paren && /\b(mix|edit|remix|version|dub|rework|bootleg|vip|refix)\b/i.test(paren[2])) {
    return { title: paren[1].trim(), version: paren[2].trim() };
  }
  return { title: s, version: '' };
}

/** Pick a DJ-friendly genre from Spotify artist genres (e.g. "tech house" -> "Tech House"). */
export function pickGenre(genres: string[] | undefined): string {
  if (!genres?.length) return '';
  const lower = genres.map((g) => g.toLowerCase());
  const known = [...KNOWN_GENRES].sort((a, b) => b.length - a.length).find((k) => lower.includes(k)) ?? lower.find((g) => KNOWN_GENRES.some((k) => g.includes(k)));
  const g = known ?? lower[0];
  return g.replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Map one Spotify list entry to a library track. Returns null for local files and podcast episodes. */
export function mapSpotifyEntry(entry: SpotifyListEntry, crate: string): (TrackInput & { spotifyArtistId?: string }) | null {
  const t = entry.item ?? entry.track;
  if (!t || entry.is_local || t.is_local) return null;
  if (t.type && t.type !== 'track') return null;
  if (!t.name) return null;
  const { title, version } = splitSpotifyTitle(t.name);
  const artists = (t.artists ?? []).map((a) => a.name).filter((n): n is string => !!n);
  return {
    artist: artists.join(', '),
    title,
    version,
    duration: t.duration_ms ? Math.round(t.duration_ms / 1000) : null,
    artworkUrl: pickArtwork(t.album?.images),
    externalUrl: t.external_urls?.spotify ?? (t.id ? `https://open.spotify.com/track/${t.id}` : ''),
    crates: crate ? [crate] : [],
    spotifyArtistId: t.artists?.[0]?.id,
  };
}

/** Summarise /me/playlists entries; only owned or collaborative playlists can be read. */
export function summarisePlaylist(
  p: { id: string; name?: string; collaborative?: boolean; owner?: { id?: string; display_name?: string | null }; images?: SpotifyImage[] | null; items?: { total?: number } | null; tracks?: { total?: number } | null },
  meId: string,
): SpotifyPlaylistSummary {
  const owned = p.owner?.id === meId;
  const importable = owned || !!p.collaborative;
  return {
    id: p.id,
    name: p.name || 'Untitled playlist',
    total: p.items?.total ?? p.tracks?.total ?? null,
    ownerName: owned ? 'You' : p.owner?.display_name || p.owner?.id || 'Someone else',
    importable,
    reason: importable ? undefined : 'Spotify only shares tracks from playlists you own or collaborate on.',
    imageUrl: pickArtwork(p.images ?? undefined, 64),
  };
}

/** Liked Songs plus each playlist once (Spotify's paging can return the same playlist twice). */
export function playlistSummaries(lists: Array<Parameters<typeof summarisePlaylist>[0] | null>, likedTotal: number, meId: string): SpotifyPlaylistSummary[] {
  const seen = new Set<string>([LIKED_SONGS_ID]);
  const out: SpotifyPlaylistSummary[] = [{ id: LIKED_SONGS_ID, name: 'Liked Songs', total: likedTotal, ownerName: 'You', importable: true }];
  for (const p of lists) {
    if (!p || seen.has(p.id)) continue;
    seen.add(p.id);
    out.push(summarisePlaylist(p, meId));
  }
  return out;
}

/** Client IDs on the Spotify dashboard are 32 hex characters. */
export function isValidClientId(id: string): boolean {
  return /^[0-9a-f]{32}$/i.test(id.trim());
}
