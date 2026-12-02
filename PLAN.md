# Aero Crate — implementation plan

A local, desktop-first DJ planning app. React + TypeScript (Vite) in the browser, a small
Node/Express server, and SQLite through Node's built-in `node:sqlite` (no native build step on
Windows). Everything runs offline; the one external provider is optional.

## Architecture

| Layer | Folder | Notes |
| --- | --- | --- |
| Scoring engine (pure TS, shared) | `shared/` | Camelot parsing, tempo maths, transition scoring, Discover similarity, Play Next ranking, Set Builder search, CSV / Rekordbox XML parsing, demo library. Used by both the UI and the tests. |
| API + storage | `server/` | Express on `http://localhost:4870`. SQLite file in `data/aero-crate.db`. Tables: `tracks`, `wishlist`, `sets`, `settings`. In dev mode Vite runs as middleware so one command serves everything. |
| UI | `src/` | Three main screens (Discover, Play Next, Set Builder) plus a Library utility screen for import / editing / wishlist. |
| Tests | `tests/` | Vitest: Camelot wraparound, tempo adjustment, missing metadata, locked set positions, energy-direction ranking, set generation, CSV / key normalization, SQLite persistence across a restart. |

## Scoring (deterministic, explainable)

* **Shared transition score** (`shared/transition.ts`) — key relation (same / adjacent incl. 12↔1 /
  relative A↔B / diagonal / +2 energy boost / clash / unknown), tempo difference as pitch %, vibe-tag
  continuity, energy delta. Used by Play Next *and* Set Builder.
* **Play Next** = transition score + fit to the chosen energy direction (Hold / Build / Cool Down),
  with adjustable key strictness and tempo tolerance.
* **Discover** has its own sound-similarity score: genre, subgenre, groove / vocals / percussion /
  bassline / mood tags, BPM proximity and energy proximity. Free-text descriptions are parsed into
  the same tag vocabulary.
* **Set Builder** uses a beam search (width 48) over the running order, scoring every step on energy
  curve fit, transition quality and tempo range. Because the beam keeps many partial orders alive,
  it looks several transitions ahead and steers into locked positions (opener, peak, closer).

## Providers

Spotify (optional): PKCE login and import of Liked Songs / owned playlists as crates; see README.


iTunes Search API (verified against Apple's current Search API page: `https://itunes.apple.com/search`,
no key, ~20 calls/min). It supplies artist, title, album, genre, duration, artwork and a store link —
**no BPM, key or energy**, so the UI only shows what it actually returns. Off by default; turn it
on in Library → Settings.

## Design plan — "Dark Aero"

The app started with Frutiger Aero light and night themes, then a black-and-silver chrome theme.
It now has one theme, Dark Aero (`src/theme-dark-aero.css`), based on reference images of glossy
black glass with neon-green light.

* **Color:** black obsidian panels with a reflection on the top half and chrome rims; neon green
  `#39F56D` / `#5CFF8F` for glow, active controls and minor (A) keys; ice blue `#8FD0FF` for
  major (B) keys and secondary accents; a faint blue horizon line across the background.
* **Brand mark:** "Aero Crate" in UnifrakturMaguntia blackletter with a silver-to-green fill, next to the green orb icon.
* **Type:** Mukta (humanist sans in the Frutiger tradition) for UI text; Saira (variable width) for
  the numeric readouts — BPM, key, energy, times — so the deck reads like hardware at a glance.
* **Signature element:** obsidian capsules with chrome rims for BPM / key / energy, and the energy curve drawn as a
  glowing green ribbon with a specular highlight. Everything around them stays quiet.
* **Layouts:** Discover = collection browser (filter rail + jewel-case grid + comparison drawer).
  Play Next = deck console (huge readouts left, compact ranked queue right). Set Builder =
  arrangement view (energy ribbon over a horizontal clip timeline, running order beneath).
* **Compatibility** always pairs color with an icon and a word (✓ Same key, ↔ Adjacent, ⇅ Relative,
  ⚠ Clash), so nothing depends on color alone.
* **Motion:** short press / hover / drag feedback, slow drifting green glass orbs; all disabled under
  `prefers-reduced-motion` or the in-app "Reduce motion" switch.
