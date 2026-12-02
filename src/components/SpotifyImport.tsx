import { useCallback, useEffect, useState } from 'react';
import type { SpotifyPlaylistSummary } from '../../shared/spotify';
import { api } from '../api';
import { useApp } from '../state';

type Status = Awaited<ReturnType<typeof api.spotifyStatus>>;

/** Playlists are kept for the session so opening Add music doesn't spend Spotify's request allowance. */
let cachedLists: SpotifyPlaylistSummary[] | null = null;

function SpotifyMark() {
  return (
    <svg className="spotify-mark" viewBox="0 0 24 24" width="20" height="20" aria-hidden>
      <circle cx="12" cy="12" r="11" fill="currentColor" />
      <path d="M6.5 9.3c3.6-1 7.7-.7 11 1.1M7.2 12.4c3-.8 6.3-.5 9 1M7.9 15.3c2.4-.6 4.8-.4 6.9.8" fill="none" stroke="#000" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

/** Library → Import card: connect a Spotify account (PKCE) and import Liked Songs / playlists as crates. */
export function SpotifyImport({ onImported }: { onImported: (r: { added: number; warnings: string[] }) => void }) {
  const { toast, reload } = useApp();
  const [status, setStatus] = useState<Status | null>(null);
  const [clientId, setClientId] = useState('');
  const [lists, setListsState] = useState<SpotifyPlaylistSummary[] | null>(cachedLists);
  const setLists = (l: SpotifyPlaylistSummary[] | null) => {
    cachedLists = l;
    setListsState(l);
  };
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<'' | 'lists' | 'import'>('');
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    try {
      const s = await api.spotifyStatus();
      setStatus(s);
      setClientId(s.clientId);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const loadLists = useCallback(async () => {
    setBusy('lists');
    setError('');
    try {
      setLists(await api.spotifyPlaylists());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }, []);

  useEffect(() => {
    if (status?.connected && !lists) void loadLists();
  }, [status?.connected, lists, loadLists]);

  const saveClient = async () => {
    try {
      await api.spotifySetClient(clientId);
      await refresh();
      toast('Saved your Spotify Client ID');
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };

  const doImport = async () => {
    if (!lists) return;
    setBusy('import');
    setError('');
    try {
      const ids = [...sel];
      const r = await api.spotifyImport(ids, lists.filter((l) => sel.has(l.id)).map((l) => ({ id: l.id, name: l.name })));
      await reload();
      onImported(r);
      toast(`Imported ${r.added} track${r.added === 1 ? '' : 's'} from Spotify`);
      setSel(new Set());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  };

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast('Copied');
    } catch {
      toast('Couldn’t copy. Select the text and copy it yourself.', 'error');
    }
  };

  return (
    <section className="glass import-card spotify-card" aria-labelledby="spotify-title">
      <h3 id="spotify-title">
        <SpotifyMark /> Spotify library
      </h3>
      {!status ? (
        <p>Checking Spotify connection…</p>
      ) : status.connected ? (
        <>
          <p>
            Connected as <b>{status.displayName}</b>. Each playlist you import becomes a crate. Spotify supplies artist, title, version, length,
            artwork and a link, but not BPM, key or energy.
          </p>
          {error && (
            <p className="notice notice-bad" role="alert">
              {error}
            </p>
          )}
          {busy === 'lists' && <p>Loading your playlists…</p>}
          {lists && (
            <>
              <ul className="sp-lists" aria-label="Spotify playlists">
                {lists.map((l) => (
                  <li key={l.id} className={l.importable ? '' : 'sp-locked'}>
                    <label className="check sp-item" title={l.reason}>
                      <input
                        type="checkbox"
                        disabled={!l.importable}
                        checked={sel.has(l.id)}
                        onChange={() => {
                          const n = new Set(sel);
                          if (n.has(l.id)) n.delete(l.id);
                          else n.add(l.id);
                          setSel(n);
                        }}
                      />
                      {l.imageUrl ? <img src={l.imageUrl} alt="" width={32} height={32} loading="lazy" /> : <span className="sp-noimg" aria-hidden />}
                      <span className="sp-name">
                        <strong>{l.name}</strong>
                        <span className="muted">
                          {l.total ?? '?'} tracks, {l.ownerName === 'You' ? 'yours' : `by ${l.ownerName}`}
                          {!l.importable && ', can’t be read'}
                        </span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            </>
          )}
          <div className="import-actions">
            <button type="button" className="btn btn-primary" disabled={!sel.size || busy !== ''} onClick={doImport}>
              {busy === 'import' ? 'Importing…' : `Import ${sel.size || ''} selected`.replace('  ', ' ')}
            </button>
            <button type="button" className="btn" disabled={busy !== ''} onClick={loadLists}>
              Refresh playlists
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={async () => {
                await api.spotifyDisconnect();
                setLists(null);
                await refresh();
                toast('Disconnected Spotify');
              }}
            >
              Disconnect
            </button>
          </div>
        </>
      ) : (
        <>
          <p>Import your Liked Songs and playlists. Spotify needs a free developer app that belongs to you. It takes about two minutes:</p>
          <ol className="sp-steps">
            <li>
              Open the{' '}
              <a href="https://developer.spotify.com/dashboard" target="_blank" rel="noreferrer noopener">
                Spotify developer dashboard<span className="sr-only"> (opens in a new tab)</span>
              </a>{' '}
              and create an app. Tick <b>Web API</b>.
            </li>
            <li>
              Add this Redirect URI exactly:
              <span className="sp-uri">
                <code>{status.redirectUri}</code>
                <button type="button" className="btn btn-small" onClick={() => copy(status.redirectUri)}>
                  Copy
                </button>
              </span>
            </li>
            <li>Paste the app’s Client ID here. No secret is needed.</li>
          </ol>
          <div className="sp-client">
            <label className="field">
              <span>Client ID</span>
              <input value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="32 letters and numbers…" spellCheck={false} autoComplete="off" />
            </label>
            <button type="button" className="btn" onClick={saveClient} disabled={!clientId.trim() || clientId.trim() === status.clientId}>
              Save Client ID
            </button>
          </div>
          <p className="hint">
            Spotify only lets development apps work when the app owner has Premium, for up to 5 users you add under User Management.
          </p>
          <div className="import-actions">
            <a
              className={`btn btn-primary ${status.clientId ? '' : 'is-disabled'}`}
              aria-disabled={!status.clientId}
              href={status.clientId ? `/api/spotify/login?return=${encodeURIComponent(window.location.origin)}` : undefined}
            >
              Connect Spotify
            </a>
          </div>
        </>
      )}
    </section>
  );
}
