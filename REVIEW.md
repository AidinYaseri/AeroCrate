# Aero Crate: product review

Two passes over the Windows app after the bug-fix round: one as an investor deciding whether to
fund it, one as a touring headline DJ deciding whether to use it. **Status** says what happened to
each point: *Fixed* (done in this round), *Partly fixed* or *Not fixable in code* (with the reason).

## Bugs fixed before the review

| # | Bug | Fix |
|---|-----|-----|
| B1 | A crash in any screen blanked the whole window with no way out | Error boundary per screen: message, Reload, Go to Home, technical details |
| B2 | Audio import and preview detection lost progress when you changed screens and could be started twice (doubling Apple requests) | Jobs moved to a shared store; progress chip in the title bar; second start refused |
| B3 | Switching tracks while Last.fm was loading could apply the old track's listener data to the new one | Requests are numbered; stale answers are ignored |
| B4 | The R shortcut fired behind open dialogs | Ignored while a dialog is open |
| B5 | Discover's browse view rendered every track as a card (slow with thousands) | First 120, then "Show more" |
| B6 | Set Builder scored every track at every step (freezes on big libraries) | 150 best candidates per step; 3,000-track pool generates in seconds (tested) |
| B7 | The 120–130 BPM default discarded entire hip-hop / D&B crates, so "Generate" returned nothing | Range fits the pool automatically when most tracks fall outside it, plus a "Fit to tracks" button |
| B8 | Embedded cover art was stored inside every track record, bloating every library reload | Artwork table + `/api/artwork/:id`, cached; cleaned up on delete |
| B9 | Dialogs re-ran focus logic when the screen behind redrew (cursor jumped while typing); Escape closed two dialogs at once; Tab escaped dialogs | One-time focus, focus trap, Escape closes only the top dialog |
| B10 | Spotify playlists were re-downloaded every time Add music opened (burns the development-mode quota) | Cached for the session; Refresh reloads |
| B11 | CSV export revoked its download link immediately (can cancel the download in Electron) | Revoked after 10 s |
| B12 | Closing the window left the app running invisibly (shutdown waited on open connections) | Connections closed, 2 s cap, `app.exit` (fixed earlier this session) |

## As a world-class DJ

| Problem | Why it matters | Status |
|---|---|---|
| **You can’t hear anything.** No way to audition a recommendation, a library track or a set transition. | Nobody picks the next track from numbers alone. This is the biggest gap. | **Fixed:** play/pause on the Play Next deck and recommendation, in Library rows and in Discover comparisons, plus a now-listening control with stop in the title bar. Plays the track’s own file (audio files imported in the desktop app) or Apple’s 30-second preview. |
| Tempo detection can land on half/double/⅔ time for rap and trap (*Magnolia* read 108.6, usually ~163). | A wrong BPM poisons every recommendation for that track. | **Fixed:** ÷2 / ×2 and tap tempo (tap 4+ times) on the Play Next deck and in the track editor. Detection itself is still an estimate. |
| The library table can't be sorted. | DJs sort by BPM and key constantly. | **Fixed:** click a column header (Track, Genre, BPM, Key, Energy, Length) or use the Sort menu (also Artist and Date added). |
| No "show me what mixes with what's playing" in the library. | Fast manual digging during a set. | **Fixed:** "Mixes with now playing" (compatible key and within your tempo tolerance, including half/double time) and a BPM range filter. |
| Camelot only. | Many DJs read Open Key (Traktor) or musical keys (Serato shows both). | **Fixed:** Settings → Display (and Play Next preferences): Camelot, Open Key or Musical, applied everywhere including reasons. Scoring is unchanged. |
| No record of what you played tonight. | You need the tracklist for socials, 1001Tracklists and PRS/BMI reporting. | **Fixed:** "Tonight" panel on Play Next with times; Copy tracklist, CSV, M3U8; remove a mistaken entry; "New gig" clears it and the played flags. |
| Sets and history can't go into Rekordbox, Serato or Traktor. | The plan has to end up in the DJ software you perform with. | **Fixed:** M3U8 export for sets (Set Builder) and Tonight. File imports carry their real path; other tracks keep their info and link. |
| Spotify imports arrive without genre or vibe tags, so Discover has nothing to compare. | Discover was useless for the user's real library. | **Fixed:** Add music → "Genre and mood from Last.fm" fills empty genres and mood tags from crowd tags (checked live: Mo Bamba → Trap, Gët Busy → Hip-Hop). |
| Energy is a guess for imported tracks. | Energy drives Hold/Build/Cool Down. | **Fixed:** tap the energy bar on the deck to rate 1–10 while you play; estimates stay labelled *Estimated* until you do. |
| Recommendations can't see cue points, intros/outros or phrasing. | Real transitions depend on phrase alignment. | **Not fixable yet:** needs beat-grid/phrase analysis or Rekordbox cue import; listed as a next step. |
| Doesn't talk to decks/controllers; you type the playing track. | Mid-set typing is slow. | **Fixed:** Live link follows Serato DJ 4/5 (live, per deck) and rekordbox 6/7 (from its play history, a little after each track starts), read-only. It sets Now playing, logs Tonight and recommends automatically. Fader position isn't available from either app, so a track started in the headphones counts as on air in Serato. |

