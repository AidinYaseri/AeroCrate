import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { musicalName, type KeyMatch } from '../../shared/camelot';
import type { Flag } from '../../shared/transition';
import type { Provenance, Track } from '../../shared/types';
import { useApp } from '../state';

/* ---------- Album art with a generated "bubble" placeholder ---------- */

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Dark-aero gem colours per genre family: emerald, lime, teal, ice blue. */
const GENRE_HUES: Array<[RegExp, [number, number]]> = [
  [/tropical|island|beach/i, [172, 190]],
  [/funky|disco|nu disco|filter/i, [96, 120]],
  [/tech|minimal|techno/i, [140, 155]],
];

export function Art({ track, size = 56, className = '' }: { track: Pick<Track, 'artist' | 'title' | 'genre' | 'artworkUrl'>; size?: number; className?: string }) {
  const [broken, setBroken] = useState(false);
  const h = hash(`${track.artist}|${track.title}`);
  const [h1, h2] = GENRE_HUES.find(([re]) => re.test(track.genre))?.[1] ?? [205, 220];
  const hueA = h1 + (h % 24) - 12;
  const hueB = h2 + ((h >> 5) % 30) - 15;
  const initials = (track.artist || track.title || '?')
    .split(/\s+/)
    .filter((w) => /[A-Za-z0-9]/.test(w[0] ?? ''))
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('');
  const bubbles = useMemo(
    () =>
      Array.from({ length: 4 }, (_, i) => {
        const v = hash(`${h}-${i}`);
        return { cx: 10 + (v % 80), cy: 15 + ((v >>> 7) % 75), r: 5 + ((v >>> 13) % 16) };
      }),
    [h],
  );
  if (track.artworkUrl && !broken) {
    return (
      <span className={`art ${className}`} style={{ width: size, height: size }}>
        <img src={track.artworkUrl} alt="" width={size} height={size} loading="lazy" onError={() => setBroken(true)} />
        <span className="art-gloss" aria-hidden />
      </span>
    );
  }
  const gid = `g${h}`;
  return (
    <span className={`art ${className}`} style={{ width: size, height: size }} aria-hidden>
      <svg viewBox="0 0 100 100" width={size} height={size}>
        <defs>
          <linearGradient id={gid} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor={`hsl(${hueA} 90% 48%)`} />
            <stop offset="1" stopColor={`hsl(${hueB} 85% 7%)`} />
          </linearGradient>
          <radialGradient id={`${gid}b`} cx="35%" cy="30%" r="70%">
            <stop offset="0" stopColor="#fff" stopOpacity=".75" />
            <stop offset=".5" stopColor="#fff" stopOpacity=".12" />
            <stop offset="1" stopColor="#fff" stopOpacity=".02" />
          </radialGradient>
        </defs>
        <rect width="100" height="100" fill={`url(#${gid})`} />
        {bubbles.map((b, i) => (
          <circle key={i} cx={b.cx} cy={b.cy} r={b.r} fill={`url(#${gid}b)`} stroke="#fff" strokeOpacity=".35" strokeWidth=".8" />
        ))}
        {size >= 44 && (
          <text x="50" y="62" textAnchor="middle" fontFamily="Saira Variable, sans-serif" fontWeight="700" fontSize="30" fill="#fff" fillOpacity=".92">
            {initials}
          </text>
        )}
      </svg>
      <span className="art-gloss" />
    </span>
  );
}

/* ---------- Readouts ---------- */

export function BpmPill({ bpm, big = false, label = 'BPM' }: { bpm: number | null; big?: boolean; label?: string }) {
  return (
    <span className={`gel gel-bpm ${big ? 'gel-big' : ''} ${bpm === null ? 'gel-missing' : ''}`} title={bpm === null ? 'BPM missing' : `${bpm} BPM`}>
      <span className="gel-value">{bpm === null ? '—' : Number.isInteger(bpm) ? bpm : bpm.toFixed(1)}</span>
      <span className="gel-unit">{label}</span>
    </span>
  );
}

