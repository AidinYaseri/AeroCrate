import { useEffect, useState } from 'react';
import { desktop } from '../desktop';
import { tour } from './Tour';
import { Modal } from './ui';

const SHORTCUTS: Array<[string, string]> = [
  ['1 – 5', 'Home, Play Next, Set Builder, Discover, Library'],
  ['R', 'Recommend (on Play Next)'],
  ['Space, then arrow keys', 'Move a focused clip in the Set Builder timeline'],
  ['Esc', 'Close a dialog'],
  ['F5', 'Reload the window (desktop app)'],
  ['Ctrl + / Ctrl −', 'Zoom in and out (desktop app)'],
];

/** Version, where data lives, shortcuts and third-party credits (required by Last.fm's terms). */
export function About({ onClose }: { onClose: () => void }) {
  const [info, setInfo] = useState<{ version: string; dataFolder: string } | null>(null);
  useEffect(() => {
    desktop?.info().then(setInfo).catch(() => undefined);
  }, []);
  return (
    <Modal title="About Aero Crate" onClose={onClose}>
      <div className="about">
        <p>
          <strong>Aero Crate</strong> {info ? `version ${info.version}` : '(web version)'}. A DJ planning app: recommendations for what to play next, set
          planning and sound-alike discovery.
        </p>
        <button
          type="button"
          className="btn btn-small"
          onClick={() => {
            onClose();
            setTimeout(() => tour.start(), 50);
          }}
        >
          Take the tour again
        </button>
        <h3>Your data</h3>
        <p>{info ? info.dataFolder : 'data\\aero-crate.db in the app folder'}. Audio files are read on this PC and never uploaded.</p>
        {desktop && (
          <button type="button" className="btn btn-small" onClick={() => void desktop!.openDataFolder()}>
            Open data folder
          </button>
        )}
        <h3>Keyboard shortcuts</h3>
        <dl className="shortcuts">
          {SHORTCUTS.map(([k, d]) => (
            <div key={k}>
              <dt>
                <kbd>{k}</kbd>
              </dt>
              <dd>{d}</dd>
            </div>
          ))}
        </dl>
        <h3>Credits</h3>
        <ul className="credits">
          <li>
            Listener data (similar tracks, similar artists, tags){' '}
            <a href="https://www.last.fm" target="_blank" rel="noreferrer noopener">
              powered by Last.fm<span className="sr-only"> (opens in a new tab)</span>
            </a>
            . Used for non-commercial purposes under Last.fm’s API terms.
          </li>
          <li>Your playlists and saved tracks come from your Spotify account via the Spotify Web API. Spotify is a trademark of Spotify AB.</li>
          <li>Catalogue search and 30-second previews from the Apple iTunes Search API.</li>
          <li>Fonts: Mukta, Saira and UnifrakturMaguntia (SIL Open Font License).</li>
        </ul>
      </div>
    </Modal>
  );
}
