/**
 * Live link UI: follow Serato DJ or rekordbox while you play.
 * - LiveSync (invisible): puts the track on air into Now playing and reloads the library when needed
 * - LivePill: title-bar status
 * - LivePanel: Play Next's live set card (decks, set so far, add missing tracks)
 * - LiveSettingsCard: switch it on, pick the app, auto-add
 */
import { useEffect, useRef, useState } from 'react';
import { LIVE_APP_NAME, type LiveApp, type LiveEntryView, type LiveStatus } from '../../shared/live';
import { normalizeKey } from '../../shared/camelot';
import { api } from '../api';
import { isFollowing, live, useLive } from '../live';
import { useApp } from '../state';
import { Segmented } from './ui';

const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const duration = (min: number) => (min >= 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min} min`);
const entryName = (e: LiveEntryView) => (e.hidden ? 'Streaming track (title hidden by rekordbox)' : e.title || 'Untitled');

/** Applies what the DJ app is playing to the whole app. Renders nothing. */
export function LiveSync() {
  const s = useLive();
  const { reload, setNowPlaying, setDeckBpm, toast } = useApp();
  const rev = useRef<number | null>(null);
  const applied = useRef('');

  useEffect(() => {
    if (!s) return;
    if (rev.current !== null && s.libraryRev !== rev.current) void reload();
    rev.current = s.libraryRev;
  }, [s, reload]);

  const now = isFollowing(s) ? s!.now : null;
  useEffect(() => {
    if (!now?.trackId) return;
    const key = `${now.id}|${now.trackId}`;
    if (applied.current === key) return;
    const first = applied.current === '';
    applied.current = key;
    setNowPlaying(now.trackId);
    setDeckBpm('');
    if (!first) toast(`${LIVE_APP_NAME[now.app]}: “${now.title}” is on air`);
  }, [now, setNowPlaying, setDeckBpm, toast]);
  return null;
}

/** Title-bar status: shows only while Live link is on. */
export function LivePill() {
  const s = useLive();
  const { go } = useApp();
  if (!s?.settings.enabled) return null;
  const following = isFollowing(s);
  return (
    <button
      type="button"
      className={`live-pill ${following ? 'is-live' : ''}`}
      onClick={() => go('next')}
      title={following ? `Following ${s.appName}. Open Play Next` : s.message || 'Live link is waiting for your DJ software'}
    >
      <span className="live-dot" aria-hidden />
      <span>{following ? `Live · ${s.appName}` : 'Live link: waiting'}</span>
    </button>
  );
}

function DeckRow({ e, isNow, onAdd }: { e: LiveEntryView; isNow: boolean; onAdd: (e: LiveEntryView) => void }) {
  const { fmtKey } = useApp();
  const cam = normalizeKey(e.key);
  return (
    <li className={`live-deck ${isNow ? 'is-now' : ''}`}>
      <span className="live-deck-no">{e.deck ? `Deck ${e.deck}` : 'History'}</span>
      <span className="live-deck-name">
        <strong>{entryName(e)}</strong>
        {!e.hidden && <span>{e.artist}</span>}
      </span>
      <span className="live-deck-meta">
        {e.bpm ? Math.round(e.bpm * 10) / 10 : '—'} {cam ? fmtKey(cam) : e.key}
      </span>
      <span className="live-deck-state">
        {isNow ? <span className="chip chip-hit">On air</span> : e.played ? <span className="chip">Played</span> : <span className="chip">Cued</span>}
      </span>
      {!e.trackId && !e.hidden && (
        <button type="button" className="btn btn-small" onClick={() => onAdd(e)}>
          Add to library
        </button>
      )}
    </li>
  );
}

/** Play Next card: the live set. */
export function LivePanel() {
  const s = useLive();
  const { toast, go, setLibraryTab } = useApp();
  const [showSet, setShowSet] = useState(false);
  if (!s) return null;

  const add = async (e: LiveEntryView) => {
    try {
      const t = await api.liveAdd(e.id);
      toast(`Added “${t.title}” to your library`);
      await live.refresh();
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };

  if (!s.settings.enabled) {
    if (!s.detected.serato && !s.detected.rekordbox) return null;
    const which = s.detected.serato && s.detected.rekordbox ? 'Serato DJ or rekordbox' : s.detected.serato ? 'Serato DJ' : 'rekordbox';
    return (
      <section className="live-panel glass live-off" aria-label="Live link">
        <p>
          <strong>Playing in {which}?</strong> Turn on Live link and Aero Crate follows along: Now playing, Tonight and the next recommendation update by themselves.
        </p>
        <button type="button" className="btn btn-primary btn-small" onClick={() => void live.save({ enabled: true }).catch((e) => toast((e as Error).message, 'error'))}>
          Turn on Live link
        </button>
      </section>
    );
  }

  const following = isFollowing(s);
  const decks = s.decks.length ? s.decks : s.now ? [s.now] : [];
  return (
    <section className={`live-panel glass ${following ? 'is-live' : ''}`} aria-labelledby="live-title" data-tour="live">
      <header className="live-head">
        <span className="live-dot" aria-hidden />
        <h3 id="live-title">{following ? `Live from ${s.appName}` : 'Live link'}</h3>
        {following && s.stats && (
          <span className="live-stats">
            {s.sessionStartedAt ? `since ${clock(s.sessionStartedAt)} · ` : ''}
            {duration(s.stats.minutes)} · {s.stats.tracks} track{s.stats.tracks === 1 ? '' : 's'}
            {s.stats.avgBpm ? ` · avg ${s.stats.avgBpm} BPM` : ''}
            {s.stats.minBpm && s.stats.maxBpm && s.stats.minBpm !== s.stats.maxBpm ? ` (${Math.round(s.stats.minBpm)}–${Math.round(s.stats.maxBpm)})` : ''}
          </span>
        )}
        <span className="spacer" />
        <button
          type="button"
          className="link-btn"
          onClick={() => {
            setLibraryTab('settings');
            go('library', { tab: 'settings' });
          }}
        >
          Settings
        </button>
      </header>
      {!following ? (
        <p className="muted small" role="status">
          {s.message || 'Waiting for your DJ software…'}
        </p>
      ) : (
        <>
          {decks.length > 0 ? (
            <ul className="live-decks">
              {decks.map((d) => (
                <DeckRow key={d.id} e={d} isNow={d.id === s.now?.id} onAdd={add} />
              ))}
            </ul>
          ) : (
            <p className="muted small">Load a track in {s.appName} and it shows up here.</p>
          )}
          {s.now && !s.now.trackId && (
            <p className="live-note small">
              {s.now.hidden
                ? 'rekordbox hides the title of streaming tracks. Connect Spotify (Library → Add music) so Aero Crate can look Spotify tracks up, or import them from Spotify.'
                : 'The track on air isn’t in your library yet, so there’s nothing to recommend from. Add it, or switch on “Add tracks I play” in Settings.'}
            </p>
          )}
          {s.played.length > 0 && (
            <div className="live-set">
              <button type="button" className="link-btn" aria-expanded={showSet} onClick={() => setShowSet((v) => !v)}>
                {showSet ? 'Hide' : 'Show'} the set so far ({s.played.length})
              </button>
              {showSet && (
                <ol className="live-set-list">
                  {s.played.map((e) => (
                    <li key={e.id}>
                      <span className="tl-time">{clock(e.startedAt)}</span>
                      <span className="tl-name">
                        <strong>{entryName(e)}</strong>
                        {!e.hidden && <span>{e.artist}</span>}
                      </span>
                      <span className="tl-meta">{e.bpm ? Math.round(e.bpm) : ''}</span>
                      {!e.trackId && !e.hidden && (
                        <button type="button" className="btn btn-small btn-ghost" onClick={() => void add(e)}>
                          Add
                        </button>
                      )}
                    </li>
                  ))}
                </ol>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}

const APP_OPTIONS: Array<{ value: 'auto' | LiveApp; label: string }> = [
  { value: 'auto', label: 'Automatic' },
  { value: 'serato', label: 'Serato DJ' },
  { value: 'rekordbox', label: 'rekordbox' },
];

function detectedText(s: LiveStatus) {
  const found = (['serato', 'rekordbox'] as LiveApp[]).filter((a) => s.detected[a]).map((a) => LIVE_APP_NAME[a]);
  return found.length ? `Found on this PC: ${found.join(' and ')}.` : 'Neither Serato DJ nor rekordbox was found on this PC.';
}

/** Library → Settings card. */
export function LiveSettingsCard() {
  const s = useLive();
  const { toast } = useApp();
  const save = (patch: Parameters<typeof live.save>[0]) => void live.save(patch).catch((e) => toast((e as Error).message, 'error'));
  return (
    <section className="glass import-card live-settings">
      <h3>Live link: Serato DJ & rekordbox</h3>
      <p>
        Run Aero Crate next to your DJ software. It reads the software’s play history (never changes it) and, when a new track goes on air, sets Now playing, logs it in
        Tonight and recommends what to play next. Serato updates the moment you start a track; rekordbox writes its history a little after a track starts.
      </p>
      <label className="check switch">
        <input type="checkbox" role="switch" aria-label="Live link" checked={!!s?.settings.enabled} onChange={(e) => save({ enabled: e.target.checked })} />
        <span>{s?.settings.enabled ? 'On' : 'Off'}</span>
      </label>
      {s && (
        <>
          <Segmented<'auto' | LiveApp> label="Follow" value={s.settings.app} onChange={(app) => save({ app })} options={APP_OPTIONS} size="md" />
          <label className="check">
            <input type="checkbox" checked={s.settings.autoAdd} onChange={(e) => save({ autoAdd: e.target.checked })} />
            <span>Add tracks I play that aren’t in my library (with the DJ software’s BPM and key)</span>
          </label>
          <p className="muted small" role="status">
            {detectedText(s)}
            {s.settings.enabled && (isFollowing(s) ? ` Following ${s.appName} now.` : s.message ? ` ${s.message}` : '')}
          </p>
        </>
      )}
    </section>
  );
}

/** Library → Add music card: read the rekordbox collection straight from rekordbox. */
export function RekordboxDirectImport({ onImported }: { onImported: (r: { added: number; warnings: string[] }) => void }) {
  const s = useLive();
  const { toast, reload } = useApp();
  const [busy, setBusy] = useState(false);
  if (!s?.detected.rekordbox) return null;
  return (
    <button
      type="button"
      className="btn btn-primary"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          const r = await api.liveImportRekordbox();
          await reload();
          onImported({ added: r.added, warnings: [`Read ${r.total} track${r.total === 1 ? '' : 's'} from rekordbox (rekordbox itself wasn’t changed).`, ...r.warnings] });
        } catch (e) {
          toast((e as Error).message, 'error');
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy ? 'Reading rekordbox…' : 'Import from rekordbox'}
    </button>
  );
}
