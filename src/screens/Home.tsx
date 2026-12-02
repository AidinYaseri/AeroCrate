import { useEffect, useState } from 'react';
import { api } from '../api';
import { tour } from '../components/Tour';
import { Art } from '../components/ui';
import { useApp, type Screen } from '../state';

const TOOLS: Array<{ id: Screen; key: string; title: string; does: string; action: string }> = [
  { id: 'next', key: '2', title: 'Play Next', does: 'During a set: pick what’s playing, press Recommend, get the best track to mix in.', action: 'Recommend a track' },
  { id: 'set', key: '3', title: 'Set Builder', does: 'Before a set: plan the running order and energy arc for a gig.', action: 'Plan a set' },
  { id: 'discover', key: '4', title: 'Discover', does: 'Anytime: find tracks that sound like one you love, or describe a vibe.', action: 'Find similar tracks' },
  { id: 'library', key: '5', title: 'Library', does: 'Add, fix and delete tracks; connect Spotify and Last.fm.', action: 'Open library' },
];

/** Start screen: what's ready, what to do next, and where each tool is. */
export function Home() {
  const { tracks, go, nowPlayingId, byId } = useApp();
  const [lastfm, setLastfm] = useState<boolean | null>(null);
  useEffect(() => {
    api.crowdStatus().then((s) => setLastfm(s.configured)).catch(() => setLastfm(false));
  }, []);
  const missing = tracks.filter((t) => t.bpm === null || t.camelot === null).length;
  const nowPlaying = nowPlayingId ? byId.get(nowPlayingId) : undefined;
  const real = tracks.filter((t) => t.source !== 'demo').length;

  const steps = [
    {
      done: real > 0,
      title: real ? `${real} of your tracks are in` : 'Add your music',
      text: real ? 'Add more any time: audio files, Spotify, Rekordbox or CSV.' : 'Import MP3, FLAC or WAV files, your Spotify playlists, a Rekordbox XML or a CSV.',
      action: real ? 'Add more' : 'Add music',
      go: () => go('library', { tab: 'add' }),
    },
    {
      done: tracks.length > 0 && missing === 0,
      title: !tracks.length ? 'Detect BPM and key' : missing ? `${missing} track${missing === 1 ? ' needs' : 's need'} BPM or key` : 'Every track has BPM and key',
      text: !tracks.length ? 'After adding music, Aero Crate works out BPM and key from your audio files or Apple previews.' : missing ? 'Recommendations work best when tracks have BPM and key. Detect them from your audio files or Apple previews.' : 'Recommendations can use key and tempo for every track.',
      action: missing || !tracks.length ? 'Detect BPM & key' : 'Review tracks',
      go: () => go('library', { tab: missing || !tracks.length ? 'add' : 'tracks' }),
    },
    {
      done: !!lastfm,
      title: lastfm ? 'Other listeners’ picks are on' : 'Add other listeners’ picks (optional)',
      text: lastfm ? 'Play Next blends in what Last.fm listeners play after your track.' : 'Connect a free Last.fm key so recommendations include what other people play together.',
      action: lastfm ? 'Manage' : 'Connect Last.fm',
      go: () => go('library', { tab: 'settings' }),
    },
  ];

  return (
    <div className="home">
      <section className="home-hero glass">
        <div>
          <h2>{nowPlaying ? 'Back in the mix' : tracks.length ? 'What are we doing tonight?' : 'Let’s set up your crate'}</h2>
          <p>{tracks.length ? `${tracks.length} tracks in your library.` : 'Three quick steps and you’re ready to mix.'}</p>
          <button type="button" className="link-btn tour-link" onClick={() => tour.start()}>
            Take the tour
          </button>
        </div>
        {nowPlaying ? (
          <button type="button" className="home-now" onClick={() => go('next')}>
            <Art track={nowPlaying} size={56} />
            <span>
              <small>Now playing</small>
              <strong>{nowPlaying.title}</strong>
              <span>{nowPlaying.artist}</span>
            </span>
            <span className="btn btn-primary" aria-hidden>
              Recommend next
            </span>
          </button>
        ) : (
          tracks.length > 0 && (
            <button type="button" className="btn btn-primary btn-big" onClick={() => go('next')}>
              Start a mix: recommend a track
            </button>
          )
        )}
      </section>

      <section aria-labelledby="steps-title">
        <h3 className="section-title" id="steps-title">
          Getting ready
        </h3>
        <ol className="steps" data-tour="home-steps">
          {steps.map((s, i) => (
            <li key={s.title} className={`step glass ${s.done ? 'is-done' : ''}`}>
              <span className="step-mark" aria-hidden>
                {s.done ? '✓' : i + 1}
              </span>
              <div className="step-body">
                <strong>{s.title}</strong>
                <span>{s.text}</span>
              </div>
              <button type="button" className={`btn ${s.done ? 'btn-ghost' : 'btn-primary'}`} onClick={s.go}>
                {s.action}
              </button>
              <span className="sr-only">{s.done ? '(done)' : '(to do)'}</span>
            </li>
          ))}
        </ol>
      </section>

      <section aria-labelledby="tools-title">
        <h3 className="section-title" id="tools-title">
          Tools
        </h3>
        <div className="tools">
          {TOOLS.map((t) => (
            <button key={t.id} type="button" className="tool glass" onClick={() => go(t.id)}>
              <span className="tool-title">
                {t.title} <kbd>{t.key}</kbd>
              </span>
              <span className="tool-does">{t.does}</span>
              <span className="tool-go">{t.action}</span>
            </button>
          ))}
        </div>
        <p className="hint">Tip: press 1–5 to jump between screens, and R on Play Next to recommend.</p>
      </section>
    </div>
  );
}
