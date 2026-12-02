import { useEffect, useMemo, useRef, useState } from 'react';
import { compatibleKeys, KEY_NOTATION_LABEL, parseCamelotString, type KeyNotation } from '../../shared/camelot';
import { missingFields } from '../../shared/normalize';
import { effectiveTempo, pitchAdjustPct } from '../../shared/tempo';
import { formatTime } from '../../shared/tempo';
import { TAG_CATEGORIES, type Track, type TrackSource } from '../../shared/types';
import { api } from '../api';
import { AudioImport, CrowdTagsFill, PreviewAnalysis } from '../components/AudioAnalysis';
import { PlayButton } from '../components/PlayButton';
import { SpotifyImport } from '../components/SpotifyImport';
import { LiveSettingsCard, RekordboxDirectImport } from '../components/LiveLink';
import { Art, EmptyState, EnergyMeter, ProvBadge, RemixBadge, Segmented } from '../components/ui';
import { useApp, type LibraryTab } from '../state';

type Filter = 'all' | 'missing' | 'played' | TrackSource;
type SortKey = 'title' | 'artist' | 'genre' | 'bpm' | 'key' | 'energy' | 'length' | 'added';

const SORT_LABEL: Record<SortKey, string> = { title: 'Title', artist: 'Artist', genre: 'Genre', bpm: 'BPM', key: 'Key', energy: 'Energy', length: 'Length', added: 'Date added' };

/** Sort value for a track; null sorts last in either direction. */
function sortValue(t: Track, k: SortKey): string | number | null {
  switch (k) {
    case 'title':
      return t.title.toLowerCase() || null;
    case 'artist':
      return t.artist.toLowerCase() || null;
    case 'genre':
      return t.genre.toLowerCase() || null;
    case 'bpm':
      return t.bpm;
    case 'key': {
      const c = parseCamelotString(t.camelot);
      return c ? c.num * 2 + (c.letter === 'B' ? 1 : 0) : null;
    }
    case 'energy':
      return t.energy;
    case 'length':
      return t.durationSec;
    case 'added':
      return t.createdAt;
  }
}

export const SOURCE_LABEL: Record<TrackSource, string> = {
  file: 'Audio files',
  spotify: 'Spotify',
  rekordbox: 'Rekordbox',
  serato: 'Serato DJ',
  csv: 'CSV',
  manual: 'Added by hand',
  demo: 'Demo library',
};

export function Library() {
  const { tracks, wishlist, toast, libraryTab: tab, setLibraryTab: setTab } = useApp();
  useEffect(() => {
    if (!tracks.length && tab === 'tracks') setTab('add');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const sp = q.get('spotify');
    if (!sp) return;
    setTab('add');
    if (sp === 'connected') toast('Spotify connected. Pick playlists to import.');
    else toast(q.get('reason') || 'Spotify login didn’t finish.', 'error');
    window.history.replaceState(null, '', `${window.location.pathname}#library`);
  }, [toast, setTab]);

  return (
    <div className="library">
      <header className="page-head">
        <h2>Library</h2>
        <p>Your tracks, where they came from, and how to add more.</p>
      </header>
      <div className="lib-tabs" data-tour="library-tabs">
        <Segmented<LibraryTab>
          label="Library section"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'tracks', label: `Tracks (${tracks.length})` },
            { value: 'add', label: 'Add music' },
            { value: 'manage', label: 'Delete & tidy up' },
            { value: 'wishlist', label: `Wishlist (${wishlist.length})` },
            { value: 'settings', label: 'Settings' },
          ]}
        />
      </div>
      {tab === 'tracks' && <TracksTab />}
      {tab === 'add' && <AddTab />}
      {tab === 'manage' && <ManageTab />}
      {tab === 'wishlist' && <WishlistTab />}
      {tab === 'settings' && <SettingsTab />}
    </div>
  );
}

/* ================= Tracks ================= */

