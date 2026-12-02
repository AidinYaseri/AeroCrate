/**
 * Guided tour: walks through the app screen by screen, spotlighting the real controls.
 * Starts on first launch; replay from Home or the ? (About) dialog.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useApp, type LibraryTab, type Screen } from '../state';

interface Step {
  screen: Screen;
  tab?: LibraryTab;
  /** data-tour target; when missing on screen the card is centred */
  target?: string;
  title: string;
  body: string;
}

const STEPS: Step[] = [
  {
    screen: 'home',
    title: 'Welcome to Aero Crate',
    body: 'A one-minute tour of the app. It finds what to mix in next, plans whole sets and digs up tracks that sound alike. Use Next, or the arrow keys.',
  },
  { screen: 'home', target: 'nav', title: 'Five screens', body: 'Home, Play Next, Set Builder, Discover and Library. Press 1 to 5 to jump between them from anywhere.' },
  { screen: 'home', target: 'home-steps', title: 'What to do next', body: 'Home always shows your next step: add music, detect BPM and key, and connect Last.fm for other listeners’ picks.' },
  {
    screen: 'library',
    tab: 'add',
    target: 'add-music',
    title: 'Bring in your music',
    body: 'Import MP3, FLAC or WAV files (BPM, key and energy are detected for you), your Spotify playlists, your rekordbox collection or a CSV.',
  },
  { screen: 'library', tab: 'tracks', target: 'library-tabs', title: 'Your library', body: 'Sort and filter your tracks, fix details, tidy up or delete imports, and change settings like how keys are shown.' },
  { screen: 'next', target: 'now-playing', title: 'Play Next: what’s playing', body: 'During a set, search for the track that’s playing. Fix its BPM with ÷2, ×2 or Tap, and tap the energy bar to rate it.' },
  { screen: 'next', target: 'recommend', title: 'Press Recommend', body: 'Choose where the energy should go, then press Recommend (or R). It weighs key, tempo, energy, vibe and what other listeners play.' },
  { screen: 'next', target: 'result', title: 'Your next track', body: 'The best match appears here with the reasons. Press play to listen, thumbs up or down to teach it, and Play this next to keep the chain going.' },
  { screen: 'next', target: 'tonight', title: 'Tonight', body: 'Everything you play is logged with the time. Turn on Live link in Library → Settings and Serato DJ or rekordbox fill this in for you, with a new recommendation for every track.' },
  { screen: 'set', target: 'set-config', title: 'Set Builder', body: 'Before a gig: choose tracks and an energy shape, generate a running order, then drag, lock and replace tracks. Export to M3U8 or CSV.' },
  { screen: 'discover', target: 'discover-search', title: 'Discover', body: 'Describe a sound (“dark rolling bassline, late night”) or pick a track you love, and Discover ranks what sounds most alike.' },
  { screen: 'home', target: 'about', title: 'Help is always here', body: 'The ? button has keyboard shortcuts, where your data is saved, and a button to replay this tour. Enjoy the mix.' },
];

const DONE_KEY = 'aero-tour-done';

/* ---------- tiny store so any screen can start the tour ---------- */
let tourIndex: number | null = null;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
export const tour = {
  start() {
    tourIndex = 0;
    emit();
  },
  stop() {
    tourIndex = null;
    try {
      localStorage.setItem(DONE_KEY, '1');
    } catch {
      /* ignore */
    }
    emit();
  },
  go(i: number) {
    tourIndex = Math.max(0, Math.min(STEPS.length - 1, i));
    emit();
  },
  seen(): boolean {
    try {
      return localStorage.getItem(DONE_KEY) === '1';
    } catch {
      return true;
    }
  },
};
function useTourIndex() {
  return useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    () => tourIndex,
  );
}

interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
}

