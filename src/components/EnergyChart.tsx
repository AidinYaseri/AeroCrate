import { useEffect, useMemo, useRef, useState } from 'react';
import { musicalName } from '../../shared/camelot';
import { targetEnergy, type EvaluatedRow } from '../../shared/setbuilder';
import { formatTime } from '../../shared/tempo';
import { transitionGrade } from '../../shared/transition';
import { useApp } from '../state';
import type { SetConfig } from '../../shared/types';

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(900);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver((e) => setW(Math.max(320, e[0].contentRect.width)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

/** Smooth path through points (Catmull-Rom converted to cubic Béziers). */
function smooth(pts: Array<[number, number]>): string {
  if (!pts.length) return '';
  if (pts.length === 1) return `M ${pts[0][0]} ${pts[0][1]}`;
  let d = `M ${pts[0][0]} ${pts[0][1]}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2] ?? p2;
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += ` C ${c1[0]} ${c1[1]}, ${c2[0]} ${c2[1]}, ${p2[0]} ${p2[1]}`;
  }
  return d;
}

interface Props {
  rows: EvaluatedRow[];
  totalSec: number;
  config: SetConfig;
  changed: Set<number>;
  focused: number | null;
  onFocusRow: (i: number | null) => void;
  /** Preview while no order exists */
  height?: number;
}

export function EnergyChart({ rows, totalSec, config, changed, focused, onFocusRow, height = 260 }: Props) {
  const { fmtKey, fmtKeys, keyNotation } = useApp();
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const pad = { l: 40, r: 18, t: 18, b: 30 };
  const W = width;
  const H = height;
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const span = Math.max(totalSec, config.targetMinutes * 60, 60);
  const x = (sec: number) => pad.l + (sec / span) * iw;
  const y = (e: number) => pad.t + ih - ((e - 1) / 9) * ih;

  const pts = rows.map((r) => [x(r.startSec + r.playSec / 2), y(r.track.energy ?? r.targetEnergy)] as [number, number]);
  const firstX = pts[0]?.[0] ?? x(0);
  const lastX = pts[pts.length - 1]?.[0] ?? x(config.targetMinutes * 60);
  const target = useMemo(() => {
    const out: Array<[number, number]> = [];
    for (let i = 0; i <= 48; i++) {
      const t = i / 48;
      out.push([firstX + t * (lastX - firstX), y(targetEnergy(config.curve, t, config.customPoints))]);
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firstX, lastX, config.curve, config.customPoints.join(','), H, W]);

  const planned = smooth(pts);
  const area = pts.length > 1 ? `${planned} L ${pts[pts.length - 1][0]} ${pad.t + ih} L ${pts[0][0]} ${pad.t + ih} Z` : '';
  const tipIndex = hover ?? focused;
  const tip = tipIndex !== null ? rows[tipIndex] : undefined;

  const ticks: number[] = [];
  const step = span > 2.5 * 3600 ? 1800 : span > 5400 ? 900 : 600;
  for (let s = 0; s <= span; s += step) ticks.push(s);

  return (
    <div className="chart" ref={ref}>
      <svg width={W} height={H} role="group" aria-label="Energy curve: dashed line is the target, filled ribbon is the planned set">
        <defs>
          <linearGradient id="water" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" className="water-top" />
            <stop offset="1" className="water-bottom" />
          </linearGradient>
        </defs>
        {[2, 4, 6, 8, 10].map((e) => (
          <g key={e} className="grid">
            <line x1={pad.l} x2={W - pad.r} y1={y(e)} y2={y(e)} />
            <text x={pad.l - 10} y={y(e) + 4} textAnchor="end">
              {e}
            </text>
          </g>
        ))}
        {ticks.map((s) => (
          <text key={s} className="axis" x={x(s)} y={H - 8} textAnchor="middle">
            {formatTime(s).replace(/:00$/, '')}
            {s === 0 ? '' : ''}
          </text>
        ))}
        <line className="target-end" x1={x(config.targetMinutes * 60)} x2={x(config.targetMinutes * 60)} y1={pad.t} y2={pad.t + ih} />
        <text className="axis target-end-label" x={x(config.targetMinutes * 60) - 4} y={pad.t + 10} textAnchor="end">
          Target {config.targetMinutes} min
        </text>
        <path className="target" d={smooth(target)} />
        {area && <path className="water" d={area} fill="url(#water)" />}
        {pts.length > 1 && <path className="planned" d={planned} />}
        {pts.length > 1 && <path className="planned-gloss" d={planned} transform="translate(0 -3)" />}
        {rows.map((r, i) => {
          if (i === 0 || !r.transition) return null;
          const mx = (pts[i - 1][0] + pts[i][0]) / 2;
          const my = (pts[i - 1][1] + pts[i][1]) / 2;
          const g = transitionGrade(r.transition.score);
          if (!r.weak && !changed.has(i)) return null;
          return (
            <g key={`t${i}`} className={`tmark ${r.weak ? 'tmark-weak' : ''} ${changed.has(i) ? 'tmark-changed' : ''}`} transform={`translate(${mx} ${my})`}>
              <title>{`${g.label} transition into ${r.track.title}: ${fmtKeys(r.transition.reason)}`}</title>
              {r.weak ? <path d="M 0 -9 L 8 5 L -8 5 Z" /> : <circle r="6" />}
              {r.weak && (
                <text y="3" textAnchor="middle">
                  !
                </text>
              )}
            </g>
          );
        })}
        {rows.map((r, i) => (
          <g key={r.slot.trackId} className={`pt ${tipIndex === i ? 'pt-on' : ''} ${r.slot.locked ? 'pt-locked' : ''} ${r.track.energy === null ? 'pt-missing' : ''}`}>
            <circle
              cx={pts[i][0]}
              cy={pts[i][1]}
              r={tipIndex === i ? 9 : 6.5}
              tabIndex={0}
              role="button"
              aria-label={`${i + 1}. ${r.track.artist} – ${r.track.title}. Key ${r.track.camelot ? fmtKey(r.track.camelot) : 'unknown'}, ${r.track.bpm ?? 'unknown'} BPM, energy ${r.track.energy ?? 'unknown'}, starts at ${formatTime(r.startSec)}`}
              onMouseEnter={() => setHover(i)}
              onMouseLeave={() => setHover(null)}
              onFocus={() => onFocusRow(i)}
              onBlur={() => onFocusRow(null)}
              onClick={() => onFocusRow(i)}
            />
            {r.slot.locked && (
              <g className="pt-lock" transform={`translate(${pts[i][0] - 5} ${pts[i][1] - 22})`} aria-hidden>
                <rect x="0" y="4.5" width="10" height="7" rx="1.5" />
                <path d="M2.5 4.5V3a2.5 2.5 0 0 1 5 0v1.5" fill="none" />
              </g>
            )}
          </g>
        ))}
      </svg>
      {tip && tipIndex !== null && pts[tipIndex] && (
        <div className="chart-tip glass-strong" style={{ left: Math.min(Math.max(pts[tipIndex][0], 110), W - 110), top: Math.max(pts[tipIndex][1] - 14, 10) }} role="status">
          <strong>
            {tipIndex + 1}. {tip.track.title}
          </strong>
          <span className="tip-artist">{tip.track.artist}{tip.track.version ? ` (${tip.track.version})` : ''}</span>
          <span className="tip-grid">
            <span>Start</span>
            <b>{formatTime(tip.startSec)}</b>
            <span>Key</span>
            <b>{tip.track.camelot ? `${fmtKey(tip.track.camelot)}${keyNotation === 'musical' ? '' : ` ${musicalName(tip.track.camelot)}`}` : '—'}</b>
            <span>BPM</span>
            <b>{tip.track.bpm ?? '—'}</b>
            <span>Energy</span>
            <b>
              {tip.track.energy ?? '—'} <small>target {tip.targetEnergy.toFixed(1)}</small>
            </b>
          </span>
        </div>
      )}
      <div className="chart-legend" aria-hidden>
        <span className="lg-target">Target curve</span>
        <span className="lg-planned">Planned energy</span>
        <span className="lg-weak">Weak transition</span>
      </div>
    </div>
  );
}
