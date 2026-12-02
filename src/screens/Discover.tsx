import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { keyRelation, scoreKey } from '../../shared/camelot';
import { profileFromDescription, profileFromTrack, rankSimilar, textSearch, type DiscoverFilters, type Match, type SoundProfile } from '../../shared/discover';
import { formatTime } from '../../shared/tempo';
import { TAG_CATEGORIES, type ExternalResult, type Track } from '../../shared/types';
import { CATEGORY_LABEL } from '../../shared/vibe';
import { api } from '../api';
import { Art, BpmPill, EmptyState, EnergyMeter, KeyMatchTag, KeyPill, RemixBadge, ScoreRing, Segmented, TrackPicker } from '../components/ui';
import { PlayButton } from '../components/PlayButton';
import { useApp } from '../state';

type Mode = 'describe' | 'reference' | 'search';
type Source = 'library' | 'external';

const EXAMPLES = [
  'funky tech house with a rolling bassline, a vocal hook, and a late-night feel',
  'sunny tropical house with steel drums and female vocals',
  'disco funky house with diva vocals and a slap bassline',
  'dark hypnotic tech house, instrumental, 128 bpm',
];

export function Discover() {
  const { tracks, settings, go, openEditor, toast, wishlist, reloadWishlist } = useApp();
  const [mode, setMode] = useState<Mode>('describe');
  const [source, setSource] = useState<Source>('library');
  const [text, setText] = useState('');
  const [refId, setRefId] = useState<string | null>(null);
  const [filters, setFilters] = useState<DiscoverFilters>({});
  const [openId, setOpenId] = useState<string | null>(null);
  const [shown, setShown] = useState(120);
  const [ext, setExt] = useState<{ loading: boolean; error: string; results: ExternalResult[]; sent: string }>({ loading: false, error: '', results: [], sent: '' });
  const externalRequest = useRef(0);
  const q = useDeferredValue(text);

  const genres = useMemo(() => Array.from(new Set(tracks.map((t) => t.genre).filter(Boolean))).sort(), [tracks]);
  const vibes = useMemo(() => Array.from(new Set(tracks.flatMap((t) => TAG_CATEGORIES.flatMap((c) => t.tags[c])))).sort(), [tracks]);
  const ref = refId ? tracks.find((t) => t.id === refId) ?? null : null;

  const { profile, understood } = useMemo((): { profile: SoundProfile | null; understood: string[] } => {
    if (mode === 'reference') return { profile: ref ? profileFromTrack(ref) : null, understood: [] };
    if (mode === 'describe' && q.trim()) {
      const r = profileFromDescription(q, genres);
      return { profile: r.profile, understood: r.parsed.understood };
    }
    return { profile: null, understood: [] };
  }, [mode, q, ref, genres]);

  const matches: Match[] = useMemo(() => {
    if (profile) return rankSimilar(profile, tracks, { excludeId: ref?.id, filters, limit: 60 });
    const base = mode === 'search' ? textSearch(q, tracks) : tracks;
    return rankSimilar({ tags: { groove: [], vocals: [], percussion: [], bassline: [], mood: [] } }, base, { filters })
      .map((m) => ({ ...m, score: -1, explanation: '' }))
      .sort((a, b) => a.track.artist.localeCompare(b.track.artist) || a.track.title.localeCompare(b.track.title));
  }, [profile, tracks, ref, filters, mode, q]);

  const externalTerm = useMemo(() => {
    if (mode === 'reference') return ref ? `${ref.artist} ${ref.genre}`.trim() : '';
    if (mode === 'describe') {
      // Keep the words Apple can match (genre, groove words, names) in the order they were typed.
      const r = profileFromDescription(text, genres);
      const keep = new Set([...(r.parsed.genre ?? '').split(' '), ...r.parsed.leftover, ...r.parsed.tags.groove].filter(Boolean));
      const words = text.toLowerCase().replace(/[.,;!]/g, ' ').split(/\s+/).filter((w) => keep.has(w));
      return words.slice(0, 6).join(' ') || text;
    }
    return text;
  }, [mode, ref, text, genres]);

  const runExternal = useCallback(async () => {
    const request = ++externalRequest.current;
    if (source !== 'external' || !externalTerm.trim()) {
      setExt({ loading: false, error: '', results: [], sent: '' });
      return;
    }
    setExt({ loading: true, error: '', results: [], sent: externalTerm });
    try {
      const r = await api.providerSearch(externalTerm);
      if (request === externalRequest.current) setExt({ loading: false, error: '', results: r.results, sent: externalTerm });
    } catch (e) {
      if (request === externalRequest.current) setExt({ loading: false, error: (e as Error).message, results: [], sent: externalTerm });
    }
  }, [source, externalTerm]);

  useEffect(() => {
    // Invalidate the previous response as soon as the query changes, before the debounce fires.
    ++externalRequest.current;
    const searching = source === 'external' && !!externalTerm.trim();
    setExt({ loading: searching, error: '', results: [], sent: searching ? externalTerm : '' });
    const id = searching ? setTimeout(() => void runExternal(), 450) : undefined;
    return () => {
      clearTimeout(id);
      ++externalRequest.current;
    };
  }, [source, externalTerm, runExternal]);

  const filterCount = Object.values(filters).filter((v) => v !== undefined && v !== '').length;
  const open = matches.find((m) => m.track.id === openId) ?? null;
  const ranked = !!profile;

  return (
    <div className="discover">
      <header className="page-head">
        <h2>Discover</h2>
        <p>Find tracks that sound like one you love, or describe the sound you want. Use the filters on the left to narrow it down.</p>
      </header>
      <aside className="rail glass" aria-label="Filters">
        <h2 className="rail-title">Filters</h2>
        <fieldset className="field-row">
          <legend>BPM</legend>
          <label>
            <span className="sr-only">Minimum BPM</span>
            <input type="number" inputMode="decimal" placeholder="120" value={filters.bpmMin ?? ''} onChange={(e) => setFilters({ ...filters, bpmMin: e.target.value ? Number(e.target.value) : undefined })} />
          </label>
          <span aria-hidden>to</span>
          <label>
            <span className="sr-only">Maximum BPM</span>
            <input type="number" inputMode="decimal" placeholder="128" value={filters.bpmMax ?? ''} onChange={(e) => setFilters({ ...filters, bpmMax: e.target.value ? Number(e.target.value) : undefined })} />
          </label>
        </fieldset>
        <label className="field">
          <span>Genre</span>
          <select value={filters.genre ?? ''} onChange={(e) => setFilters({ ...filters, genre: e.target.value || undefined })}>
            <option value="">Any genre</option>
            {genres.map((g) => (
              <option key={g}>{g}</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Vibe tag</span>
          <select value={filters.vibe ?? ''} onChange={(e) => setFilters({ ...filters, vibe: e.target.value || undefined })}>
            <option value="">Any vibe</option>
            {vibes.map((g) => (
              <option key={g}>{g}</option>
            ))}
          </select>
        </label>
        <fieldset className="field-row">
          <legend>Energy</legend>
          <label>
            <span className="sr-only">Minimum energy</span>
            <select value={filters.energyMin ?? ''} onChange={(e) => setFilters({ ...filters, energyMin: e.target.value ? Number(e.target.value) : undefined })}>
              <option value="">1</option>
              {Array.from({ length: 9 }, (_, i) => i + 2).map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </label>
          <span aria-hidden>to</span>
          <label>
            <span className="sr-only">Maximum energy</span>
            <select value={filters.energyMax ?? ''} onChange={(e) => setFilters({ ...filters, energyMax: e.target.value ? Number(e.target.value) : undefined })}>
              {Array.from({ length: 9 }, (_, i) => i + 1).map((n) => (
                <option key={n}>{n}</option>
              ))}
              <option value="">10</option>
            </select>
          </label>
        </fieldset>
        <button type="button" className="btn btn-ghost" disabled={!filterCount} onClick={() => setFilters({})}>
          Clear filters{filterCount ? ` (${filterCount})` : ''}
        </button>
        {source === 'external' && filterCount > 0 && <p className="hint">Filters apply to your library only. Apple doesn’t supply BPM, key or energy.</p>}
        <div className="rail-foot">
          <button type="button" className="link-btn" onClick={() => go('library', { tab: 'wishlist' })}>
            Wishlist: {wishlist.length} saved
          </button>
        </div>
      </aside>

      <section className="discover-main">
        <div className="search-hero glass" data-tour="discover-search">
          <div className="hero-row">
            <Segmented
              label="Search mode"
              value={mode}
              onChange={(m) => {
                setMode(m);
                setOpenId(null);
              }}
              options={[
                { value: 'describe', label: 'Describe a sound' },
                { value: 'reference', label: 'Like this track' },
                { value: 'search', label: 'Artist or title' },
              ]}
            />
            <div className="source-switch">
              <Segmented
                label="Where to search"
                value={source}
                onChange={(s) => {
                  if (s === 'external' && !settings.providerEnabled) {
                    toast('Connect Apple iTunes Search in Library → Settings to search outside your library.');
                    return;
                  }
                  setSource(s);
                  setOpenId(null);
                }}
                options={[
                  { value: 'library', label: 'My library' },
                  { value: 'external', label: settings.providerEnabled ? 'Apple catalog' : 'Apple catalog (off)', hint: settings.providerEnabled ? 'Searches Apple iTunes Search' : 'Not connected' },
                ]}
              />
            </div>
          </div>
          {mode === 'reference' ? (
            <div className="ref-row">
              {ref ? (
                <div className="ref-chip">
                  <Art track={ref} size={44} />
                  <span>
                    <strong>{ref.title}</strong>
                    <span>{ref.artist}</span>
                  </span>
                  <BpmPill bpm={ref.bpm} />
                  <KeyPill camelot={ref.camelot} keyRaw={ref.keyRaw} />
                  <button type="button" className="btn-icon" aria-label="Clear reference track" onClick={() => setRefId(null)}>
                    ✕
                  </button>
                </div>
              ) : (
                <TrackPicker tracks={tracks} value={refId} onChange={setRefId} label="Reference track" placeholder="Pick a reference track from your library…" />
              )}
            </div>
          ) : (
            <label className="hero-input">
              <span className="sr-only">{mode === 'describe' ? 'Describe the sound you want' : 'Search artist or title'}</span>
              <input
                type="search"
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder={mode === 'describe' ? 'Describe it: funky tech house, rolling bassline, vocal hook, late-night…' : 'Artist or title…'}
              />
            </label>
          )}
          {mode === 'describe' && !text && (
            <div className="examples">
              <span className="examples-label">Try</span>
              {EXAMPLES.map((e) => (
                <button key={e} type="button" className="chip chip-btn" onClick={() => setText(e)}>
                  {e}
                </button>
              ))}
            </div>
          )}
          {mode === 'describe' && understood.length > 0 && (
            <div className="understood" aria-live="polite">
              <span className="examples-label">Matching on</span>
              {understood.map((u) => (
                <span key={u} className="chip chip-understood">
                  {u}
                </span>
              ))}
            </div>
          )}
        </div>

        {source === 'library' ? (
          tracks.length === 0 ? (
            <EmptyState
              title="Your crate is empty"
              actions={
                <button type="button" className="btn btn-primary" onClick={() => go('library', { tab: 'add' })}>
                  Add music
                </button>
              }
            >
              Discover ranks your own tracks by sound. Add audio files, Spotify playlists, a Rekordbox XML or a CSV to start.
            </EmptyState>
          ) : mode === 'reference' && !ref ? (
            <EmptyState title="Pick a reference track">Choose a track above and Discover ranks the rest of your library by genre, groove, bassline, vocals, percussion, mood and BPM.</EmptyState>
          ) : matches.length === 0 && !filterCount ? (
            <EmptyState title={`No tracks match “${q.trim()}”`} actions={<button type="button" className="btn" onClick={() => setText('')}>Clear search</button>}>
              Check the spelling, or search for part of an artist or title.
            </EmptyState>
          ) : matches.length === 0 ? (
            <EmptyState
              title="Nothing matches these filters"
              actions={
                <>
                  <button type="button" className="btn" onClick={() => setFilters({})}>Clear filters</button>
                  {q.trim() && <button type="button" className="btn btn-ghost" onClick={() => setText('')}>Clear search</button>}
                </>
              }
            >
              Widen the BPM or energy range, or pick another genre.
            </EmptyState>
          ) : (
            <div className={`results-wrap ${open ? 'has-compare' : ''}`}>
              <div>
                <p className="results-head" aria-live="polite">
                  {ranked ? `${matches.length} tracks ranked by sound similarity` : `Browsing ${matches.length} tracks`}
                </p>
                <ul className="grid-cards">
                  {matches.slice(0, shown).map((m) => (
                    <li key={m.track.id}>
                      <button type="button" className={`card ${openId === m.track.id ? 'card-open' : ''} ${m.track.played ? 'is-played' : ''}`} aria-expanded={openId === m.track.id} onClick={() => setOpenId(openId === m.track.id ? null : m.track.id)}>
                        <span className="card-art">
                          <Art track={m.track} size={148} />
                          {ranked && <ScoreRing score={m.score} />}
                        </span>
                        <span className="card-body">
                          <span className="card-title">{m.track.title || 'Untitled'}</span>
                          <span className="card-artist">{m.track.artist || 'Unknown artist'}</span>
                          <RemixBadge t={m.track} />
                          <span className="card-pills">
                            <BpmPill bpm={m.track.bpm} />
                            <KeyPill camelot={m.track.camelot} keyRaw={m.track.keyRaw} />
                            <EnergyMeter energy={m.track.energy} estimated={m.track.prov.energy === 'estimated'} />
                          </span>
                          {ranked && <span className="card-why">{m.explanation}</span>}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
                {matches.length > shown && (
                  <button type="button" className="btn btn-ghost show-more" onClick={() => setShown(shown + 240)}>
                    Show more ({matches.length - shown} left)
                  </button>
                )}
              </div>
              {open && (
                <Compare
                  match={open}
                  reference={ref}
                  description={mode === 'describe' ? understood : []}
                  onClose={() => setOpenId(null)}
                  onUseAsRef={() => {
                    setMode('reference');
                    setRefId(open.track.id);
                    setOpenId(null);
                  }}
                  onPlayNext={() => go('next', { focusTrack: open.track.id })}
                  onEdit={() => openEditor(open.track.id)}
                />
              )}
            </div>
          )
        ) : (
          <ExternalResults
            state={ext}
            libraryTracks={tracks}
            wishlistUrls={new Set(wishlist.map((w) => w.url))}
            onRetry={runExternal}
            onSave={async (r) => {
              try {
                await api.addWishlist({ artist: r.artist, title: r.title, version: r.version, genre: r.genre ?? '', durationSec: r.durationSec ?? null, artworkUrl: r.artworkUrl ?? '', source: r.source, url: r.url, note: '' });
                await reloadWishlist();
                toast(`Saved “${r.title}” to your wishlist`);
              } catch (e) {
                toast((e as Error).message, 'error');
              }
            }}
          />
        )}
      </section>
    </div>
  );
}

function Compare({ match, reference, description, onClose, onUseAsRef, onPlayNext, onEdit }: { match: Match; reference: Track | null; description: string[]; onClose: () => void; onUseAsRef: () => void; onPlayNext: () => void; onEdit: () => void }) {
  const { fmtKey } = useApp();
  const t = match.track;
  const km = reference ? scoreKey(reference.camelot, t.camelot) : null;
  return (
    <aside className="compare glass-strong" aria-label={`Comparison for ${t.title}`}>
      <header className="compare-head">
        <h3>{reference ? 'Side by side' : 'Why it matches'}</h3>
        <button type="button" className="btn-icon" onClick={onClose} aria-label="Close comparison">
          ✕
        </button>
      </header>
      <div className={`compare-cols ${reference ? '' : 'single'}`}>
        {reference && <CompareCol t={reference} label="Reference" other={t} />}
        <CompareCol t={t} label={reference ? 'Match' : 'Track'} other={reference ?? undefined} />
      </div>
      {reference && km && keyRelation(reference.camelot, t.camelot) !== 'unknown' && (
        <p className="compare-key">
          <KeyMatchTag m={km} />
          <span>
            {fmtKey(reference.camelot)} → {fmtKey(t.camelot)}
            {reference.bpm && t.bpm ? `, ${t.bpm - reference.bpm >= 0 ? '+' : '−'}${Math.abs(Math.round((t.bpm - reference.bpm) * 10) / 10)} BPM` : ''}
          </span>
        </p>
      )}
      {!reference && description.length > 0 && (
        <p className="compare-desc">
          You asked for{' '}
          {description.map((d) => (
            <span key={d} className={`chip ${match.matched.some((m) => m.toLowerCase().includes(d.split(' ')[0])) ? 'chip-hit' : ''}`}>
              {d}
            </span>
          ))}
        </p>
      )}
      {match.score >= 0 && (
        <p className="compare-why">
          <strong>{Math.round(match.score * 100)}% match.</strong> {match.explanation}
        </p>
      )}
      <div className="compare-actions">
        <button type="button" className="btn btn-primary" onClick={onPlayNext}>
          Load in Play Next
        </button>
        <button type="button" className="btn" onClick={onUseAsRef}>
          Use as reference
        </button>
        <button type="button" className="btn btn-ghost" onClick={onEdit}>
          Edit tags
        </button>
      </div>
    </aside>
  );
}

function CompareCol({ t, label, other }: { t: Track; label: string; other?: Track }) {
  return (
    <div className="compare-col">
      <span className="compare-label">{label}</span>
      <span className="compare-art">
        <Art track={t} size={96} />
        <PlayButton track={t} size="md" />
      </span>
      <strong className="compare-title">{t.title}</strong>
      <span className="compare-artist">{t.artist}</span>
      <RemixBadge t={t} />
      <span className="card-pills">
        <BpmPill bpm={t.bpm} />
        <KeyPill camelot={t.camelot} keyRaw={t.keyRaw} />
      </span>
      <EnergyMeter energy={t.energy} estimated={t.prov.energy === 'estimated'} />
      <span className="compare-genre">
        {t.genre || 'No genre'}
        {t.subgenre ? `, ${t.subgenre}` : ''}
      </span>
      <dl className="compare-tags">
        {TAG_CATEGORIES.map((c) => (
          <div key={c}>
            <dt>{CATEGORY_LABEL[c]}</dt>
            <dd>
              {t.tags[c].length ? (
                t.tags[c].map((v) => {
                  const shared = other?.tags[c].includes(v);
                  return (
                    <span key={v} className={`chip ${shared ? 'chip-hit' : ''}`}>
                      {shared && <span aria-label="shared">✓ </span>}
                      {v}
                    </span>
                  );
                })
              ) : (
                <span className="muted">none</span>
              )}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function ExternalResults({ state, libraryTracks, wishlistUrls, onRetry, onSave }: { state: { loading: boolean; error: string; results: ExternalResult[]; sent: string }; libraryTracks: Track[]; wishlistUrls: Set<string>; onRetry: () => void; onSave: (r: ExternalResult) => void }) {
  const owned = useMemo(() => new Set(libraryTracks.map((t) => `${t.artist}|${t.title}`.toLowerCase())), [libraryTracks]);
  if (!state.sent && !state.loading) return <EmptyState title="Search the Apple catalog">Type a description, artist or title above. Discover sends only the search words to Apple.</EmptyState>;
  return (
    <div>
      <p className="results-head" aria-live="polite">
        {state.loading ? 'Searching Apple…' : `${state.results.length} results from Apple iTunes Search for “${state.sent}”, in Apple’s relevance order`}
      </p>
      <p className="hint">Apple supplies artist, title, album, genre, length, artwork and a store link. It doesn’t supply BPM, key or energy.</p>
      {state.error && (
        <div className="notice notice-bad" role="alert">
          {state.error}{' '}
          <button type="button" className="link-btn" onClick={onRetry}>
            Try again
          </button>
        </div>
      )}
      <ul className="ext-list">
        {state.results.map((r) => {
          const saved = wishlistUrls.has(r.url);
          const inLib = owned.has(`${r.artist}|${r.title}`.toLowerCase());
          return (
            <li key={r.externalId} className="ext-row glass">
              <Art track={{ artist: r.artist, title: r.title, genre: r.genre ?? '', artworkUrl: r.artworkUrl ?? '' }} size={64} />
              <div className="ext-main">
                <strong>{r.title}</strong>
                <span>{r.artist}</span>
                {r.version && <span className="version">{r.version}</span>}
                <span className="ext-meta">
                  {r.album && <span>{r.album}</span>}
                  {r.genre && <span>{r.genre}</span>}
                  {r.durationSec && <span>{formatTime(r.durationSec)}</span>}
                  {r.releaseYear && <span>{r.releaseYear}</span>}
                </span>
                <span className="ext-source">
                  Source: {r.source}{' '}
                  {r.url && (
                    <a href={r.url} target="_blank" rel="noreferrer noopener">
                      Open track page<span aria-hidden> ↗</span>
                      <span className="sr-only"> (opens in a new tab)</span>
                    </a>
                  )}
                </span>
              </div>
              <div className="ext-actions">
                {inLib && <span className="chip chip-hit">✓ In your library</span>}
                <button type="button" className="btn" disabled={saved} onClick={() => onSave(r)}>
                  {saved ? '✓ On wishlist' : 'Save to wishlist'}
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