export function Tour() {
  const index = useTourIndex();
  const { go, screen, libraryTab } = useApp();
  const [box, setBox] = useState<Box | null>(null);
  const [ready, setReady] = useState(false);
  const nextRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const active = index !== null;
  const step = index === null ? null : STEPS[index];

  // Keep one focus session across all steps, even when a step changes screens.
  useLayoutEffect(() => {
    if (!active) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialogRef.current?.focus({ preventScroll: true });
    const containFocus = (e: FocusEvent) => {
      if (dialogRef.current && !dialogRef.current.contains(e.target as Node)) {
        (nextRef.current ?? dialogRef.current).focus({ preventScroll: true });
      }
    };
    document.addEventListener('focusin', containFocus);
    return () => {
      document.removeEventListener('focusin', containFocus);
      const target = previous?.isConnected && previous !== document.body ? previous : document.getElementById('main');
      target?.focus({ preventScroll: true });
    };
  }, [active]);

  // Move to the step's screen
  useEffect(() => {
    if (!step) return;
    setReady(false);
    setBox(null); // never show the previous step's highlight
    if (screen !== step.screen || (step.tab && libraryTab !== step.tab)) go(step.screen, step.tab ? { tab: step.tab } : undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index]);

  const measure = useCallback(() => {
    if (!step?.target) return setBox(null);
    const el = document.querySelector<HTMLElement>(`[data-tour="${step.target}"]`);
    if (!el) return setBox(null);
    const r = el.getBoundingClientRect();
    // Nothing to spotlight usefully if it's missing or taller than most of the window
    if (!r.width || !r.height || r.height > window.innerHeight * 0.7) return setBox(null);
    setBox({ top: r.top, left: r.left, width: r.width, height: r.height });
  }, [step]);

  // Wait for the target to render, scroll it into view, then spotlight it
  useLayoutEffect(() => {
    if (!step) return;
    let tries = 0;
    let timer = 0;
    let alive = true;
    const find = () => {
      const el = step.target ? document.querySelector<HTMLElement>(`[data-tour="${step.target}"]`) : null;
      if (el || !step.target || tries > 30) {
        if (el) {
          const reduce = document.documentElement.dataset.motion === 'reduce' || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
          el.scrollIntoView({ block: 'center', behavior: reduce ? 'auto' : 'smooth' });
        }
        setTimeout(() => {
          if (!alive) return; // the user already moved to another step
          measure();
          setReady(true);
          nextRef.current?.focus();
        }, el ? 260 : 0);
        return;
      }
      tries++;
      timer = window.setTimeout(find, 30);
    };
    timer = window.setTimeout(find, 30);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [step, screen, libraryTab, measure]);

  useEffect(() => {
    if (index === null) return;
    const on = () => measure();
    window.addEventListener('resize', on);
    window.addEventListener('scroll', on, true);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Tab' && dialogRef.current) {
        const controls = [...dialogRef.current.querySelectorAll<HTMLButtonElement>('button:not([disabled])')];
        const first = controls[0];
        const last = controls[controls.length - 1];
        if (!first || !last) {
          e.preventDefault();
          dialogRef.current.focus();
        } else if (e.shiftKey && (document.activeElement === first || !controls.includes(document.activeElement as HTMLButtonElement))) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && (document.activeElement === last || !controls.includes(document.activeElement as HTMLButtonElement))) {
          e.preventDefault();
          first.focus();
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        tour.stop();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        e.stopPropagation();
        if (index < STEPS.length - 1) tour.go(index + 1);
        else tour.stop();
      } else if (e.key === 'ArrowLeft' && index > 0) {
        e.preventDefault();
        e.stopPropagation();
        tour.go(index - 1);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('resize', on);
      window.removeEventListener('scroll', on, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [index, measure]);

  if (index === null || !step) return null;
  const last = index === STEPS.length - 1;
  const pad = 8;
  const hole = box ? { top: box.top - pad, left: box.left - pad, width: box.width + pad * 2, height: box.height + pad * 2 } : null;

  // Card placement: below the target, else above, else centred
  const cardW = Math.min(380, window.innerWidth - 32);
  let cardStyle: React.CSSProperties = { width: cardW };
  if (hole) {
    const below = hole.top + hole.height + 14;
    const spaceBelow = window.innerHeight - below;
    const left = Math.max(16, Math.min(window.innerWidth - cardW - 16, hole.left + hole.width / 2 - cardW / 2));
    if (spaceBelow > 220) cardStyle = { ...cardStyle, top: below, left };
    else if (hole.top > 240) cardStyle = { ...cardStyle, top: Math.max(16, hole.top - 14), left, transform: 'translateY(-100%)' };
    else cardStyle = { ...cardStyle, top: '50%', left: '50%', transform: 'translate(-50%, -50%)' };
  } else cardStyle = { ...cardStyle, top: '50%', left: '50%', transform: 'translate(-50%, -50%)' };

  return (
    <div className="tour" role="dialog" aria-modal="true" aria-labelledby="tour-title" aria-describedby="tour-body" ref={dialogRef} tabIndex={-1}>
      <div className="tour-shade" onMouseDown={(e) => e.preventDefault()} />
      {hole ? <div className="tour-hole" style={hole} aria-hidden /> : <div className="tour-dim" aria-hidden />}
      <div className={`tour-card glass-strong ${ready ? 'is-ready' : ''}`} style={cardStyle}>
        <span className="tour-count">
          {index + 1} of {STEPS.length}
        </span>
        <h2 id="tour-title">{step.title}</h2>
        <p id="tour-body">{step.body}</p>
        <div className="tour-dots" aria-hidden>
          {STEPS.map((_, i) => (
            <span key={i} className={i === index ? 'on' : i < index ? 'done' : ''} />
          ))}
        </div>
        <div className="tour-actions">
          <button type="button" className="link-btn" onClick={() => tour.stop()}>
            {last ? 'Close' : 'Skip tour'}
          </button>
          <span className="spacer" />
          {index > 0 && (
            <button type="button" className="btn" onClick={() => tour.go(index - 1)}>
              Back
            </button>
          )}
          <button type="button" ref={nextRef} className="btn btn-primary" onClick={() => (last ? tour.stop() : tour.go(index + 1))}>
            {last ? 'Finish' : index === 0 ? 'Start the tour' : 'Next'}
          </button>
        </div>
      </div>
    </div>
  );
}
