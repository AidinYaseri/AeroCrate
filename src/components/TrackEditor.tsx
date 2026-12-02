import { useEffect, useMemo, useState } from 'react';
import { musicalName, normalizeKey } from '../../shared/camelot';
import { detectRemix } from '../../shared/normalize';
import { formatTime, parseDuration } from '../../shared/tempo';
import { TAG_CATEGORIES, type TagCategory, type Track, type VibeTags } from '../../shared/types';
import { CATEGORY_LABEL, VOCABULARY, normTag } from '../../shared/vibe';
import { api } from '../api';
import { useApp } from '../state';
import { BpmTools } from './BpmTools';
import { Art, Modal, ProvBadge } from './ui';

interface Form {
  artist: string;
  title: string;
  version: string;
  isRemix: boolean;
  bpm: string;
  keyRaw: string;
  genre: string;
  subgenre: string;
  energy: number | null;
  duration: string;
  artworkUrl: string;
  crates: string;
  tags: VibeTags;
}

const fromTrack = (t: Track): Form => ({
  artist: t.artist,
  title: t.title,
  version: t.version,
  isRemix: t.isRemix,
  bpm: t.bpm?.toString() ?? '',
  keyRaw: t.keyRaw || t.camelot || '',
  genre: t.genre,
  subgenre: t.subgenre,
  energy: t.energy,
  duration: t.durationSec ? formatTime(t.durationSec) : '',
  artworkUrl: t.artworkUrl,
  crates: t.crates.join(', '),
  tags: t.tags,
});

const blank: Form = { artist: '', title: '', version: '', isRemix: false, bpm: '', keyRaw: '', genre: '', subgenre: '', energy: null, duration: '', artworkUrl: '', crates: '', tags: { groove: [], vocals: [], percussion: [], bassline: [], mood: [] } };

/** Recognize unchanged embedded art without relaxing validation for newly entered URLs. */
export function isStoredArtworkPath(value: string, existing: string | undefined, origin: string): boolean {
  if (value !== existing || !value.startsWith('/api/artwork/')) return false;
  try {
    const url = new URL(value, origin);
    return url.origin === origin && /^\/api\/artwork\/[^/]+$/.test(url.pathname);
  } catch {
    return false;
  }
}

