import type { TrackInput } from '../shared/normalize';
import type { HistoryEntry } from '../shared/exporters';
import type { CrowdData, Feedback } from '../shared/recommend';
import type { LiveSettings, LiveStatus } from '../shared/live';
import type { SpotifyPlaylistSummary } from '../shared/spotify';
import type { ExternalResult, SavedSet, Settings, Track, WishlistItem } from '../shared/types';

async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${url}`, {
    method,
    // The local server only accepts changes sent as JSON (blocks cross-site form posts).
    headers: method !== 'GET' ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error((data as { error?: string }).error ?? `Request failed (${res.status})`), { status: res.status });
  return data as T;
}

export const api = {
  tracks: () => req<Track[]>('GET', '/tracks'),
  addTrack: (t: TrackInput) => req<Track>('POST', '/tracks', t),
  updateTrack: (id: string, patch: Partial<Track>) => req<Track>('PATCH', `/tracks/${id}`, patch),
  deleteTrack: (id: string) => req('DELETE', `/tracks/${id}`),
  setPlayed: (ids: string[], played: boolean) => req('POST', '/tracks/played', { ids, played }),
  resetPlayed: () => req('POST', '/tracks/reset-played'),
  clearLibrary: () => req('POST', '/library/clear'),
  importCsv: (text: string) => req<{ added: number; warnings: string[] }>('POST', '/import/csv', { text }),
  importRekordbox: (text: string) => req<{ added: number; warnings: string[] }>('POST', '/import/rekordbox', { text }),
  wishlist: () => req<WishlistItem[]>('GET', '/wishlist'),
  addWishlist: (w: Omit<WishlistItem, 'id' | 'addedAt'>) => req<WishlistItem>('POST', '/wishlist', w),
  deleteWishlist: (id: string) => req('DELETE', `/wishlist/${id}`),
  sets: () => req<SavedSet[]>('GET', '/sets'),
  saveSet: (s: Omit<SavedSet, 'id' | 'updatedAt'> & { id?: string }) => req<SavedSet>('POST', '/sets', s),
  deleteSet: (id: string) => req('DELETE', `/sets/${id}`),
  settings: () => req<Settings>('GET', '/settings'),
  saveSettings: (s: Partial<Settings>) => req<Settings>('PUT', '/settings', s),
  spotifyStatus: () => req<{ clientId: string; connected: boolean; displayName: string; redirectUri: string; scopes: string[] }>('GET', '/spotify/status'),
  spotifySetClient: (clientId: string) => req('PUT', '/spotify/client', { clientId }),
  spotifyDisconnect: () => req('POST', '/spotify/disconnect'),
  spotifyPlaylists: () => req<SpotifyPlaylistSummary[]>('GET', '/spotify/playlists'),
  spotifyImport: (ids: string[], names: Array<{ id: string; name: string }>) => req<{ added: number; warnings: string[] }>('POST', '/spotify/import', { ids, names }),
  saveAnalysis: (id: string, a: { bpm: number | null; camelot: string | null; energy: number | null; overwrite?: boolean }) =>
    req<Track>('POST', `/tracks/${id}/analysis`, a),
  findPreview: (artist: string, title: string, version: string) =>
    req<{ previewUrl: string; artist: string; title: string; version: string; url: string; exactVersion: boolean }>(
      'GET',
      `/provider/preview?artist=${encodeURIComponent(artist)}&title=${encodeURIComponent(title)}&version=${encodeURIComponent(version)}`,
    ),
  /** Fetch Apple preview audio through the local server. Throws an Error with `status` on failure. */
  previewAudio: async (url: string) => {
    const r = await fetch(`/api/provider/preview-audio?url=${encodeURIComponent(url)}`);
    if (!r.ok) {
      const msg = ((await r.json().catch(() => ({}))) as { error?: string }).error ?? `Preview download failed (${r.status})`;
      throw Object.assign(new Error(msg), { status: r.status });
    }
    return r.arrayBuffer();
  },
  crowdStatus: () => req<{ configured: boolean; source: string }>('GET', '/crowd/status'),
  crowdSetKey: (apiKey: string) => req('PUT', '/crowd/key', { apiKey }),
  crowdDeleteKey: () => req('DELETE', '/crowd/key'),
  crowdSimilar: (artist: string, title: string) =>
    req<CrowdData & { cached?: boolean }>('GET', `/crowd/similar?artist=${encodeURIComponent(artist)}&title=${encodeURIComponent(title)}`),
  feedback: () => req<Feedback>('GET', '/crowd/feedback'),
  setFeedback: (key: string, value: -1 | 0 | 1) => req<Feedback>('PUT', '/crowd/feedback', { key, value }),
  deleteTracks: (ids: string[]) => req<{ deleted: number }>('POST', '/tracks/delete', { ids }),
  deleteSource: (source: string) => req<{ deleted: number }>('POST', '/library/delete-source', { source }),
  deleteCrate: (crate: string, deleteTracks: boolean) => req<{ deleted: number; unlabelled: number }>('POST', '/library/delete-crate', { crate, deleteTracks }),
  importFiles: (rows: TrackInput[]) => req<{ results: Array<{ id: string; status: 'added' | 'updated' | 'unchanged' }> }>('POST', '/import/files', { rows }),
  crowdTags: (id: string) => req<{ genre: string; moods: string[]; from: string; changed: boolean; tags: string[] }>('POST', `/crowd/tags/${encodeURIComponent(id)}`),
  history: () => req<HistoryEntry[]>('GET', '/history'),
  addHistory: (trackId: string) => req<HistoryEntry[]>('POST', '/history', { trackId }),
  removeHistory: (index: number) => req<HistoryEntry[]>('DELETE', `/history/${index}`),
  newGig: () => req<HistoryEntry[]>('POST', '/history/new-gig'),
  liveStatus: () => req<LiveStatus>('GET', '/live/status'),
  liveSettings: (s: Partial<LiveSettings>) => req<LiveStatus>('PUT', '/live/settings', s),
  liveAdd: (id: string) => req<Track>('POST', '/live/add', { id }),
  liveImportRekordbox: () => req<{ added: number; total: number; warnings: string[] }>('POST', '/live/rekordbox/import'),
  providerSearch: (q: string) => req<{ source: string; results: ExternalResult[] }>('GET', `/provider/search?q=${encodeURIComponent(q)}`),
};
