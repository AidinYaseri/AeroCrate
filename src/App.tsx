import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Discover } from './screens/Discover';
import { Home } from './screens/Home';
import { Library } from './screens/Library';
import { PlayNext } from './screens/PlayNext';
import { SetBuilder } from './screens/SetBuilder';
import { About } from './components/About';
import { Tour, tour } from './components/Tour';
import { ErrorBoundary } from './components/ErrorBoundary';
import { NowAuditioning } from './components/PlayButton';
import { LivePill, LiveSync } from './components/LiveLink';
import { TrackEditor } from './components/TrackEditor';
import { Art, Modal } from './components/ui';
import { useJobState } from './jobs';
import { useApp, usePrefs, type Screen } from './state';

/** In the order you'd use them: start, play, plan, find, manage. Number keys 1-5 jump here. */
const NAV: Array<{ id: Screen; label: string; hint: string; icon: ReactElement }> = [
  {
    id: 'home',
    label: 'Home',
    hint: 'What to do next',
    icon: (
      <svg viewBox="0 0 24 24" aria-hidden>
        <path d="M4 11 12 4l8 7" />
        <path d="M6 10v10h12V10" />
      </svg>
    ),
  },
  {
    id: 'next',
    label: 'Play Next',
    hint: 'Recommend the next track',
    icon: (
      <svg viewBox="0 0 24 24" aria-hidden>
        <circle cx="9" cy="12" r="7" />
        <circle cx="9" cy="12" r="1.6" />
        <path d="M18 7v10M21 10l-3-3-3 3" />
      </svg>
    ),
  },
  {
    id: 'set',
    label: 'Set Builder',
    hint: 'Plan a whole set',
    icon: (
      <svg viewBox="0 0 24 24" aria-hidden>
        <path d="M3 18c3 0 4-9 7-9s3 5 6 5 3-8 5-8" />
        <path d="M3 21h18" />
      </svg>
    ),
  },
  {
    id: 'discover',
    label: 'Discover',
    hint: 'Find similar-sounding tracks',
    icon: (
      <svg viewBox="0 0 24 24" aria-hidden>
        <circle cx="10.5" cy="10.5" r="6.5" />
        <path d="M15.5 15.5 21 21" />
      </svg>
    ),
  },
  {
    id: 'library',
    label: 'Library',
    hint: 'Add, fix and delete tracks',
    icon: (
      <svg viewBox="0 0 24 24" aria-hidden>
        <rect x="3" y="4" width="4" height="16" rx="1" />
        <rect x="9" y="4" width="4" height="16" rx="1" />
        <path d="m15.5 5 3.8-1 2.7 15.5-3.8 1z" />
      </svg>
    ),
  },
];

