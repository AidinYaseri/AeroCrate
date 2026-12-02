# Aero Crate

A local, desktop-first DJ planning app with a "Dark Aero" look: glossy black glass, neon-green glow and ice-blue accents. It has three screens:

* **Discover** finds tracks that sound alike.
* **Play Next** picks what to mix in during a set.
* **Set Builder** plans the energy arc of a whole set.

There's also a **Library** screen for imports, editing and the wishlist.

It uses React and TypeScript (Vite), a small Express server, and SQLite through Node's built-in
`node:sqlite`, so nothing needs compiling on Windows. No accounts or API keys are needed.

## Install on Windows

Aero Crate is a Windows desktop app.

1. Run `release\Aero-Crate-Setup-1.0.0.exe`.
2. Windows may show "Windows protected your PC", because the installer isn't code-signed (signing
   needs a paid certificate). Click **More info → Run anyway**.
3. Choose where to install (or keep the default) and finish. Aero Crate starts, and you'll find it
   in the Start menu and on the desktop.

Your library lives in `%APPDATA%\Aero Crate\aero-crate.db`. Uninstalling the app keeps it, so a
reinstall or update picks up where you left off. Uninstall from Windows Settings → Apps.

There is no separate Windows title bar: the app's own bar is the title bar, with Windows' minimize,
maximize and close buttons on its right (snap layouts, double-click to maximize and dragging still
work). Drag the window by any empty part of the bar.

Inside the app: **F5** reloads, **F12** opens developer tools, **Ctrl + / Ctrl −** zoom.

The app runs a small private server on `127.0.0.1:4870` (only reachable from this PC). Spotify's
login comes back to that address. If something else is using port 4870, the app picks the next free
port and tells you; the Spotify Redirect URI shown in Add music then changes to match.

## Building it yourself

You need Node.js 22.13 or newer. In PowerShell:

```powershell
cd "$env:USERPROFILE\OneDrive\Desktop\DJ set"
npm install
npm run dist        # builds release\Aero-Crate-Setup-1.0.0.exe
```

Other commands:

```powershell
npm run app         # build and open the desktop app without installing
npm run dev         # browser version with hot reload on http://localhost:4870 (uses data\aero-crate.db)
npm test            # unit + persistence tests (Vitest)
npm run typecheck   # TypeScript check
```

To change the version shown in the installer, edit `"version"` in package.json.

## Guided tour

The first time Aero Crate opens, a short tour walks through every screen and highlights the real
controls (12 steps; Next / Back, arrow keys, Esc to skip). Replay it any time from **Take the tour**
on Home or **Take the tour again** in the **?** dialog.

The app starts with an empty library: no sample songs. Developers running from source can load the
fictional sample library for testing with `$env:AERO_DEMO=1; npm run dev` on a fresh database.

## Finding your way around

The title bar has five screens, in the order you'd use them. Press **1–5** to jump between them.

1. **Home**: what's ready, what to do next (add music, detect BPM and key, connect Last.fm), and
   a short description of each tool.
2. **Play Next**: during a set. Now playing on the left, the big **Recommend** button (or **R**)
   in the middle, the recommended track on the right.
3. **Set Builder**: before a set. Plan a running order and energy arc.
4. **Discover**: find tracks that sound alike, or describe a vibe.
5. **Library**: **Tracks**, **Add music**, **Delete & tidy up**, **Wishlist** and **Settings**.

When a track is playing, a "Now playing" button in the title bar takes you back to Play Next.

## Live link: Serato DJ and rekordbox

Run Aero Crate next to your DJ software and it follows what you play. Turn it on in
**Library → Settings → Live link** (or with the **Turn on Live link** button on Play Next).

* When a new track goes on air, Aero Crate sets **Now playing**, logs it in **Tonight**, marks it
  played and **recommends what to play next**, with no typing. The title bar shows
  **Live · Serato DJ** or **Live · rekordbox**.
* Play Next shows a **live set** card: what's on each deck (on air, cued, played), when the set
  started, how long you've played, the number of tracks and the BPM range, plus the set so far.
