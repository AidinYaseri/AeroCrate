import { useEffect } from 'react';
import type { Track } from '../../shared/types';
import { canPlay, player, usePlayer } from '../player';
import { useApp } from '../state';

/** Round play/pause button for auditioning a track. */
export function PlayButton({ track, size = 'md' }: { track: Track; size?: 'sm' | 'md' | 'lg' }) {
  const { settings, toast } = useApp();
  const st = usePlayer();
  const mine = st.trackId === track.id;
  const playing = mine && st.status === 'playing';
  const loading = mine && st.status === 'loading';
  const can = canPlay(track, settings.providerEnabled);
  useEffect(() => {
    if (mine && st.status === 'error' && st.error) toast(st.error, 'error');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mine, st.status, st.error]);
  return (
    <button
      type="button"
      className={`play-btn play-${size} ${playing ? 'is-playing' : ''} ${loading ? 'is-loading' : ''}`}
      disabled={!can.ok}
      aria-pressed={playing}
      aria-label={`${playing ? 'Pause' : 'Play'} ${track.title}${can.source === 'preview' ? ' (30-second preview)' : ''}`}
      title={can.ok ? (playing ? 'Pause' : can.why) : can.why}
      onClick={(e) => {
        e.stopPropagation();
        void player.toggle(track, settings.providerEnabled);
      }}
    >
      {loading ? (
        <span className="play-spin" aria-hidden />
      ) : playing ? (
        <svg viewBox="0 0 24 24" aria-hidden>
          <rect x="6" y="5" width="4" height="14" rx="1" />
          <rect x="14" y="5" width="4" height="14" rx="1" />
        </svg>
      ) : (
        <svg viewBox="0 0 24 24" aria-hidden>
          <path d="M8 5.5v13l11-6.5z" />
        </svg>
      )}
    </button>
  );
}

/** Title-bar strip showing what you're auditioning, with stop. */
export function NowAuditioning() {
  const st = usePlayer();
  if (!st.trackId || st.status === 'idle') return null;
  return (
    <div className="audition" role="status">
      <span className={`audition-dot ${st.status === 'playing' ? 'on' : ''}`} aria-hidden />
      <span className="audition-text">
        <small>{st.status === 'loading' ? 'Loading' : st.status === 'error' ? 'Can’t play' : st.source === 'preview' ? 'Preview' : 'Listening'}</small>
        <strong>{st.title}</strong>
      </span>
      <button type="button" className="btn-icon" aria-label="Stop listening" onClick={() => player.stop()}>
        ■
      </button>
    </div>
  );
}
