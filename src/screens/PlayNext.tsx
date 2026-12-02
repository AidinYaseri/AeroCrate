import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { KEY_NOTATION_LABEL, musicalName, type KeyNotation } from '../../shared/camelot';
import { missingFields } from '../../shared/normalize';
import { DIRECTION_LABEL } from '../../shared/playnext';
import { pairKey, reasonIcon, reasonTone, recommend, type CrowdData, type CrowdTrack, type Feedback, type Recommendation } from '../../shared/recommend';
import { formatPitch, pitchAdjustPct } from '../../shared/tempo';
import type { EnergyDirection, KeyStrictness, MixPrefs, Track } from '../../shared/types';
import { api } from '../api';
import { Art, CamelotWheel, EmptyState, Flags, KeyMatchTag, RemixBadge, Segmented, TrackPicker } from '../components/ui';
import { BpmTools } from '../components/BpmTools';
import { PlayButton } from '../components/PlayButton';
import { Tonight } from '../components/Tonight';
import { LivePanel } from '../components/LiveLink';
import { isFollowing, useLive } from '../live';
import { useApp } from '../state';

const DIR_ICON: Record<EnergyDirection, string> = { hold: '→', build: '↗', cool: '↘' };

type CrowdState = { status: 'off' | 'idle' | 'loading' | 'ready' | 'error'; data: CrowdData | null; error: string; forId?: string };

