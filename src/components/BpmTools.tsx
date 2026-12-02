import { useRef, useState } from 'react';

/** Average BPM from tap times (ms): uses the last 8 intervals, ignores one-off outliers. */
export function bpmFromTaps(times: number[]): number | null {
  if (times.length < 4) return null;
  const gaps = times.slice(1).map((t, i) => t - times[i]).slice(-8);
  const sorted = [...gaps].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const good = gaps.filter((g) => Math.abs(g - median) < median * 0.25);
  const avg = good.reduce((a, b) => a + b, 0) / good.length;
  if (!avg) return null;
  return Math.round((60000 / avg) * 10) / 10;
}

/**
 * ×2 / ÷2 for half- or double-time detections, and tap tempo (tap along to the kick 4+ times).
 * `onChange` receives the new BPM; nothing is saved until the caller saves it.
 */
export function BpmTools({ bpm, onChange, compact = false }: { bpm: number | null; onChange: (bpm: number) => void; compact?: boolean }) {
  const taps = useRef<number[]>([]);
  const [tapped, setTapped] = useState<number | null>(null);
  const [count, setCount] = useState(0);
  const tap = () => {
    const now = performance.now();
    if (taps.current.length && now - taps.current[taps.current.length - 1] > 2000) taps.current = [];
    taps.current.push(now);
    setCount(taps.current.length);
    const b = bpmFromTaps(taps.current);
    setTapped(b);
    if (b) onChange(b);
  };
  const round = (v: number) => Math.round(v * 100) / 100;
  return (
    <div className={`bpm-tools ${compact ? 'is-compact' : ''}`} role="group" aria-label="Correct the BPM">
      <button type="button" className="btn btn-small" disabled={!bpm} onClick={() => bpm && onChange(round(bpm / 2))} title="Half time: use when the BPM reads twice as fast as it feels">
        ÷2
      </button>
      <button type="button" className="btn btn-small" disabled={!bpm} onClick={() => bpm && onChange(round(bpm * 2))} title="Double time: use when the BPM reads half as fast as it feels">
        ×2
      </button>
      <button type="button" className="btn btn-small tap-btn" onClick={tap} title="Tap along with the beat four or more times">
        {count === 0 ? 'Tap' : tapped ? `Tap ${tapped}` : `Tap ${count}…`}
      </button>
    </div>
  );
}