* Tracks you play that aren't in your library are added with the DJ software's own BPM and key
  (switch this off if you prefer, and add them one by one).
* **Follow**: Automatic (whichever app is in a session), Serato DJ, or rekordbox.

How it reads each app (both **read-only**; Aero Crate never writes to your DJ software's files):

* **Serato DJ 4/5** keeps its history in `%LOCALAPPDATA%SeratoLibrarymaster.sqlite`. Every
  track you load is written straight away with its deck, BPM and key, and is marked *played* once
  you start it, so Live link switches when you start the next track (usually within 2 seconds).
  Serato doesn't record fader positions, so a track you start in your headphones counts as on air.
  Older Serato versions (3.x session files) aren't supported.
* **rekordbox 6/7** keeps its library in `master.db`, encrypted with SQLCipher. Aero Crate
  decrypts a private copy in memory with the passphrase the community publishes in
  [pyrekordbox](https://github.com/dylanljones/pyrekordbox) (MIT) and deletes the copy straight
  after reading. rekordbox writes a track to its *History* a short while after you start it and
  has no deck information, so Live link follows that history. rekordbox 7 hides the titles of
  streaming tracks; Spotify tracks are still recognised by their Spotify id (from your library,
  or looked up on Spotify when you're connected). A future rekordbox update could change the
  encryption; the XML export keeps working if it does.
* **Import from rekordbox** (Library → Add music → Rekordbox) reads your whole collection
  directly, with BPM, key, genre, length and playlists as crates. No XML export needed.

Why not MCP? MCP servers connect AI assistants such as Claude to tools. The existing rekordbox MCP
servers let an assistant read your library, but they don't feed another app, so Live link reads the
DJ software's history directly instead.

## DJ tools at a glance

* **Listen** with the green play buttons (Play Next, Library, Discover). Tracks imported from audio
  files in the desktop app play from disk; anything else plays Apple's 30-second preview (needs
  Apple iTunes Search on). Stop from the title bar.
* **Fix a wrong BPM**: ÷2, ×2 or **Tap** (tap 4+ times on the beat) under the BPM on the Play Next
  deck or in the track editor.
* **Rate energy while playing**: tap the energy bar on the Play Next deck.
* **Tonight**: everything that was "now playing", with times. Copy the tracklist, export CSV or
  an **M3U8 playlist** (opens in Rekordbox, Serato, Traktor), or start a **New gig**.
* **Set Builder → Export M3U8** sends a planned set to your DJ software.
* **Library**: click column headers to sort; filter by BPM range or **Mixes with now playing**.
* **Keys** can be shown as Camelot, Open Key or musical (Library → Settings → Display).
* **Genre and mood from Last.fm** (Add music) fills empty genres and mood tags, e.g. for Spotify
  imports.
* **?** in the title bar: version, data folder, keyboard shortcuts and credits.

## Walkthrough (about 5 minutes)

1. **Home** shows three getting-ready steps. Follow **Add music** if your library is empty.
2. **Library → Add music → Audio files**: choose MP3, FLAC or WAV files (or a folder). Tags,
   cover art and length are read, then BPM, key and energy are detected. Files already in your
   library (e.g. from Spotify) just get their missing details filled in.
3. **Play Next**: search for the track that's playing, choose Hold, Build or Cool Down, and press
   **Recommend**. The best next track appears on the right, with BPM, pitch change, key match,
   energy change and a list of reasons. Below it are other good options.
   - **Play this next** loads it as the new playing track and recommends the one after.
   - 👍 / 👎 tell the app whether you liked that transition, and future rankings follow.
   - **Compare side by side** shows both tracks and the Camelot wheel.
4. **Library → Settings → Last.fm**: paste a free API key so recommendations also use what
   other listeners play after your track. Tracks they play that you don't own are listed with a
   **Save to wishlist** button.
5. **Set Builder**: keep *Build to Peak*, 60 min, then **Generate running order**. Drag clips (or
   focus one and use Space plus the arrow keys), lock the opener and closer, **Regenerate
   unlocked**, **Replace** a track, **Save set** and **Export CSV**.
6. **Library → Delete & tidy up**: delete everything from one source (e.g. a Spotify import), remove a crate label, or delete a crate's tracks. Tracks that are also in other crates
   are kept. To delete single tracks, tick them in **Tracks** and choose **Delete selected**.
   Every delete asks first.

## How the scoring works

All scoring is deterministic and lives in `shared/`.

* `camelot.ts` normalizes Camelot (`8A`), Open Key (`1m`) and musical keys (`Am`, `F#m`, `Db`).
  The imported text is kept alongside. It scores same key > adjacent (12↔1 wraps) > relative
  A/B > diagonal / +2 boost > clash. You can set strictness and allow energy-boost moves.
* `tempo.ts` computes pitch %, half/double time and tempo score.
* `transition.ts` is the **shared** transition score used by Play Next and Set Builder. It
  weights key 40%, tempo 35% and vibe 25%, and gives a reason string such as
  `8A → 9A, +1 BPM, similar percussion, energy 6 → 7`. It also flags large tempo changes, less
  compatible keys and missing data.
* `playnext.ts`: transition score (66%) plus fit to Hold / Build / Cool Down (34%). Tracks with
  missing data are still ranked, just slightly lower.
* `recommend.ts` (the Recommend button): 60% that mix score plus 40% other listeners' data from
  Last.fm (similar tracks, then similar artists), plus your own 👍/👎 on that exact transition.
  Without Last.fm it uses the mix score alone. Crowd popularity can't rescue a key clash with a
  big tempo jump.
* `discover.ts` has its own sound-similarity ranking: genre, subgenre, groove, bassline, vocals,
  percussion, mood, BPM proximity and energy. Free-text descriptions are parsed into the same tags.
* `setbuilder.ts` runs a beam search (48 partial orders kept) with look-ahead into locked slots.
  It balances curve fit, transitions and tempo range, tries N−1, N and N+1 tracks to hit the
  duration, and explains constraints it can't meet.

Value badges: **Imported**, **Edited** (you entered it), **Estimated** (energy derived from BPM,
genre and mood) and **Missing**.

## Importing

* **CSV**: header row with any of `artist, title, version, bpm, key, genre, subgenre, energy,
  duration, groove, vocals, percussion, bassline, mood, crates, artwork`. Separate tags with `;`.
  Common aliases also work (`Tempo`, `Tonality`, `Mix`, `Length`…).
* **Rekordbox**: **Import from rekordbox** reads the collection straight from rekordbox 6/7 (see
  Live link), or use *File → Export Collection in xml format*. The app reads `Name`, `Artist`, `Mix`,
  `AverageBpm`, `Tonality`, `Genre` and `TotalTime`, plus energy from comments like `Energy 7`.
* **Manual entry** in Library → Add track.
* **Spotify** (Library → Import): imports Liked Songs and playlists you own or collaborate on.
  Each playlist becomes a crate, and tracks already in your library just get the crate added.
  See "Connecting Spotify" below.

## Connecting Spotify

Spotify login uses Authorization Code with PKCE, so no client secret is stored. Tokens stay in
`dataaero-crate.db` on this computer and never reach the browser.

1. Go to https://developer.spotify.com/dashboard, create an app and tick **Web API**.
2. Add the Redirect URI `http://127.0.0.1:4870/api/spotify/callback` exactly. Spotify no longer
   accepts `localhost`. If you change `PORT`, use that port instead; the Import card shows the
   right value.
3. Copy the app's **Client ID** into Library → Import → Spotify library, then **Connect Spotify**.
4. Tick Liked Songs or playlists and **Import selected**.

Spotify's current rules for development-mode apps: the app owner needs **Spotify Premium**, at
most 5 users (add yourself under User Management if asked), and playlist contents are only
available for playlists you own or collaborate on. Followed playlists by other people are listed
but greyed out.

## Finding BPM, key and energy

Library → Import → **Find BPM, key and energy** listens to the audio and estimates them
(`shared/analysis.ts`, runs in a background Web Worker):

* **BPM:** spectral-flux onset envelope, autocorrelation for a first guess, then a beat-grid fit
  in 0.05 BPM steps; folded into 85–175 BPM. On real tracks it hit Around the World 121.3,
  Call on Me 126.3, Levels 126, Losing It 125 and Don't Know Why 88.
* **Key:** a 12-note chromagram correlated with the Krumhansl–Kessler major/minor key profiles,
  shown in Camelot. Close misses usually land on a neighbouring Camelot key, which still mixes.
* **Energy (1–10):** loudness steadiness, tempo, high-frequency share, loudness and onset density.
  Tuned on a dozen reference tracks; average error about 1.3 points against my own ratings. Treat
  it as a starting point.

Two sources:

1. **Your audio files** (most accurate): MP3, WAV, AIFF, FLAC or M4A, or a whole folder. Files
   are matched by their ID3 tags or names like `Artist - Title (Extended Mix).mp3`. Audio never
   leaves the browser.
2. **Apple 30-second previews** for tracks you only have from Spotify. Needs Apple iTunes Search
   turned on in Library → Settings. It runs at about 17 tracks a minute (Apple's limit), so roughly
   an hour for 1,000 tracks, with the tab open. Previews are short and sometimes a different
   version, so check results by ear.

Results are labelled **Estimated**. Values you imported or typed are never replaced unless you tick
**Overwrite**. A later Rekordbox or CSV import fills in anything still missing.

## Recommendations from other listeners (Last.fm)

Play Next can include what other people play together. It uses Last.fm's `track.getSimilar` and
`artist.getSimilar`, which are built from listening data and need only a free API key (no login).

1. Create an API account at https://www.last.fm/api/account/create (any name).
2. Copy the **API key** (not the shared secret) into Library → Settings → Last.fm.

Only the playing track's artist and title are sent. Results are cached for 7 days, as Last.fm's
terms ask, and Play Next credits and links to Last.fm. Last.fm's terms allow non-commercial use.

## Features that depend on an external provider

Everything above works offline without keys, including importing and analysing your own audio files. Four optional features use the internet:

* **Discover → Apple catalog** (external discovery and the source/track link on results) uses the
  **Apple iTunes Search API** (`itunes.apple.com/search`, no key, about 20 searches a minute,
  checked against Apple's current Search API page). It's **off** by default. Turn it on in
  **Library → Settings**. Only your search words are sent. Apple supplies artist, title, album,
  genre, length, artwork and a store link, but **no BPM, key or energy**. External results are
  therefore shown in Apple's order with only that metadata, and you save them to the
  **Wishlist**, which is kept apart from your owned tracks.
* Artwork for wishlist items comes from Apple's image servers. Your own tracks use the artwork
  URL you enter, or a generated bubble placeholder.
* **Spotify import** needs your own Spotify developer app (Client ID) and a Spotify login. Spotify
  supplies artist, title, version, length, artwork and a track link. Development-mode apps no
  longer receive artist genres either, so genre stays empty.
  It does **not** supply BPM, key or energy to new apps, so those arrive marked *Missing*. Fill
  them in by hand, or import a Rekordbox XML of the same tracks (duplicates are matched by artist,
  title and version).
* **BPM/key/energy from previews** downloads Apple's 30-second previews through the local server
  (only for tracks you choose to analyse). Analysing your own files needs no internet.
* **Live link** needs no internet. It only looks up a rekordbox streaming track on Spotify when
  the title is hidden and you're connected to Spotify.
* **Other listeners' picks in Play Next** need a free Last.fm API key. Without one, Recommend uses key,
  BPM, energy, vibe and your own 👍/👎 only.

## Product review

[REVIEW.md](REVIEW.md) lists every problem found reviewing the app as an investor and as a touring
DJ, what was fixed, and what can't be fixed in code (code signing, auto-update hosting, Spotify's
development-mode limits, Last.fm's non-commercial licence, Apple preview terms).