export function PlayNext() {
  const { keyNotation, setKeyNotation, fmtKey, fmtKeys, tracks, byId, settings, saveSettings, updateTrack, setPlayed, go, takeHandoff, handoff, openEditor, toast, reloadWishlist, nowPlayingId, setNowPlaying, deckBpm, setDeckBpm, direction, setDirection } = useApp();
  const [requestedFor, setRequestedFor] = useState<string | null>(null);
  const [heroId, setHeroId] = useState<string | null>(null);
  const [crowdOn, setCrowdOn] = useState(false);
  const [crowd, setCrowd] = useState<CrowdState>({ status: 'off', data: null, error: '' });
  const [feedback, setFeedback] = useState<Feedback>({});
  const [showPrefs, setShowPrefs] = useState(false);
  const [compare, setCompare] = useState(false);
  const prefs = settings.mixPrefs;
  const reqSeq = useRef(0);

  useEffect(() => {
    api.crowdStatus().then((s) => setCrowdOn(s.configured)).catch(() => undefined);
    api.feedback().then(setFeedback).catch(() => undefined);
  }, []);

  useEffect(() => {
    const h = takeHandoff();
    if (h) {
      setNowPlaying(h);
      setDeckBpm('');
    }
  }, [handoff, takeHandoff, setNowPlaying, setDeckBpm]);

  const current = nowPlayingId ? byId.get(nowPlayingId) ?? null : null;
  const deck = deckBpm ? Number(deckBpm) : current?.bpm ?? null;
  const requested = !!current && requestedFor === current.id;
  const result = useMemo(
    () => (current && requested ? recommend(current, tracks, { direction, deckBpm: deck, prefs, crowd: crowd.status === 'ready' && crowd.forId === current?.id ? crowd.data : null, feedback, limit: 8 }) : null),
    [current, requested, tracks, direction, deck, prefs, crowd, feedback],
  );
  const hero = result ? result.picks.find((p) => p.track.id === heroId) ?? result.picks[0] ?? null : null;
  const others = result ? result.picks.filter((p) => p !== hero).slice(0, 5) : [];

  const runRecommend = useCallback(
    async (t: Track | null = current) => {
      if (!t) return;
      setRequestedFor(t.id);
      setHeroId(null);
      setCompare(false);
      const seq = ++reqSeq.current;
      if (!crowdOn) return setCrowd({ status: 'off', data: null, error: '', forId: t.id });
      setCrowd({ status: 'loading', data: null, error: '', forId: t.id });
      try {
        const data = await api.crowdSimilar(t.artist, t.title);
        if (seq === reqSeq.current) setCrowd({ status: 'ready', data, error: '', forId: t.id });
      } catch (e) {
        if (seq === reqSeq.current) setCrowd({ status: 'error', data: null, error: (e as Error).message, forId: t.id });
      }
    },
    [current, crowdOn],
  );

  // Live link: when the DJ software puts a new track on air, recommend from it straight away
  const liveStatus = useLive();
  const liveDone = useRef('');
  const liveNow = isFollowing(liveStatus) ? liveStatus!.now : null;
  useEffect(() => {
    if (!liveNow?.trackId || !current || current.id !== liveNow.trackId) return;
    const key = `${liveNow.id}|${current.id}`;
    if (liveDone.current === key) return;
    liveDone.current = key;
    if (requestedFor !== current.id) void runRecommend(current);
  }, [liveNow, current, requestedFor, runRecommend]);

  // "R" recommends from anywhere on this screen (unless typing)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.key.toLowerCase() !== 'r' || e.ctrlKey || e.metaKey || e.altKey || /input|select|textarea/i.test(el.tagName) || document.querySelector('[role="dialog"]')) return;
      e.preventDefault();
      void runRecommend();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [runRecommend]);

  const choose = (id: string) => {
    setNowPlaying(id);
    setRequestedFor(null);
    setHeroId(null);
  };

  const playNext = (t: Track) => {
    if (current) void setPlayed([current.id], true);
    setNowPlaying(t.id);
    setDeckBpm(deck && t.bpm ? String(Math.round(deck * 10) / 10) : '');
    toast(`Now playing “${t.title}”`);
    void runRecommend(t);
  };

  const rate = async (t: Track, value: -1 | 1) => {
    if (!current) return;
    const key = pairKey(current, t);
    const next = feedback[key] === value ? 0 : value;
    try {
      setFeedback(await api.setFeedback(key, next));
      if (next === -1) setHeroId(null);
      toast(next === 1 ? 'Noted: good transition' : next === -1 ? 'Noted: you won’t see this ranked as high' : 'Rating cleared');
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };

  const setPrefs = (p: Partial<MixPrefs>) => void saveSettings({ mixPrefs: { ...prefs, ...p } });
  const playedCount = tracks.filter((t) => t.played).length;

  if (!tracks.length) {
    return (
      <EmptyState title="No tracks to mix yet" actions={<button type="button" className="btn btn-primary" onClick={() => go('library', { tab: 'add' })}>Add music</button>}>
        Play Next recommends what to mix in, using key, BPM, energy and what other listeners play.
      </EmptyState>
    );
  }

  return (
    <div className="recommend">
      <header className="page-head">
        <h2>Play Next</h2>
        <p>Pick the track that’s playing, press Recommend, and the best track to mix in next appears on the right.</p>
      </header>

      <div className="rec-grid">
        {/* ---------- LEFT: now playing ---------- */}
        <section className="rec-now" aria-labelledby="now-label" data-tour="now-playing">
          <LivePanel />
          <div className="deck-screen">
            <div className="deck-top">
              <span className="deck-label" id="now-label">
                1. Now playing
              </span>
              <TrackPicker tracks={tracks} value={nowPlayingId} onChange={choose} label="Track that's playing" placeholder={current ? 'Change track…' : 'Search for the track that’s playing…'} autoFocus={!current} />
            </div>
            {current ? (
              <>
                <div className="deck-track">
                  <Art track={current} size={88} />
                  <PlayButton track={current} size="lg" />
                  <div>
                    <div className="deck-title">{current.title}</div>
                    <div className="deck-artist">{current.artist}</div>
                    <RemixBadge t={current} />
                  </div>
                </div>
                <div className="readouts">
                  <div className="readout">
                    <span className="ro-label">BPM</span>
                    <span className="ro-value">{current.bpm ?? '—'}</span>
                    <BpmTools compact bpm={current.bpm} onChange={(b) => void updateTrack(current.id, { bpm: b })} />
                  </div>
                  <div className={`readout ro-key ${current.camelot?.endsWith('A') ? 'key-minor' : 'key-major'}`}>
                    <span className="ro-label">Key</span>
                    <span className="ro-value">{current.camelot ? fmtKey(current.camelot) : '—'}</span>
                    <span className="ro-sub">{current.camelot ? musicalName(current.camelot) : 'missing'}</span>
                  </div>
                  <div className="readout ro-energy">
                    <span className="ro-label">Energy</span>
                    <span className="ro-value">{current.energy ?? '—'}</span>
                    <div className="energy-rate" role="radiogroup" aria-label={`Rate the energy of ${current.title}`}>
                      {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
                        <button
                          key={n}
                          type="button"
                          role="radio"
                          aria-checked={current.energy === n}
                          aria-label={`Energy ${n}`}
                          title={`Rate energy ${n}`}
                          className={`er-seg ${current.energy !== null && n <= current.energy ? 'on' : ''}`}
                          style={{ ['--i' as string]: n - 1 }}
                          onClick={() => void updateTrack(current.id, { energy: n })}
                        />
                      ))}
                    </div>
                    {current.prov.energy === 'estimated' && <span className="ro-sub">estimated: tap to rate</span>}
                  </div>
                </div>
                <div className="deck-tempo">
                  <label htmlFor="deck-bpm" className="ro-label">
                    Deck tempo
                  </label>
                  <div className="tempo-ctl">
                    <button type="button" className="btn-nudge" aria-label="Tempo down 0.5 BPM" onClick={() => setDeckBpm(String(Math.round(((deck ?? 128) - 0.5) * 10) / 10))}>
                      −
                    </button>
                    <input id="deck-bpm" type="number" step="0.1" inputMode="decimal" value={deckBpm} placeholder={current.bpm ? String(current.bpm) : 'BPM'} onChange={(e) => setDeckBpm(e.target.value)} />
                    <button type="button" className="btn-nudge" aria-label="Tempo up 0.5 BPM" onClick={() => setDeckBpm(String(Math.round(((deck ?? 128) + 0.5) * 10) / 10))}>
                      +
                    </button>
                  </div>
                  <span className="deck-pitch">{current.bpm && deck ? `${formatPitch(pitchAdjustPct(current.bpm, deck))} on this deck` : 'Optional'}</span>
                </div>
                {missingFields(current).some((m) => m === 'BPM' || m === 'key') && (
                  <p className="deck-missing">
                    This track has no {missingFields(current).filter((m) => m === 'BPM' || m === 'key').join(' or ')}.{' '}
                    <button type="button" className="link-btn" onClick={() => go('library', { tab: 'add' })}>
                      Detect it
                    </button>
                  </p>
                )}
              </>
            ) : (
              <p className="deck-empty">Search above for the track that’s playing.</p>
            )}
          </div>

          <div className="deck-controls glass">
            <span className="ctl-label">2. Where should the energy go?</span>
            <Segmented
              label="Energy direction"
              size="lg"
              value={direction}
              onChange={setDirection}
              options={(['hold', 'build', 'cool'] as EnergyDirection[]).map((d) => ({ value: d, label: <><span aria-hidden className="dir-icon">{DIR_ICON[d]}</span> {DIRECTION_LABEL[d]}</> }))}
            />
            <button type="button" className="link-btn prefs-toggle" aria-expanded={showPrefs} onClick={() => setShowPrefs(!showPrefs)}>
              Key and tempo preferences
            </button>
            {showPrefs && (
              <div className="prefs">
                <span className="ctl-label">Show keys as</span>
                <Segmented<KeyNotation>
                  label="Key notation"
                  value={keyNotation}
                  onChange={setKeyNotation}
                  options={(Object.keys(KEY_NOTATION_LABEL) as KeyNotation[]).map((k) => ({ value: k, label: KEY_NOTATION_LABEL[k].split(' ')[0] }))}
                />
                <span className="ctl-label">Key matching</span>
                <Segmented<KeyStrictness>
                  label="Key matching strictness"
                  value={prefs.keyStrictness}
                  onChange={(v) => setPrefs({ keyStrictness: v })}
                  options={[
                    { value: 'strict', label: 'Strict' },
                    { value: 'normal', label: 'Normal' },
                    { value: 'loose', label: 'Loose' },
                  ]}
                />
                <label className="field">
                  <span>
                    Flag tempo changes over <b>{prefs.tempoTolerancePct}%</b>
                  </span>
                  <input type="range" min={1} max={10} step={0.5} value={prefs.tempoTolerancePct} onChange={(e) => setPrefs({ tempoTolerancePct: Number(e.target.value) })} />
                </label>
                <label className="check">
                  <input type="checkbox" checked={prefs.allowEnergyBoostKeys} onChange={(e) => setPrefs({ allowEnergyBoostKeys: e.target.checked })} />
                  <span>Allow energy-boost key moves (+2, diagonal)</span>
                </label>
              </div>
            )}
            <div className="played-row">
              <span>{playedCount} played tonight (hidden from suggestions)</span>
              <button type="button" className="link-btn" disabled={!playedCount} onClick={() => void setPlayed(tracks.filter((t) => t.played).map((t) => t.id), false)}>
                Reset played
              </button>
            </div>
          </div>
          <Tonight />
        </section>

        {/* ---------- MIDDLE: the button ---------- */}
        <div className="rec-action">
          <button type="button" data-tour="recommend" className="rec-go" disabled={!current} onClick={() => void runRecommend()} aria-keyshortcuts="R">
            <span className="rec-go-orb" aria-hidden>
              <svg viewBox="0 0 24 24" width="30" height="30">
                <path d="M5 12h12M12 6l6 6-6 6" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </span>
            <span className="rec-go-label">{requested ? 'Recommend again' : 'Recommend'}</span>
            <kbd aria-hidden>R</kbd>
          </button>
          <p className="rec-sources">
            {crowdOn ? (
              <>Uses key, BPM, energy and what Last.fm listeners play.</>
            ) : (
              <>
                Uses key, BPM and energy.{' '}
                <button type="button" className="link-btn" onClick={() => go('library', { tab: 'settings' })}>
                  Add other listeners’ picks
                </button>
              </>
            )}
          </p>
        </div>

        {/* ---------- RIGHT: the recommendation ---------- */}
        <section className="rec-result" aria-labelledby="rec-label" aria-live="polite" data-tour="result">
          <h3 className="rec-result-label" id="rec-label">
            3. Recommended next
          </h3>
          {!current ? (
            <EmptyState title="Start on the left">Choose the track that’s playing, then press Recommend.</EmptyState>
          ) : !requested ? (
            <EmptyState title="Ready when you are">
              Press <b>Recommend</b> (or the R key) to get the best track to mix in after “{current.title}”, heading for {DIRECTION_LABEL[direction].toLowerCase()}.
            </EmptyState>
          ) : !hero ? (
            <EmptyState title="Nothing left to suggest" actions={<button type="button" className="btn" onClick={() => void setPlayed(tracks.filter((t) => t.played).map((t) => t.id), false)}>Reset played</button>}>
              Every other track is marked played.
            </EmptyState>
          ) : (
            <>
              {crowd.status === 'loading' && <p className="rec-note">Checking what other listeners play…</p>}
              {crowd.status === 'error' && <p className="rec-note warn">Couldn’t get listener data ({crowd.error}). Showing key and BPM matches only.</p>}
              {crowd.status === 'ready' && !result?.usedCrowd && <p className="rec-note">Last.fm has no listener data for this track yet, so this pick is based on key, BPM and energy.</p>}
              <Hero
                pick={hero}
                current={current}
                deck={deck}
                feedback={feedback[pairKey(current, hero.track)] ?? 0}
                compare={compare}
                onCompare={() => setCompare(!compare)}
                onPlay={() => playNext(hero.track)}
                onRate={(v) => void rate(hero.track, v)}
                onPlayed={() => {
                  void setPlayed([hero.track.id], true);
                  setHeroId(null);
                }}
                onEdit={() => openEditor(hero.track.id)}
              />
              {others.length > 0 && (
                <div className="rec-others">
                  <h4>Other good options</h4>
                  <ol>
                    {others.map((p) => (
                      <li key={p.track.id}>
                        <button type="button" className="alt-row" onClick={() => setHeroId(p.track.id)} aria-label={`Show ${p.track.title} by ${p.track.artist}: ${fmtKeys(p.reasons.slice(0, 2).join(', '))}`}>
                          <Art track={p.track} size={40} />
                          <span className="alt-name">
                            <strong>{p.track.title}</strong>
                            <span>{p.track.artist}</span>
                          </span>
                          <span className="alt-num">{p.track.bpm ?? '—'}</span>
                          <span className={`alt-num ${p.track.camelot?.endsWith('A') ? 'key-minor' : p.track.camelot ? 'key-major' : ''}`}>{p.track.camelot ? fmtKey(p.track.camelot) : '—'}</span>
                          <KeyMatchTag m={p.transition.key} compact />
                          {p.crowdReason && (
                            <span className="crowd-dot" title={p.crowdReason}>
                              <span aria-hidden>♫</span>
                              <span className="sr-only">{p.crowdReason}</span>
                            </span>
                          )}
                          <span className="alt-score">{Math.round(p.total * 100)}%</span>
                        </button>
                      </li>
                    ))}
                  </ol>
                </div>
              )}
              {result && result.notOwned.length > 0 && (
                <NotOwned
                  items={result.notOwned}
                  current={current}
                  onSave={async (t) => {
                    try {
                      await api.addWishlist({ artist: t.artist, title: t.title, version: '', genre: '', durationSec: null, artworkUrl: t.imageUrl ?? '', source: 'Last.fm', url: t.url ?? '', note: `Listeners of ${current.title} play this` });
                      await reloadWishlist();
                      toast(`Saved “${t.title}” to your wishlist`);
                    } catch (e) {
                      toast((e as Error).message, 'error');
                    }
                  }}
                />
              )}
              {crowd.status === 'ready' && crowd.data && (
                <p className="credit">
                  Listener data from{' '}
                  <a href={crowd.data.sourceUrl ?? 'https://www.last.fm'} target="_blank" rel="noreferrer noopener">
                    Last.fm<span className="sr-only"> (opens in a new tab)</span>
                  </a>
                  .
                </p>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}

function Hero({ pick, current, deck, feedback, compare, onCompare, onPlay, onRate, onPlayed, onEdit }: { pick: Recommendation; current: Track; deck: number | null; feedback: number; compare: boolean; onCompare: () => void; onPlay: () => void; onRate: (v: -1 | 1) => void; onPlayed: () => void; onEdit: () => void }) {
  const { fmtKeys, fmtKey } = useApp();
  const t = pick.track;
  const tr = pick.transition;
  const d = tr.energyDelta;
  return (
    <article className="hero glass" aria-label={`Recommended: ${t.title} by ${t.artist}`}>
      <div className="hero-top">
        <Art track={t} size={112} />
        <PlayButton track={t} size="lg" />
        <div className="hero-name">
          <span className="hero-kicker">Best next track, {Math.round(pick.total * 100)}% match</span>
          <strong className="hero-title">{t.title}</strong>
          <span className="hero-artist">{t.artist}</span>
          <RemixBadge t={t} />
        </div>
      </div>
      <div className="hero-readouts">
        <div>
          <span className="ro-label">BPM</span>
          <b>{t.bpm ?? '—'}</b>
          <small>{tr.pitchPct !== null ? `${formatPitch(tr.pitchPct)} to match` : 'unknown'}</small>
        </div>
        <div>
          <span className="ro-label">Key</span>
          <b className={t.camelot?.endsWith('A') ? 'key-minor' : t.camelot ? 'key-major' : ''}>{t.camelot ? fmtKey(t.camelot) : '—'}</b>
          <KeyMatchTag m={tr.key} compact />
        </div>
        <div>
          <span className="ro-label">Energy</span>
          <b>{t.energy ?? '—'}</b>
          <small>{d === null ? 'unknown' : d > 0 ? `↑ +${d}` : d < 0 ? `↓ ${d}` : '= same'}</small>
        </div>
      </div>
      <ul className="hero-reasons" aria-label="Why this track">
        {pick.reasons.map((r) => {
          const tone = reasonTone(r, tr);
          return (
            <li key={r} className={tone === 'good' ? '' : `is-${tone}`}>
              <span aria-hidden>{reasonIcon(tone)}</span> {fmtKeys(r)}
            </li>
          );
        })}
      </ul>
      <Flags flags={pick.flags} />
      <div className="hero-actions">
        <button type="button" className="btn btn-primary" onClick={onPlay}>
          Play this next
        </button>
        <button type="button" className={`btn-icon thumb ${feedback > 0 ? 'on' : ''}`} aria-pressed={feedback > 0} aria-label="Good transition" title="Good transition" onClick={() => onRate(1)}>
          👍
        </button>
        <button type="button" className={`btn-icon thumb ${feedback < 0 ? 'on-bad' : ''}`} aria-pressed={feedback < 0} aria-label="Not this transition" title="Not this transition" onClick={() => onRate(-1)}>
          👎
        </button>
        <button type="button" className="btn btn-small" aria-expanded={compare} onClick={onCompare}>
          {compare ? 'Hide comparison' : 'Compare side by side'}
        </button>
        <button type="button" className="btn btn-small btn-ghost" onClick={onPlayed} title="Already played: hide it and show the next pick">
          Already played
        </button>
      </div>
      {compare && (
        <div className="q-compare">
          <DeckSide t={current} label="Playing now" deck={deck} />
          <div className="q-compare-mid">
            <CamelotWheel from={current.camelot} to={t.camelot} size={132} />
            <KeyMatchTag m={tr.key} />
            <p className="muted">
              Mix {Math.round(pick.mixScore * 100)}%{pick.crowdScore !== null ? `, listeners ${Math.round(pick.crowdScore * 100)}%` : ''}
            </p>
          </div>
          <DeckSide t={t} label="Up next" deck={deck} other={current} onEdit={onEdit} />
        </div>
      )}
    </article>
  );
}

function NotOwned({ items, current, onSave }: { items: CrowdTrack[]; current: Track; onSave: (t: CrowdTrack) => void }) {
  const { wishlist } = useApp();
  const saved = new Set(wishlist.map((w) => `${w.artist}|${w.title}`.toLowerCase()));
  return (
    <div className="rec-others not-owned">
      <h4>Listeners of “{current.title}” also play (not in your library)</h4>
      <ul>
        {items.map((t) => {
          const isSaved = saved.has(`${t.artist}|${t.title}`.toLowerCase());
          return (
            <li key={`${t.artist}|${t.title}`} className="alt-row static">
              <Art track={{ artist: t.artist, title: t.title, genre: '', artworkUrl: t.imageUrl ?? '' }} size={36} />
              <span className="alt-name">
                <strong>{t.title}</strong>
                <span>{t.artist}</span>
              </span>
              <span className="alt-score">{Math.round(t.match * 100)}%</span>
              {t.url && (
                <a className="src-link lastfm" href={t.url} target="_blank" rel="noreferrer noopener">
                  Last.fm<span aria-hidden> ↗</span>
                  <span className="sr-only"> (opens in a new tab)</span>
                </a>
              )}
              <button type="button" className="btn btn-small" disabled={isSaved} onClick={() => onSave(t)}>
                {isSaved ? '✓ Saved' : 'Save to wishlist'}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function DeckSide({ t, label, deck, other, onEdit }: { t: Track; label: string; deck: number | null; other?: Track; onEdit?: () => void }) {
  const { fmtKey, keyNotation } = useApp();
  return (
    <div className="deck-side">
      <span className="compare-label">{label}</span>
      <div className="deck-side-head">
        <Art track={t} size={56} />
        <div>
          <strong>{t.title}</strong>
          <span>{t.artist}</span>
        </div>
      </div>
      <div className="mini-readouts">
        <span>
          <b>{t.bpm ?? '—'}</b> BPM
        </span>
        <span>
          <b>{t.camelot ? fmtKey(t.camelot) : '—'}</b> {t.camelot && keyNotation !== 'musical' ? musicalName(t.camelot) : ''}
        </span>
        <span>
          <b>{t.energy ?? '—'}</b> energy
        </span>
      </div>
      {deck && t.bpm ? <span className="muted">{formatPitch(pitchAdjustPct(t.bpm, deck))} to reach {deck.toFixed(1)}</span> : null}
      <ul className="deck-side-tags">
        {(['groove', 'vocals', 'percussion', 'bassline', 'mood'] as const).map((c) =>
          t.tags[c].map((v) => {
            const shared = other?.tags[c].includes(v);
            return (
              <li key={`${c}-${v}`} className={`chip ${shared ? 'chip-hit' : ''}`}>
                {shared ? '✓ ' : ''}
                {v}
              </li>
            );
          }),
        )}
      </ul>
      {onEdit && (
        <button type="button" className="link-btn" onClick={onEdit}>
          Edit this track
        </button>
      )}
    </div>
  );
}