## As an investor

| Problem | Why it matters | Status |
|---|---|---|
| No audio playback means no "aha" moment in a demo. | First-time users judge in seconds. | **Fixed** (see above). |
| A screen crash took the whole app down. | Reviews and retention die on blank screens. | **Fixed** (B1, error boundary). |
| Slows to a crawl on real libraries (thousands of tracks). | Pro DJs have 10k–50k tracks. | **Fixed** for the known hot spots (B5, B6, B8). After a further fix the 3,000-track generation test runs in well under a second. Virtualised tables would be the next step past ~20k tracks. |
| No version, credits or data location shown in the app; third-party data used without an attribution page. | Required by Last.fm's terms and expected by users. | **Fixed:** About dialog (? in the title bar): version, data folder with Open data folder, keyboard shortcuts, credits for Last.fm, Spotify and Apple. |
| Installer is unsigned ("Windows protected your PC"). | Scares off users and stores won't list it. | **Not fixable in code:** needs a code-signing certificate (~US$200–400/yr) or Microsoft Store distribution. Build is ready for signing (`win.certificateFile`). |
| No auto-update. | Every fix needs a manual reinstall. | **Not fixable in code alone:** needs a release host (GitHub Releases / S3) plus `electron-updater`; plumbing is a small follow-up once a host exists. |
| Spotify development mode: Premium-owner requirement, 5 users, limited endpoints, quota. | Can't ship to the public on this tier. | **Not fixable in code:** requires Spotify's extended-quota approval, which needs a registered business. |
| Last.fm data is non-commercial only. | Blocks a paid product unless licensed. | **Not fixable in code:** needs a commercial agreement with Last.fm (or a different data source). |
| Apple 30 s previews are used for analysis. | Apple's terms aim previews at promotion; analysis is a grey area for a commercial product. | **Not fixable in code:** fine for personal use; a paid product should analyse users' own files (already supported) or license a data provider. |
| Windows only, no cloud sync, no mobile companion. | Limits the market. | **Not fixable this round:** Electron can build macOS from the same code (needs a Mac to sign/notarise). |
| No business model or analytics. | Can't measure retention or monetise. | **Not a code problem:** decide pricing (e.g. free core + paid crowd features) before adding analytics; any telemetry should be opt-in. |
| Brand mismatch: "Aero Crate" name with a gothic blackletter logo on a dark-aero theme. | Feels unfinished in a pitch. | **Kept by choice:** the owner prefers the blackletter logo, so it stays. |