export function App() {
  const { screen, go, toasts, editTrackId, openEditor, loading, nowPlayingId, byId, confirmRequest } = useApp();
  const { motion, setMotion } = usePrefs();
  const mainRef = useRef<HTMLElement>(null);
  const [aboutOpen, setAboutOpen] = useState(false);
  const nowPlaying = nowPlayingId ? byId.get(nowPlayingId) : undefined;
  const fileJob = useJobState('files');
  const previewJob = useJobState('previews');
  const tagsJob = useJobState('tags');
  const activeJob = fileJob.running ? { label: 'Importing audio', p: fileJob.progress } : previewJob.running ? { label: 'Detecting BPM & key', p: previewJob.progress } : tagsJob.running ? { label: 'Adding genres', p: tagsJob.progress } : null;

  // Number keys 1-5 switch screens (ignored while typing or when a dialog is open)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.ctrlKey || e.metaKey || e.altKey || /input|select|textarea/i.test(el.tagName) || el.isContentEditable) return;
      if (document.querySelector('[role="dialog"]')) return;
      const n = Number(e.key);
      if (n >= 1 && n <= NAV.length) {
        e.preventDefault();
        go(NAV[n - 1].id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go]);

  // First launch: take the guided tour once
  useEffect(() => {
    if (!loading && !tour.seen()) tour.start();
  }, [loading]);

  // Move focus to the new screen's heading for keyboard and screen-reader users
  useEffect(() => {
    mainRef.current?.scrollTo?.(0, 0);
    window.scrollTo(0, 0);
  }, [screen]);

  const current = NAV.find((n) => n.id === screen) ?? NAV[0];

  return (
    <div className={`app screen-${screen}`}>
      <div className="sky" aria-hidden>
        <span className="sky-sheen" />
        <span className="bubble b1" />
        <span className="bubble b2" />
        <span className="bubble b3" />
        <span className="bubble b4" />
        <span className="bubble b5" />
      </div>
      <a href="#main" className="skip">
        Skip to content
      </a>
      <header className="titlebar">
        <button type="button" className="brand" onClick={() => go('home')} aria-label="Aero Crate, go to Home">
          <span className="brand-orb" aria-hidden />
          <span className="brand-name">Aero Crate</span>
        </button>
        <nav className="nav" aria-label="Screens" data-tour="nav">
          {NAV.map((n, i) => (
            <a
              key={n.id}
              href={`#${n.id}`}
              className={`nav-item ${n.id === 'library' ? 'nav-util' : ''} ${screen === n.id ? 'on' : ''}`}
              aria-current={screen === n.id ? 'page' : undefined}
              aria-keyshortcuts={String(i + 1)}
              title={`${n.hint} (key ${i + 1})`}
              onClick={(e) => {
                if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return; // let new-tab clicks work
                e.preventDefault();
                go(n.id);
              }}
            >
              {n.icon}
              <span>{n.label}</span>
            </a>
          ))}
        </nav>
        <div className="titlebar-tools">
          <NowAuditioning />
          <LivePill />
          {activeJob && (
            <button type="button" className="job-chip" onClick={() => go('library', { tab: 'add' })} title="Open progress">
              <span className="job-spin" aria-hidden />
              {activeJob.label} {activeJob.p.done}/{activeJob.p.total}
            </button>
          )}
          {nowPlaying && screen !== 'next' && (
            <button type="button" className="now-chip" onClick={() => go('next')} title="Open Play Next">
              <Art track={nowPlaying} size={26} />
              <span>
                <small>Now playing</small>
                <strong>{nowPlaying.title}</strong>
              </span>
            </button>
          )}
          <button type="button" data-tour="about" className="btn-icon about-btn" aria-label="About, shortcuts and credits" title="About, shortcuts and credits" onClick={() => setAboutOpen(true)}>
            ?
          </button>
          <label className="check motion-toggle" title="Turn off ambient effects and animations">
            <input type="checkbox" checked={motion === 'reduce'} onChange={(e) => setMotion(e.target.checked ? 'reduce' : 'system')} />
            <span>Reduce motion</span>
          </label>
        </div>
      </header>
      <main id="main" tabIndex={-1} ref={mainRef}>
        <h1 className="sr-only">{current.label}</h1>
        <ErrorBoundary key={screen} onHome={() => go('home')}>
        {loading ? (
          <p className="loading">Loading your library…</p>
        ) : screen === 'home' ? (
          <Home />
        ) : screen === 'discover' ? (
          <Discover />
        ) : screen === 'next' ? (
          <PlayNext />
        ) : screen === 'set' ? (
          <SetBuilder />
        ) : (
          <Library />
        )}
        </ErrorBoundary>
      </main>
      {editTrackId && <TrackEditor id={editTrackId} onClose={() => openEditor(null)} />}
      {aboutOpen && <About onClose={() => setAboutOpen(false)} />}
      <Tour />
      <LiveSync />
      {confirmRequest && (
        <Modal title={confirmRequest.title} onClose={() => confirmRequest.resolve(false)}>
          <div className="confirm-body">{confirmRequest.body}</div>
          <footer className="modal-foot">
            <span className="spacer" />
            <button type="button" className="btn btn-ghost" data-autofocus onClick={() => confirmRequest.resolve(false)}>
              Cancel
            </button>
            <button type="button" className={`btn ${confirmRequest.danger ? 'btn-danger-solid' : 'btn-primary'}`} onClick={() => confirmRequest.resolve(true)}>
              {confirmRequest.confirmLabel}
            </button>
          </footer>
        </Modal>
      )}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.tone}`}>
            {t.text}
          </div>
        ))}
      </div>
    </div>
  );
}