export function KeyPill({ camelot, keyRaw, big = false, showMusical = false }: { camelot: string | null; keyRaw?: string; big?: boolean; showMusical?: boolean }) {
  const { fmtKey, keyNotation } = useApp();
  const letter = camelot?.slice(-1);
  return (
    <span
      className={`gel gel-key ${letter === 'A' ? 'key-minor' : letter === 'B' ? 'key-major' : 'gel-missing'} ${big ? 'gel-big' : ''}`}
      title={camelot ? `${camelot} (${musicalName(camelot)})${keyRaw && keyRaw !== camelot ? `, imported as “${keyRaw}”` : ''}` : keyRaw ? `Couldn’t read key “${keyRaw}”` : 'Key missing'}
    >
      <span className="gel-value">{camelot ? fmtKey(camelot) : '—'}</span>
      <span className="gel-unit">{showMusical && camelot && keyNotation !== 'musical' ? musicalName(camelot) : 'Key'}</span>
    </span>
  );
}

export function EnergyMeter({ energy, size = 'sm', estimated = false, label = true }: { energy: number | null; size?: 'sm' | 'lg'; estimated?: boolean; label?: boolean }) {
  return (
    <span className={`energy energy-${size} ${energy === null ? 'gel-missing' : ''}`} title={energy === null ? 'Energy missing' : `Energy ${energy} of 10${estimated ? ' (estimated)' : ''}`}>
      <span className="energy-bars" aria-hidden>
        {Array.from({ length: 10 }, (_, i) => (
          <span key={i} className={`energy-bar ${energy !== null && i < energy ? 'on' : ''}`} style={{ ['--i' as string]: i }} />
        ))}
      </span>
      {label && (
        <span className="energy-num">
          {energy ?? '—'}
          {estimated && energy !== null ? <abbr title="Estimated">~</abbr> : null}
        </span>
      )}
    </span>
  );
}

const PROV_LABEL: Record<Provenance, string> = { imported: 'Imported', user: 'Edited', estimated: 'Estimated', missing: 'Missing' };
const PROV_ICON: Record<Provenance, string> = { imported: '⇣', user: '✎', estimated: '≈', missing: '∅' };

export function ProvBadge({ p }: { p: Provenance | undefined }) {
  if (!p) return null;
  return (
    <span className={`prov prov-${p}`} title={`Value is ${PROV_LABEL[p].toLowerCase()}`}>
      <span aria-hidden>{PROV_ICON[p]}</span> {PROV_LABEL[p]}
    </span>
  );
}

export function KeyMatchTag({ m, compact = false }: { m: KeyMatch; compact?: boolean }) {
  return (
    <span className={`tag-rel tone-${m.tone}`} title={m.label}>
      <span className="rel-icon" aria-hidden>
        {m.icon}
      </span>
      {compact ? m.label.split(',')[0].replace(' major/minor', '') : m.label}
    </span>
  );
}

const FLAG_ICON: Record<Flag['kind'], string> = { tempo: '⇆', key: '⚠', missing: '∅', energy: '⚡', vibe: '≠' };

export function Flags({ flags, max = 3 }: { flags: Flag[]; max?: number }) {
  if (!flags.length) return null;
  const shown = flags.slice(0, max);
  return (
    <ul className="flags" aria-label="Warnings">
      {shown.map((f, i) => (
        <li key={i} className={`flag flag-${f.kind}`}>
          <span aria-hidden>{FLAG_ICON[f.kind]}</span> {f.text}
        </li>
      ))}
      {flags.length > max && <li className="flag flag-more">+{flags.length - max} more</li>}
    </ul>
  );
}

export function RemixBadge({ t }: { t: Pick<Track, 'isRemix' | 'version'> }) {
  if (!t.version) return null;
  return <span className={`version ${t.isRemix ? 'is-remix' : 'is-original'}`}>{t.isRemix ? '⟲ ' : ''}{t.version}</span>;
}

export function TrackTitle({ t, as = 'div' }: { t: Track; as?: 'div' | 'span' }) {
  const Tag = as;
  return (
    <Tag className="track-title">
      <span className="tt-title">{t.title || 'Untitled'}</span>
      <span className="tt-artist">{t.artist || 'Unknown artist'}</span>
    </Tag>
  );
}

/* ---------- Controls ---------- */

