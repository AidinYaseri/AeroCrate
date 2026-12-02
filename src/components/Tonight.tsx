import { useEffect } from 'react';
import { gigDate, historyCsv, historyText, toM3U } from '../../shared/exporters';
import type { Track } from '../../shared/types';
import { downloadText } from '../download';
import { useApp } from '../state';
import { Art } from './ui';

/** Tonight's history: every track that became "now playing", with copy/CSV/M3U8 export and New gig. */
export function Tonight() {
  const { nowPlayingId, history: entries, historyBusy, reloadHistory, removeHistory, startNewGig, byId, toast, askConfirm, fmtKey } = useApp();

  useEffect(() => {
    void reloadHistory().catch((e: Error) => toast(e.message, 'error'));
  }, [reloadHistory, toast]);

  const tracks = entries.map((e) => byId.get(e.trackId)).filter((t): t is Track => !!t);
  const stamp = gigDate(entries);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(historyText(entries, byId, `Tonight, ${stamp}`));
      toast('Tracklist copied');
    } catch {
      downloadText(`Tracklist ${stamp}.txt`, historyText(entries, byId, `Tonight, ${stamp}`));
    }
  };

  const newGig = async () => {
    const ok = await askConfirm({
      title: 'Start a new gig?',
      body: <p>This clears tonight’s history ({tracks.length} tracks), Now playing, and the deck tempo, and un-marks every played track so they can be suggested again. Export the tracklist first if you want to keep it.</p>,
      confirmLabel: 'Start new gig',
    });
    if (!ok) return;
    try {
      await startNewGig();
      toast('New gig started');
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };

  return (
    <section className="tonight glass" aria-labelledby="tonight-title" data-tour="tonight">
      <header className="tonight-head">
        <h3 id="tonight-title">Tonight</h3>
        <span className="muted">
          {tracks.length} track{tracks.length === 1 ? '' : 's'}
        </span>
      </header>
      {tracks.length === 0 ? (
        <p className="muted small">Tracks you play appear here in order, with the time.</p>
      ) : (
        <ol className="tonight-list">
          {entries
            .map((e, i) => ({ e, i, t: byId.get(e.trackId) }))
            .filter((x) => x.t)
            .reverse()
            .map(({ e, i, t }) => (
              <li key={`${e.at}-${i}`} className={t!.id === nowPlayingId && i === entries.length - 1 ? 'is-now' : ''}>
                <span className="tl-time">{new Date(e.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                <Art track={t!} size={28} />
                <span className="tl-name">
                  <strong>{t!.title}</strong>
                  <span>{t!.artist}</span>
                </span>
                <span className="tl-meta">
                  {t!.bpm ?? '—'} {t!.camelot ? fmtKey(t!.camelot) : ''}
                </span>
                <button
                  type="button"
                  className="btn-icon tl-remove"
                  aria-label={`Remove ${t!.title} from tonight`}
                  title="Remove from history"
                  disabled={historyBusy}
                  onClick={() => void removeHistory(i).catch((e: Error) => toast(e.message, 'error'))}
                >
                  ✕
                </button>
              </li>
            ))}
        </ol>
      )}
      <div className="tonight-actions">
        <button type="button" className="btn btn-small" disabled={!tracks.length || historyBusy} onClick={copy}>
          Copy tracklist
        </button>
        <button type="button" className="btn btn-small" disabled={!tracks.length || historyBusy} onClick={() => downloadText(`Tonight ${stamp}.csv`, historyCsv(entries, byId), 'text/csv;charset=utf-8')}>
          CSV
        </button>
        <button
          type="button"
          className="btn btn-small"
          disabled={!tracks.length || historyBusy}
          title="Playlist for Rekordbox, Serato or Traktor"
          onClick={() => downloadText(`Tonight ${stamp}.m3u8`, toM3U(tracks, `Tonight ${stamp}`), 'audio/x-mpegurl;charset=utf-8')}
        >
          M3U8 playlist
        </button>
        <span className="spacer" />
        <button type="button" className="btn btn-small btn-ghost" disabled={historyBusy} onClick={newGig}>
          New gig
        </button>
      </div>
    </section>
  );
}