/** Edit an existing track (id) or add a new one (id = 'new'). */
export function TrackEditor({ id, onClose }: { id: string; onClose: () => void }) {
  const { byId, tracks, updateTrack, reload, toast, askConfirm } = useApp();
  const track = id === 'new' ? null : byId.get(id) ?? null;
  const [f, setF] = useState<Form>(track ? fromTrack(track) : blank);
  const [remixTouched, setRemixTouched] = useState(false);
  useEffect(() => {
    setF(track ? fromTrack(track) : blank);
    setRemixTouched(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  const genres = useMemo(() => Array.from(new Set(tracks.map((t) => t.genre).filter(Boolean))).sort(), [tracks]);
  const camelot = normalizeKey(f.keyRaw);
  // Embedded artwork is stored as a local API path, not an absolute URL.
  // Keep URL validation for any newly entered value.
  const storedArtwork = isStoredArtworkPath(f.artworkUrl, track?.artworkUrl, window.location.origin);
  const set = (p: Partial<Form>) => setF((cur) => ({ ...cur, ...p }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const bpm = f.bpm ? Number(f.bpm) : null;
    const durationSec = parseDuration(f.duration);
    const crates = f.crates.split(',').map((c) => c.trim()).filter(Boolean);
    const isRemix = f.isRemix;
    if (track) {
      const patch: Partial<Track> = {};
      if (f.artist !== track.artist) patch.artist = f.artist;
      if (f.title !== track.title) patch.title = f.title;
      if (f.version !== track.version) patch.version = f.version;
      if (f.version !== track.version || isRemix !== track.isRemix) patch.isRemix = isRemix;
      if (bpm !== track.bpm) patch.bpm = bpm;
      if (f.keyRaw !== (track.keyRaw || track.camelot || '')) patch.keyRaw = f.keyRaw;
      if (f.genre !== track.genre) patch.genre = f.genre;
      if (f.subgenre !== track.subgenre) patch.subgenre = f.subgenre;
      if (f.energy !== track.energy) patch.energy = f.energy;
      if (durationSec !== track.durationSec) patch.durationSec = durationSec;
      if (f.artworkUrl !== track.artworkUrl) patch.artworkUrl = f.artworkUrl;
      if (crates.join('|') !== track.crates.join('|')) patch.crates = crates;
      if (JSON.stringify(f.tags) !== JSON.stringify(track.tags)) patch.tags = f.tags;
      if (!Object.keys(patch).length) return onClose();
      const ok = await updateTrack(track.id, patch);
      if (ok) {
        toast(`Saved changes to “${ok.title}”`);
        onClose();
      }
    } else {
      try {
        const t = await api.addTrack({ artist: f.artist, title: f.title, version: f.version, isRemix, bpm, key: f.keyRaw, genre: f.genre, subgenre: f.subgenre, energy: f.energy, duration: durationSec, artworkUrl: f.artworkUrl, crates, tags: f.tags });
        await reload();
        toast(tracks.some((existing) => existing.id === t.id) ? `Updated “${t.title}” in your library` : `Added “${t.title}” to your library`);
        onClose();
      } catch (err) {
        toast((err as Error).message, 'error');
      }
    }
  };

  return (
    <Modal title={track ? 'Edit track' : 'Add a track'} onClose={onClose} wide>
      <form className="editor" onSubmit={submit}>
        <div className="editor-head">
          <Art track={{ artist: f.artist, title: f.title, genre: f.genre, artworkUrl: f.artworkUrl }} size={88} />
          <div className="editor-grid">
            <Field label="Artist" prov={track?.prov.artist}>
              <input value={f.artist} onChange={(e) => set({ artist: e.target.value })} required={!f.title} />
            </Field>
            <Field label="Title" prov={track?.prov.title}>
              <input value={f.title} onChange={(e) => set({ title: e.target.value })} required={!f.artist} />
            </Field>
            <Field label="Version" prov={track?.prov.version}>
              <input value={f.version} placeholder="Original Mix, Extended Mix, Someone Remix…" onChange={(e) => set({ version: e.target.value, isRemix: remixTouched ? f.isRemix : detectRemix(e.target.value) })} />
            </Field>
            <label className="check editor-remix">
              <input type="checkbox" checked={f.isRemix} onChange={(e) => { setRemixTouched(true); set({ isRemix: e.target.checked }); }} />
              <span>This is a remix or edit</span>
            </label>
          </div>
        </div>

        <div className="editor-grid editor-grid-4">
          <Field label="BPM" prov={track?.prov.bpm}>
            <input type="number" step="0.01" min={40} max={250} inputMode="decimal" value={f.bpm} onChange={(e) => set({ bpm: e.target.value })} />
            <BpmTools bpm={f.bpm ? Number(f.bpm) : null} onChange={(b) => set({ bpm: String(b) })} />
          </Field>
          <Field label="Key" prov={track?.prov.key} hint={f.keyRaw ? (camelot ? `${camelot}, ${musicalName(camelot)}` : 'Not recognised. Try 8A, Am or 1m') : 'Camelot, Open Key or musical'}>
            <input value={f.keyRaw} placeholder="8A or Am…" onChange={(e) => set({ keyRaw: e.target.value })} aria-invalid={!!f.keyRaw && !camelot} />
          </Field>
          <Field label="Length" prov={track?.prov.duration} hint="m:ss">
            <input value={f.duration} placeholder="6:30" onChange={(e) => set({ duration: e.target.value })} />
          </Field>
          <Field label="Genre" prov={track?.prov.genre}>
            <input list="genre-list" value={f.genre} onChange={(e) => set({ genre: e.target.value })} />
            <datalist id="genre-list">
              {genres.map((g) => (
                <option key={g} value={g} />
              ))}
            </datalist>
          </Field>
          <Field label="Subgenre">
            <input value={f.subgenre} placeholder="Groovy, Disco, Island…" onChange={(e) => set({ subgenre: e.target.value })} />
          </Field>
          <Field label="Crates" hint="comma separated">
            <input value={f.crates} placeholder="Friday Late, Warm-Up…" onChange={(e) => set({ crates: e.target.value })} />
          </Field>
          <Field label="Artwork URL">
            <input type={storedArtwork ? 'text' : 'url'} inputMode="url" value={f.artworkUrl} placeholder="https://…" onChange={(e) => set({ artworkUrl: e.target.value })} />
          </Field>
        </div>

        <fieldset className="energy-pick">
          <legend>
            Energy, your DJ rating <ProvBadge p={track?.prov.energy} />
          </legend>
          <div className="energy-buttons" role="radiogroup" aria-label="Energy 1 to 10">
            {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
              <button key={n} type="button" role="radio" aria-checked={f.energy === n} className={`eb ${f.energy !== null && n <= f.energy ? 'eb-on' : ''} ${f.energy === n ? 'eb-sel' : ''}`} style={{ ['--i' as string]: n - 1 }} onClick={() => set({ energy: n })}>
                {n}
              </button>
            ))}
            <button type="button" className="link-btn" onClick={() => set({ energy: null })}>
              Clear
            </button>
          </div>
        </fieldset>

        <fieldset className="tags-edit">
          <legend>
            Vibe tags <ProvBadge p={track?.prov.tags} />
          </legend>
          {TAG_CATEGORIES.map((c) => (
            <TagInput key={c} cat={c} values={f.tags[c]} onChange={(v) => set({ tags: { ...f.tags, [c]: v } })} />
          ))}
        </fieldset>

        <footer className="modal-foot">
          {track && (
            <button
              type="button"
              className="btn btn-danger"
              onClick={async () => {
                if (!(await askConfirm({ title: `Delete “${track.title}”?`, body: <p>It’s removed from your library and crates. This can’t be undone.</p>, confirmLabel: 'Delete track', danger: true }))) return;
                await api.deleteTrack(track.id);
                await reload();
                toast(`Removed “${track.title}”`);
                onClose();
              }}
            >
              Delete track
            </button>
          )}
          <span className="spacer" />
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary">
            {track ? 'Save changes' : 'Add track'}
          </button>
        </footer>
      </form>
    </Modal>
  );
}

function Field({ label, prov, hint, children }: { label: string; prov?: Track['prov'][keyof Track['prov']]; hint?: string; children: React.ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">
        {label} {prov && <ProvBadge p={prov} />}
      </span>
      {children}
      {hint && <small className="hint">{hint}</small>}
    </label>
  );
}

function TagInput({ cat, values, onChange }: { cat: TagCategory; values: string[]; onChange: (v: string[]) => void }) {
  const [draft, setDraft] = useState('');
  const add = (v: string) => {
    const t = normTag(v);
    if (t && !values.includes(t)) onChange([...values, t]);
    setDraft('');
  };
  const suggestions = VOCABULARY[cat].filter((v) => !values.includes(v));
  return (
    <div className="tag-input">
      <span className="tag-cat">{CATEGORY_LABEL[cat]}</span>
      <div className="tag-box">
        {values.map((v) => (
          <span key={v} className="chip chip-on">
            {v}
            <button type="button" aria-label={`Remove ${v}`} onClick={() => onChange(values.filter((x) => x !== v))}>
              ✕
            </button>
          </span>
        ))}
        <input
          value={draft}
          aria-label={`Add ${CATEGORY_LABEL[cat].toLowerCase()} tag`}
          placeholder="Add…"
          list={`sug-${cat}`}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ',') {
              e.preventDefault();
              add(draft);
            } else if (e.key === 'Backspace' && !draft && values.length) onChange(values.slice(0, -1));
          }}
          onBlur={() => draft && add(draft)}
        />
        <datalist id={`sug-${cat}`}>
          {suggestions.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
      </div>
      <div className="tag-sugs">
        {suggestions.slice(0, 6).map((s) => (
          <button key={s} type="button" className="chip chip-btn chip-sug" onClick={() => add(s)}>
            + {s}
          </button>
        ))}
      </div>
    </div>
  );
}