export function Segmented<T extends string>({ value, onChange, options, label, size = 'md' }: { value: T; onChange: (v: T) => void; options: Array<{ value: T; label: ReactNode; hint?: string }>; label: string; size?: 'md' | 'lg' }) {
  const groupRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // Follow the accepted selection, so a rejected change leaves focus in place.
    if (groupRef.current?.contains(document.activeElement)) {
      groupRef.current.querySelector<HTMLButtonElement>('[role="radio"][aria-checked="true"]')?.focus();
    }
  }, [value]);
  return (
    <div className={`segmented seg-${size}`} role="radiogroup" aria-label={label} ref={groupRef}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          className={value === o.value ? 'on' : ''}
          onClick={() => onChange(o.value)}
          title={o.hint}
          onKeyDown={(e) => {
            const i = options.findIndex((x) => x.value === value);
            if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
              e.preventDefault();
              onChange(options[(i + 1) % options.length].value);
            }
            if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
              e.preventDefault();
              onChange(options[(i - 1 + options.length) % options.length].value);
            }
          }}
          tabIndex={value === o.value ? 0 : -1}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Searchable track picker (combobox). */
export function TrackPicker({ tracks, value, onChange, placeholder = 'Search your library…', label, autoFocus = false }: { tracks: Track[]; value: string | null; onChange: (id: string) => void; placeholder?: string; label: string; autoFocus?: boolean }) {
  const { fmtKey } = useApp();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const results = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return tracks.filter((t) => words.every((w) => `${t.artist} ${t.title} ${t.version} ${t.camelot ?? ''} ${t.bpm ?? ''}`.toLowerCase().includes(w))).slice(0, 40);
  }, [q, tracks]);
  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);
  const pick = (t: Track) => {
    onChange(t.id);
    setQ('');
    setOpen(false);
    // Leave the search box so screen shortcuts (e.g. R on Play Next) work straight away.
    inputRef.current?.blur();
  };
  return (
    <div className="picker" ref={ref}>
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <input
        ref={inputRef}
        id={id}
        type="search"
        role="combobox"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-activedescendant={open && results[active] ? `${id}-${results[active].id}` : undefined}
        autoComplete="off"
        autoFocus={autoFocus}
        placeholder={placeholder}
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
          setActive(0);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setOpen(true);
            setActive((a) => Math.min(results.length - 1, a + 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => Math.max(0, a - 1));
          } else if (e.key === 'Enter' && open && results[active]) {
            e.preventDefault();
            pick(results[active]);
          } else if (e.key === 'Escape') setOpen(false);
        }}
      />
      {open && (
        <ul className="picker-list glass" role="listbox" id={`${id}-list`}>
          {results.length === 0 && <li className="picker-empty">No tracks match “{q}”.</li>}
          {results.map((t, i) => (
            <li
              key={t.id}
              id={`${id}-${t.id}`}
              role="option"
              aria-selected={t.id === value}
              className={`${i === active ? 'active' : ''} ${t.played ? 'is-played' : ''}`}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(t);
              }}
              onMouseEnter={() => setActive(i)}
            >
              <Art track={t} size={32} />
              <span className="picker-name">
                <strong>{t.title}</strong> <span>{t.artist}</span>
                {t.version && <em> {t.version}</em>}
              </span>
              <span className="picker-meta">
                <span>{t.bpm ?? '—'}</span>
                <span>{t.camelot ? fmtKey(t.camelot) : '—'}</span>
                {t.played && <span className="picker-played">Played</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function Modal({ title, onClose, children, wide = false }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  // Runs once per dialog: focus the first control, trap Tab inside, Escape closes only the top-most dialog.
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    (ref.current?.querySelector<HTMLElement>('[data-autofocus]') ?? ref.current?.querySelector<HTMLElement>('input, button, select, textarea'))?.focus();
    const isTop = () => {
      const all = document.querySelectorAll('[role="dialog"]');
      return all[all.length - 1] === ref.current;
    };
    const onKey = (e: KeyboardEvent) => {
      if (!isTop()) return;
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeRef.current();
        return;
      }
      if (e.key === 'Tab' && ref.current) {
        const items = [...ref.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')].filter((el) => el.offsetParent !== null);
        if (!items.length) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        } else if (!ref.current.contains(document.activeElement)) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      prev?.focus?.();
    };
  }, []);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && closeRef.current()}>
      <div className={`modal glass-strong ${wide ? 'modal-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} ref={ref}>
        <header className="modal-head">
          <h2>{title}</h2>
          <button type="button" className="btn-icon" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </header>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

export function EmptyState({ title, children, actions }: { title: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-bubbles" aria-hidden>
        <span />
        <span />
        <span />
      </div>
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {actions && <div className="empty-actions">{actions}</div>}
    </div>
  );
}

export function ScoreRing({ score, size = 44 }: { score: number; size?: number }) {
  const pct = Math.round(score * 100);
  const r = 16;
  const c = 2 * Math.PI * r;
  return (
    <span className="score-ring" style={{ width: size, height: size }} title={`Match ${pct}%`}>
      <svg viewBox="0 0 40 40" width={size} height={size} aria-hidden>
        <circle cx="20" cy="20" r={r} className="ring-bg" />
        <circle cx="20" cy="20" r={r} className="ring-fg" strokeDasharray={`${(c * pct) / 100} ${c}`} transform="rotate(-90 20 20)" />
      </svg>
      <span className="score-num">
        {pct}
        <small>%</small>
      </span>
    </span>
  );
}

/** Mini Camelot wheel highlighting two keys; labels follow the chosen key notation. */
export function CamelotWheel({ from, to, size = 120 }: { from: string | null; to: string | null; size?: number }) {
  const { fmtKey } = useApp();
  const name = (k: string | null) => (k ? fmtKey(k) || k : 'unknown');
  /** Wheel labels are tiny: "G#m/Abm" shows as "G#m" (the full name is in the aria-label). */
  const short = (k: string) => (fmtKey(k) || k).split('/')[0];
  const seg = (num: number, letter: 'A' | 'B') => {
    const outer = letter === 'B' ? 48 : 34;
    const inner = letter === 'B' ? 35 : 21;
    const a0 = ((num - 1) * 30 - 105) * (Math.PI / 180);
    const a1 = (num * 30 - 105) * (Math.PI / 180);
    const p = (r: number, a: number) => `${50 + r * Math.cos(a)} ${50 + r * Math.sin(a)}`;
    return `M ${p(outer, a0)} A ${outer} ${outer} 0 0 1 ${p(outer, a1)} L ${p(inner, a1)} A ${inner} ${inner} 0 0 0 ${p(inner, a0)} Z`;
  };
  const label = (num: number, letter: 'A' | 'B') => {
    const r = letter === 'B' ? 41.5 : 27.5;
    const a = ((num - 0.5) * 30 - 105) * (Math.PI / 180);
    return { x: 50 + r * Math.cos(a), y: 50 + r * Math.sin(a) };
  };
  const cells: Array<{ k: string; num: number; letter: 'A' | 'B' }> = [];
  for (const letter of ['A', 'B'] as const) for (let n = 1; n <= 12; n++) cells.push({ k: `${n}${letter}`, num: n, letter });
  return (
    <svg className="wheel" viewBox="0 0 100 100" width={size} height={size} role="img" aria-label={`Key wheel: ${name(from)} to ${name(to)}`}>
      {cells.map((c) => {
        const cls = c.k === from && c.k === to ? 'w-both' : c.k === from ? 'w-from' : c.k === to ? 'w-to' : '';
        const l = label(c.num, c.letter);
        return (
          <g key={c.k} className={`w-cell ${cls}`}>
            <path d={seg(c.num, c.letter)} />
            {size >= 110 && (
              <text x={l.x} y={l.y + 2} textAnchor="middle">
                {short(c.k)}
              </text>
            )}
          </g>
        );
      })}
      <circle cx="50" cy="50" r="19" className="w-hub" />
      <text x="50" y="53" textAnchor="middle" className="w-hub-text">
        {from && to ? `${short(from)}→${short(to)}` : '?'}
      </text>
    </svg>
  );
}

/** Monochrome padlock that follows the text colour (works in every theme). */
export function LockIcon({ open = false, size = 14 }: { open?: boolean; size?: number }) {
  return (
    <svg className="lock-icon" viewBox="0 0 16 16" width={size} height={size} aria-hidden fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
      <rect x="3" y="7" width="10" height="7.5" rx="1.6" fill="currentColor" fillOpacity=".18" />
      <path d={open ? 'M5.5 7V4.8a2.5 2.5 0 0 1 4.9-.7' : 'M5.5 7V4.8a2.5 2.5 0 0 1 5 0V7'} />
    </svg>
  );
}