function TracksTab() {
  const { tracks, openEditor, updateTrack, setLibraryTab, askConfirm, reload, toast, nowPlayingId, byId, settings, fmtKey } = useApp();
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'artist', dir: 1 });
  const [bpmMin, setBpmMin] = useState('');
  const [bpmMax, setBpmMax] = useState('');
  const [mixWith, setMixWith] = useState(false);
  const now = nowPlayingId ? byId.get(nowPlayingId) ?? null : null;
  const sortBy = (key: SortKey) => setSort((cur) => (cur.key === key ? { key, dir: cur.dir === 1 ? -1 : 1 } : { key, dir: key === 'added' || key === 'energy' ? -1 : 1 }));
  const [limit, setLimit] = useState(150);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const rows = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const lo = bpmMin ? Number(bpmMin) : null;
    const hi = bpmMax ? Number(bpmMax) : null;
    const mixKeys = mixWith && now?.camelot ? new Set(compatibleKeys(now.camelot)) : null;
    const tol = settings.mixPrefs.tempoTolerancePct;
    const list = tracks.filter((t) => {
      if (lo !== null && (t.bpm === null || t.bpm < lo)) return false;
      if (hi !== null && (t.bpm === null || t.bpm > hi)) return false;
      if (mixWith && now) {
        if (t.id === now.id) return false;
        if (mixKeys && (!t.camelot || !mixKeys.has(t.camelot))) return false;
        if (now.bpm && (t.bpm === null || Math.abs(pitchAdjustPct(effectiveTempo(t.bpm, now.bpm).bpm, now.bpm)) > tol)) return false;
      }
      if (filter === 'missing' && !missingFields(t).some((m) => m === 'BPM' || m === 'key')) return false;
      if (filter === 'played' && !t.played) return false;
      if (filter !== 'all' && filter !== 'missing' && filter !== 'played' && t.source !== filter) return false;
      const hay = `${t.artist} ${t.title} ${t.version} ${t.genre} ${t.camelot ?? ''} ${t.crates.join(' ')} ${TAG_CATEGORIES.flatMap((c) => t.tags[c]).join(' ')}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
    return list.sort((a, b) => {
      const va = sortValue(a, sort.key);
      const vb = sortValue(b, sort.key);
      if (va === null && vb === null) return 0;
      if (va === null) return 1;
      if (vb === null) return -1;
      return (va < vb ? -1 : va > vb ? 1 : 0) * sort.dir;
    });
  }, [tracks, q, filter, sort, bpmMin, bpmMax, mixWith, now, settings.mixPrefs.tempoTolerancePct]);
  const counts = useMemo(() => {
    const c: Partial<Record<TrackSource, number>> = {};
    for (const t of tracks) c[t.source] = (c[t.source] ?? 0) + 1;
    return c;
  }, [tracks]);
  const missingCount = tracks.filter((t) => t.bpm === null || t.camelot === null).length;
  const visible = rows.slice(0, limit);
  const allVisibleSelected = visible.length > 0 && visible.every((t) => sel.has(t.id));

  const toggle = (id: string) => {
    const n = new Set(sel);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    setSel(n);
  };

  const deleteSelected = async () => {
    const ids = [...sel];
    const ok = await askConfirm({
      title: `Delete ${ids.length} track${ids.length === 1 ? '' : 's'}?`,
      body: <p>They’ll be removed from your library and from crates. Saved sets skip missing tracks. This can’t be undone.</p>,
      confirmLabel: `Delete ${ids.length} track${ids.length === 1 ? '' : 's'}`,
      danger: true,
    });
    if (!ok) return;
    const r = await api.deleteTracks(ids);
    setSel(new Set());
    await reload();
    toast(`Deleted ${r.deleted} track${r.deleted === 1 ? '' : 's'}`);
  };

  if (!tracks.length)
    return (
      <EmptyState title="Your library is empty" actions={<button type="button" className="btn btn-primary" onClick={() => setLibraryTab('add')}>Add music</button>}>
        Import audio files, your Spotify playlists, a Rekordbox XML or a CSV.
      </EmptyState>
    );

  return (
    <section className="glass lib-panel">
      <div className="lib-toolbar">
        <input type="search" placeholder="Search artist, title, key, crate, tag…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search library" />
        <label className="lib-filter">
          <span className="sr-only">Show</span>
          <select value={filter} onChange={(e) => setFilter(e.target.value as Filter)}>
            <option value="all">All tracks ({tracks.length})</option>
            <option value="missing">Missing BPM or key ({missingCount})</option>
            <option value="played">Played</option>
            {(Object.keys(SOURCE_LABEL) as TrackSource[])
              .filter((s) => counts[s])
              .map((s) => (
                <option key={s} value={s}>
                  {SOURCE_LABEL[s]} ({counts[s]})
                </option>
              ))}
          </select>
        </label>
        <fieldset className="bpm-range">
          <legend className="sr-only">BPM range</legend>
          <input type="number" inputMode="decimal" placeholder="BPM from" aria-label="Minimum BPM" value={bpmMin} onChange={(e) => setBpmMin(e.target.value)} />
          <span aria-hidden>–</span>
          <input type="number" inputMode="decimal" placeholder="to" aria-label="Maximum BPM" value={bpmMax} onChange={(e) => setBpmMax(e.target.value)} />
        </fieldset>
        <label className={`check mix-with ${now ? '' : 'is-off'}`} title={now ? `Same, adjacent or relative key and within ${settings.mixPrefs.tempoTolerancePct}% tempo of ${now.title}` : 'Pick a track in Play Next first'}>
          <input type="checkbox" checked={mixWith && !!now} disabled={!now} onChange={(e) => setMixWith(e.target.checked)} />
          <span>{now ? `Mixes with “${now.title}”` : 'Mixes with now playing'}</span>
        </label>
        <label className="lib-filter">
          <span className="sr-only">Sort by</span>
          <select
            value={`${sort.key}:${sort.dir}`}
            onChange={(e) => {
              const [k, d] = e.target.value.split(':');
              setSort({ key: k as SortKey, dir: Number(d) as 1 | -1 });
            }}
          >
            {(Object.keys(SORT_LABEL) as SortKey[]).flatMap((k) => [
              <option key={k + 'a'} value={`${k}:1`}>
                Sort: {SORT_LABEL[k]} {k === 'added' ? '(oldest first)' : k === 'title' || k === 'artist' || k === 'genre' ? '(A–Z)' : '(low to high)'}
              </option>,
              <option key={k + 'd'} value={`${k}:-1`}>
                Sort: {SORT_LABEL[k]} {k === 'added' ? '(newest first)' : k === 'title' || k === 'artist' || k === 'genre' ? '(Z–A)' : '(high to low)'}
              </option>,
            ])}
          </select>
        </label>
        <span className="spacer" />
        {missingCount > 0 && (
          <button type="button" className="btn" onClick={() => setLibraryTab('add')}>
            Detect BPM & key
          </button>
        )}
        <button type="button" className="btn btn-primary" onClick={() => setLibraryTab('add')}>
          Add music
        </button>
      </div>

      {sel.size > 0 && (
        <div className="bulk-bar" role="region" aria-label="Selected tracks">
          <strong>{sel.size} selected</strong>
          <button type="button" className="btn btn-small btn-danger" onClick={deleteSelected}>
            Delete selected
          </button>
          <button type="button" className="link-btn" onClick={() => setSel(new Set())}>
            Clear selection
          </button>
        </div>
      )}

      <div className="lib-table-wrap">
        <table className="lib-table">
          <thead>
            <tr>
              <th scope="col" className="col-check">
                <input
                  type="checkbox"
                  aria-label={allVisibleSelected ? 'Unselect all shown tracks' : 'Select all shown tracks'}
                  checked={allVisibleSelected}
                  onChange={() => {
                    const n = new Set(sel);
                    for (const t of visible) {
                      if (allVisibleSelected) n.delete(t.id);
                      else n.add(t.id);
                    }
                    setSel(n);
                  }}
                />
              </th>
              <th scope="col" aria-sort={sort.key === 'title' ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
                <button type="button" className="th-sort" onClick={() => sortBy('title')}>
                  Track
                  <span aria-hidden>{sort.key === 'title' ? (sort.dir === 1 ? ' ↑' : ' ↓') : ''}</span>
                </button>
              </th>
              <th scope="col" aria-sort={sort.key === 'genre' ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
                <button type="button" className="th-sort" onClick={() => sortBy('genre')}>
                  Genre
                  <span aria-hidden>{sort.key === 'genre' ? (sort.dir === 1 ? ' ↑' : ' ↓') : ''}</span>
                </button>
              </th>
              <th scope="col" aria-sort={sort.key === 'bpm' ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
                <button type="button" className="th-sort" onClick={() => sortBy('bpm')}>
                  BPM
                  <span aria-hidden>{sort.key === 'bpm' ? (sort.dir === 1 ? ' ↑' : ' ↓') : ''}</span>
                </button>
              </th>
              <th scope="col" aria-sort={sort.key === 'key' ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
                <button type="button" className="th-sort" onClick={() => sortBy('key')}>
                  Key
                  <span aria-hidden>{sort.key === 'key' ? (sort.dir === 1 ? ' ↑' : ' ↓') : ''}</span>
                </button>
              </th>
              <th scope="col" aria-sort={sort.key === 'energy' ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
                <button type="button" className="th-sort" onClick={() => sortBy('energy')}>
                  Energy
                  <span aria-hidden>{sort.key === 'energy' ? (sort.dir === 1 ? ' ↑' : ' ↓') : ''}</span>
                </button>
              </th>
              <th scope="col" aria-sort={sort.key === 'length' ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
                <button type="button" className="th-sort" onClick={() => sortBy('length')}>
                  Length
                  <span aria-hidden>{sort.key === 'length' ? (sort.dir === 1 ? ' ↑' : ' ↓') : ''}</span>
                </button>
              </th>
              <th scope="col">Vibe</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {visible.map((t) => {
              const missing = missingFields(t).filter((m) => m === 'BPM' || m === 'key');
              return (
                <tr key={t.id} className={`${t.played ? 'is-played' : ''} ${sel.has(t.id) ? 'is-selected' : ''}`}>
                  <td className="col-check">
                    <input type="checkbox" checked={sel.has(t.id)} onChange={() => toggle(t.id)} aria-label={`Select ${t.title}`} />
                  </td>
                  <td>
                    <div className="row-track">
                      <PlayButton track={t} size="sm" />
                      <Art track={t} size={40} />
                      <span>
                        <strong>{t.title || 'Untitled'}</strong>
                        <span className="muted">
                          {t.artist || 'Unknown artist'} <RemixBadge t={t} />
                        </span>
                        <span className="row-badges">
                          {t.source === 'demo' && <span className="src-demo">Demo</span>}
                          {t.externalUrl && (
                            <a className="src-link" href={t.externalUrl} target="_blank" rel="noreferrer noopener">
                              {t.source === 'spotify' ? 'Spotify' : 'Source'}
                              <span aria-hidden> ↗</span>
                              <span className="sr-only"> (opens in a new tab)</span>
                            </a>
                          )}
                          {t.played && <span className="chip">Played</span>}
                          {missing.length > 0 && <span className="miss">∅ No {missing.join(' or ')}</span>}
                        </span>
                      </span>
                    </div>
                  </td>
                  <td>
                    {t.genre || <span className="muted">—</span>}
                    {t.subgenre && <span className="muted small"> {t.subgenre}</span>}
                  </td>
                  <td className="num">
                    {t.bpm ?? '—'}
                    <ProvBadge p={t.prov.bpm === 'estimated' || t.prov.bpm === 'user' ? t.prov.bpm : undefined} />
                  </td>
                  <td className="num">
                    <span className={t.camelot?.endsWith('A') ? 'key-minor' : t.camelot ? 'key-major' : ''}>{t.camelot ? fmtKey(t.camelot) : '—'}</span>
                    {t.keyRaw && t.keyRaw !== t.camelot && <span className="muted small" title="Imported value"> ({t.keyRaw})</span>}
                    <ProvBadge p={t.prov.key === 'estimated' ? 'estimated' : undefined} />
                  </td>
                  <td>
                    <label className="energy-quick">
                      <span className="sr-only">Energy for {t.title}</span>
                      <select value={t.energy ?? ''} onChange={(e) => void updateTrack(t.id, { energy: e.target.value ? Number(e.target.value) : null })}>
                        <option value="">—</option>
                        {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
                          <option key={n}>{n}</option>
                        ))}
                      </select>
                      <EnergyMeter energy={t.energy} label={false} />
                    </label>
                    <ProvBadge p={t.prov.energy === 'estimated' || t.prov.energy === 'user' ? t.prov.energy : undefined} />
                  </td>
                  <td className="num">{t.durationSec ? formatTime(t.durationSec) : '—'}</td>
                  <td className="vibe-cell">
                    {TAG_CATEGORIES.flatMap((c) => t.tags[c].map((v) => <span key={`${c}${v}`} className="chip">{v}</span>)).slice(0, 4)}
                  </td>
                  <td className="row-edit">
                    <button type="button" className="btn btn-small" onClick={() => openEditor(t.id)} aria-label={`Edit ${t.title}`}>
                      Edit
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!rows.length && <p className="muted pad">No tracks match.</p>}
        {rows.length > limit && (
          <p className="pad">
            Showing {limit} of {rows.length}.{' '}
            <button type="button" className="link-btn" onClick={() => setLimit(limit + 300)}>
              Show 300 more
            </button>
          </p>
        )}
      </div>
    </section>
  );
}

/* ================= Add music ================= */

function AddTab() {
  const { reload, toast, openEditor, setLibraryTab } = useApp();
  const [result, setResult] = useState<{ added: number; warnings: string[]; kind: string } | null>(null);
  const csvRef = useRef<HTMLInputElement>(null);
  const xmlRef = useRef<HTMLInputElement>(null);

  const doImport = async (kind: 'csv' | 'rekordbox', file: File | undefined) => {
    if (!file) return;
    try {
      const text = await file.text();
      const r = kind === 'csv' ? await api.importCsv(text) : await api.importRekordbox(text);
      setResult({ ...r, kind: kind === 'csv' ? 'CSV' : 'Rekordbox XML' });
      await reload();
      toast(`Imported ${r.added} track${r.added === 1 ? '' : 's'}`);
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };

  return (
    <div className="add-music">
      <h3 className="section-title">Bring in your music</h3>
      <div className="import-grid">
        <AudioImport />
        <SpotifyImport onImported={(r) => setResult({ ...r, kind: 'Spotify' })} />
        <section className="glass import-card">
          <h3>Rekordbox</h3>
          <p>
            Read your rekordbox collection directly (BPM, key, genre, length, playlists as crates; rekordbox isn’t changed), or use an XML from File → Export Collection
            in xml format. Energy is read from comments like “Energy 7”.
          </p>
          <input ref={xmlRef} type="file" accept=".xml,text/xml" className="sr-only" tabIndex={-1} onChange={(e) => void doImport('rekordbox', e.target.files?.[0]).then(() => (e.target.value = ''))} />
          <div className="import-actions">
            <RekordboxDirectImport onImported={(r) => setResult({ ...r, kind: 'rekordbox' })} />
            <button type="button" className="btn" onClick={() => xmlRef.current?.click()}>
              Choose XML file
            </button>
          </div>
        </section>
        <section className="glass import-card">
          <h3>CSV spreadsheet</h3>
          <p>One track per row with columns like artist, title, version, bpm, key, genre, energy, duration. Separate several tags with semicolons.</p>
          <input ref={csvRef} type="file" accept=".csv,text/csv,.txt" className="sr-only" tabIndex={-1} onChange={(e) => void doImport('csv', e.target.files?.[0]).then(() => (e.target.value = ''))} />
          <div className="import-actions">
            <button type="button" className="btn" onClick={() => csvRef.current?.click()}>
              Choose CSV file
            </button>
            <a className="btn btn-ghost" href="/example-library.csv" download>
              Example CSV
            </a>
          </div>
        </section>
        <section className="glass import-card">
          <h3>Type one in</h3>
          <p>Add a single track by hand. Anything you leave blank is marked missing.</p>
          <div className="import-actions">
            <button type="button" className="btn" onClick={() => openEditor('new')}>
              Add a track
            </button>
          </div>
        </section>
      </div>
      {result && (
        <section className="glass import-card import-result" role="status">
          <h3>
            {result.kind}: {result.added} added
          </h3>
          {result.warnings.length > 0 && (
            <ul>
              {result.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}
          <button type="button" className="btn" onClick={() => setLibraryTab('tracks')}>
            View tracks
          </button>
        </section>
      )}

      <h3 className="section-title">Fill in what’s missing</h3>
      <div className="import-grid">
        <PreviewAnalysis />
        <CrowdTagsFill />
      </div>
    </div>
  );
}

/* ================= Delete & tidy up ================= */

function ManageTab() {
  const { tracks, reload, toast, askConfirm } = useApp();
  const bySource = useMemo(() => {
    const m = new Map<TrackSource, number>();
    for (const t of tracks) m.set(t.source, (m.get(t.source) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [tracks]);
  const crates = useMemo(() => {
    const m = new Map<string, { total: number; only: number }>();
    for (const t of tracks)
      for (const c of t.crates) {
        const e = m.get(c) ?? { total: 0, only: 0 };
        e.total++;
        if (t.crates.length === 1) e.only++;
        m.set(c, e);
      }
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [tracks]);

  const delSource = async (s: TrackSource, n: number) => {
    const ok = await askConfirm({
      title: `Delete all ${SOURCE_LABEL[s]} tracks?`,
      body: <p>This removes {n} track{n === 1 ? '' : 's'} {s === 'manual' ? 'added by hand' : s === 'demo' ? 'from the demo library' : `imported from ${s === 'file' ? 'audio files' : SOURCE_LABEL[s]}`}, including any BPM, key, energy or tags you added to them. It can’t be undone.</p>,
      confirmLabel: `Delete ${n} track${n === 1 ? '' : 's'}`,
      danger: true,
    });
    if (!ok) return;
    const r = await api.deleteSource(s);
    await reload();
    toast(`Deleted ${r.deleted} ${SOURCE_LABEL[s]} track${r.deleted === 1 ? '' : 's'}`);
  };

  const delCrate = async (c: string, info: { total: number; only: number }, deleteTracks: boolean) => {
    const ok = await askConfirm({
      title: deleteTracks ? `Delete crate “${c}” and its tracks?` : `Remove crate “${c}”?`,
      body: deleteTracks ? (
        <p>
          {info.only} track{info.only === 1 ? ' is' : 's are'} only in this crate and will be deleted. {info.total - info.only} track{info.total - info.only === 1 ? ' is' : 's are'} also in other crates
          and will be kept. This can’t be undone.
        </p>
      ) : (
        <p>The crate label is removed from {info.total} track{info.total === 1 ? '' : 's'}. The tracks stay in your library.</p>
      ),
      confirmLabel: deleteTracks ? `Delete ${info.only} track${info.only === 1 ? '' : 's'}` : 'Remove crate',
      danger: deleteTracks,
    });
    if (!ok) return;
    const r = await api.deleteCrate(c, deleteTracks);
    await reload();
    toast(deleteTracks ? `Deleted ${r.deleted} tracks from “${c}”` : `Removed crate “${c}”`);
  };

  if (!tracks.length) return <EmptyState title="Nothing to tidy up">Your library is empty.</EmptyState>;

  return (
    <div className="manage">
      <section className="glass import-card">
        <h3>By where they came from</h3>
        <p>Delete everything you brought in from one place, for example a Spotify import or a Rekordbox XML.</p>
        <ul className="manage-list">
          {bySource.map(([s, n]) => (
            <li key={s}>
              <span className="manage-name">
                <strong>{SOURCE_LABEL[s]}</strong>
                <span className="muted">
                  {n} track{n === 1 ? '' : 's'}
                </span>
              </span>
              <button type="button" className="btn btn-small btn-danger" onClick={() => void delSource(s, n)}>
                Delete {n}
              </button>
            </li>
          ))}
        </ul>
      </section>
      <section className="glass import-card">
        <h3>By crate or playlist</h3>
        <p>Each imported playlist is a crate. Remove just the label, or delete its tracks (tracks that are also in other crates are kept).</p>
        {crates.length === 0 ? (
          <p className="muted">No crates yet.</p>
        ) : (
          <ul className="manage-list">
            {crates.map(([c, info]) => (
              <li key={c}>
                <span className="manage-name">
                  <strong>{c}</strong>
                  <span className="muted">
                    {info.total} track{info.total === 1 ? '' : 's'}
                    {info.only !== info.total ? `, ${info.only} only here` : ''}
                  </span>
                </span>
                <span className="manage-actions">
                  <button type="button" className="btn btn-small" onClick={() => void delCrate(c, info, false)}>
                    Remove crate
                  </button>
                  <button type="button" className="btn btn-small btn-danger" disabled={!info.only} onClick={() => void delCrate(c, info, true)}>
                    Delete {info.only} track{info.only === 1 ? '' : 's'}
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="glass import-card danger-zone">
        <h3>Start fresh</h3>
        <p>Delete every track in your library. Saved sets, the wishlist and your connections stay.</p>
        <div className="import-actions">
          <button
            type="button"
            className="btn btn-danger"
            onClick={async () => {
              const ok = await askConfirm({
                title: `Delete all ${tracks.length} tracks?`,
                body: <p>Your whole library is emptied. This can’t be undone.</p>,
                confirmLabel: `Delete all ${tracks.length}`,
                danger: true,
              });
              if (!ok) return;
              await api.clearLibrary();
              await reload();
              toast('Library cleared');
            }}
          >
            Delete all tracks
          </button>
        </div>
      </section>
      <p className="hint">To delete single tracks, tick them in Tracks and choose Delete selected, or open a track and choose Delete track.</p>
    </div>
  );
}

/* ================= Wishlist ================= */

function WishlistTab() {
  const { wishlist, reloadWishlist, reload, toast, go } = useApp();
  if (!wishlist.length)
    return (
      <EmptyState title="No saved discoveries" actions={<button type="button" className="btn" onClick={() => go('discover')}>Go to Discover</button>}>
        Tracks you save from Discover or from Play Next’s “listeners also play” list land here, separate from the tracks you own.
      </EmptyState>
    );
  return (
    <section className="glass lib-panel">
      <ul className="ext-list">
        {wishlist.map((w) => (
          <li key={w.id} className="ext-row">
            <Art track={{ artist: w.artist, title: w.title, genre: w.genre, artworkUrl: w.artworkUrl }} size={56} />
            <div className="ext-main">
              <strong>{w.title}</strong>
              <span>{w.artist}</span>
              <span className="ext-meta">
                {w.version && <span>{w.version}</span>}
                {w.genre && <span>{w.genre}</span>}
                {w.durationSec && <span>{formatTime(w.durationSec)}</span>}
                {w.note && <span>{w.note}</span>}
              </span>
              <span className="ext-source">
                Source: {w.source}{' '}
                {w.url && (
                  <a href={w.url} target="_blank" rel="noreferrer noopener">
                    Open track page<span aria-hidden> ↗</span>
                    <span className="sr-only"> (opens in a new tab)</span>
                  </a>
                )}
              </span>
            </div>
            <div className="ext-actions">
              <button
                type="button"
                className="btn"
                onClick={async () => {
                  try {
                    await api.addTrack({ artist: w.artist, title: w.title, version: w.version, genre: w.genre, duration: w.durationSec, artworkUrl: w.artworkUrl });
                    await api.deleteWishlist(w.id);
                    await Promise.all([reload(), reloadWishlist()]);
                    toast(`Moved “${w.title}” to your library`);
                  } catch (e) {
                    toast((e as Error).message, 'error');
                  }
                }}
              >
                I own it now
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={async () => {
                  await api.deleteWishlist(w.id);
                  await reloadWishlist();
                }}
              >
                Remove
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/* ================= Connections ================= */

function SettingsTab() {
  const { settings, saveSettings, toast, keyNotation, setKeyNotation } = useApp();
  const [lastfm, setLastfm] = useState<{ configured: boolean } | null>(null);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.crowdStatus().then(setLastfm).catch(() => setLastfm({ configured: false }));
  }, []);
  return (
    <div className="import-grid">
      <LiveSettingsCard />
      <section className="glass import-card">
        <h3>Display</h3>
        <p>How keys are written everywhere in the app. Matching always uses the same harmonic rules, whichever you pick.</p>
        <Segmented<KeyNotation>
          label="Key notation"
          value={keyNotation}
          onChange={setKeyNotation}
          options={(Object.keys(KEY_NOTATION_LABEL) as KeyNotation[]).map((k) => ({ value: k, label: KEY_NOTATION_LABEL[k] }))}
        />
      </section>
      <section className="glass import-card">
        <h3>Last.fm: what other listeners play</h3>
        <p>
          Play Next can blend in Last.fm’s “similar tracks” and “similar artists”, built from what millions of listeners play together. Needs a free Last.fm API
          key; no login. Only the playing track’s artist and title are sent, and results are cached for a week.
        </p>
        {lastfm?.configured ? (
          <div className="import-actions">
            <span className="chip chip-hit">✓ Connected</span>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={async () => {
                await api.crowdDeleteKey();
                setLastfm({ configured: false });
                toast('Disconnected Last.fm');
              }}
            >
              Disconnect
            </button>
          </div>
        ) : (
          <>
            <ol className="sp-steps">
              <li>
                Create an API account at{' '}
                <a href="https://www.last.fm/api/account/create" target="_blank" rel="noreferrer noopener">
                  last.fm/api/account/create<span className="sr-only"> (opens in a new tab)</span>
                </a>
                . Any app name works.
              </li>
              <li>Copy the API key (not the shared secret) and paste it here.</li>
            </ol>
            <div className="sp-client">
              <label className="field">
                <span>Last.fm API key</span>
                <input value={key} onChange={(e) => setKey(e.target.value)} placeholder="32 letters and numbers…" spellCheck={false} autoComplete="off" />
              </label>
              <button
                type="button"
                className="btn btn-primary"
                disabled={!key.trim() || busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await api.crowdSetKey(key.trim());
                    setLastfm({ configured: true });
                    setKey('');
                    toast('Last.fm connected');
                  } catch (e) {
                    toast((e as Error).message, 'error');
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {busy ? 'Checking…' : 'Connect Last.fm'}
              </button>
            </div>
          </>
        )}
      </section>
      <section className="glass import-card">
        <h3>Apple iTunes Search</h3>
        <p>
          Lets Discover search Apple’s catalogue and lets Add music analyse 30-second previews. No account or key. Sends search words (or artist and title) to Apple.
          Apple doesn’t supply BPM, key or energy itself.
        </p>
        <label className="check switch">
          <input type="checkbox" role="switch" aria-label="Apple iTunes Search" checked={settings.providerEnabled} onChange={(e) => void saveSettings({ providerEnabled: e.target.checked })} />
          <span>{settings.providerEnabled ? 'On' : 'Off'}</span>
        </label>
      </section>
      <section className="glass import-card">
        <h3>Spotify</h3>
        <p>Connect or disconnect Spotify in Add music → Spotify library.</p>
      </section>
      <section className="glass import-card">
        <h3>Where your data lives</h3>
        <p>Everything is stored on this computer, in %APPDATA%\Aero Crate\aero-crate.db for the Windows app. Uninstalling keeps it. Audio files are read on this PC and never uploaded.</p>
      </section>
    </div>
  );
}
