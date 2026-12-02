import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type Announcements, type DragEndEvent, type DragOverEvent, type DragStartEvent, type UniqueIdentifier } from '@dnd-kit/core';
import { SortableContext, arrayMove, horizontalListSortingStrategy, sortableKeyboardCoordinates, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { affectedTransitions, clampOverlapSec, clampTargetMinutes, CURVE_LABEL, DEFAULT_SET_CONFIG, evaluateSet, generateSet, OVERLAP_SEC, poolTempoRange, replacementOptions, setToCsv, shareInRange, TARGET_MINUTES, tempoReversed, type EvaluatedRow } from '../../shared/setbuilder';
import { formatTime, parseDuration } from '../../shared/tempo';
import { transitionGrade } from '../../shared/transition';
import type { CurvePreset, SavedSet, SetConfig, SetSlot, Track } from '../../shared/types';
import { api } from '../api';
import { downloadText } from '../download';
import { toM3U } from '../../shared/exporters';
import { EnergyChart } from '../components/EnergyChart';
import { Art, EmptyState, LockIcon, EnergyMeter, Flags, KeyMatchTag, Modal, RemixBadge, Segmented, TrackPicker } from '../components/ui';
import { useApp } from '../state';

interface Draft {
  id: string | null;
  config: SetConfig;
  slots: SetSlot[];
}

const DRAFT_KEY = 'aero-set-draft';
function loadDraft(): Draft {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT_KEY) ?? 'null') as Draft | null;
    if (d?.config) return { id: d.id ?? null, config: { ...DEFAULT_SET_CONFIG, ...d.config }, slots: d.slots ?? [] };
  } catch {
    /* ignore */
  }
  return { id: null, config: { ...DEFAULT_SET_CONFIG, name: 'Friday late set' }, slots: [] };
}

type PoolMode = 'library' | 'crate' | 'picked';

export function SetBuilder() {
  const { tracks, byId, settings, toast, go, askConfirm } = useApp();
  const [draft, setDraft] = useState<Draft>(loadDraft);
  const [notes, setNotes] = useState<string[]>([]);
  const [changed, setChanged] = useState<Set<number>>(new Set());
  const [focusRow, setFocusRow] = useState<number | null>(null);
  const [replaceAt, setReplaceAt] = useState<number | null>(null);
  const [poolOpen, setPoolOpen] = useState(false);
  const [saved, setSaved] = useState<SavedSet[]>([]);
  const [preview, setPreview] = useState<SetSlot[] | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const changeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const { config, slots } = draft;
  const prefs = settings.mixPrefs;

  useEffect(() => {
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
    } catch {
      /* ignore */
    }
  }, [draft]);
  useEffect(() => {
    api.sets().then(setSaved).catch(() => undefined);
  }, []);

  const crates = useMemo(() => Array.from(new Set(tracks.flatMap((t) => t.crates))).sort(), [tracks]);
  const poolMode: PoolMode = config.poolIds.length ? 'picked' : config.crate ? 'crate' : 'library';
  const pool = useMemo(() => {
    if (config.poolIds.length) {
      const set = new Set(config.poolIds);
      return tracks.filter((t) => set.has(t.id));
    }
    if (config.crate) return tracks.filter((t) => t.crates.includes(config.crate));
    return tracks;
  }, [tracks, config.poolIds, config.crate]);

  const setConfig = (p: Partial<SetConfig>) => setDraft((d) => ({ ...d, config: { ...d.config, ...p } }));
  const fitRange = useMemo(() => poolTempoRange(pool), [pool]);
  const inRangeShare = useMemo(() => shareInRange(pool, config), [pool, config]);
  // If most of the pool falls outside the tempo range (e.g. a hip-hop crate vs the house default), fit it.
  useEffect(() => {
    if (!slots.length && fitRange && inRangeShare < 0.5) {
      setConfig({ tempoMin: fitRange.min, tempoMax: fitRange.max });
      toast(`Tempo range set to ${fitRange.min}–${fitRange.max} BPM to fit these tracks`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitRange?.min, fitRange?.max]);
  const shown = preview ?? slots;
  const ev = useMemo(() => evaluateSet(shown, byId, config, prefs), [shown, byId, config, prefs]);
  const rowById = useMemo(() => new Map(ev.rows.map((r) => [r.slot.trackId, r] as const)), [ev]);
  const liveChanged = useMemo(() => (preview ? new Set(affectedTransitions(slots.map((s) => s.trackId), preview.map((s) => s.trackId))) : changed), [preview, slots, changed]);

  const markChanged = useCallback((before: string[], after: string[], extra: number[] = []) => {
    const idx = new Set([...affectedTransitions(before, after), ...extra]);
    setChanged(idx);
    clearTimeout(changeTimer.current);
    changeTimer.current = setTimeout(() => setChanged(new Set()), 4000);
  }, []);

  const commitSlots = (next: SetSlot[], extra: number[] = []) => {
    markChanged(slots.map((s) => s.trackId), next.map((s) => s.trackId), extra);
    setDraft((d) => ({ ...d, slots: next }));
  };

  const generate = (keepLocks: boolean) => {
    const res = generateSet({ pool, config, prefs, current: keepLocks ? slots : undefined });
    setNotes(res.notes);
    if (keepLocks && slots.length) commitSlots(res.slots);
    else {
      setChanged(new Set());
      setDraft((d) => ({ ...d, slots: res.slots }));
    }
    if (res.slots.length) toast(keepLocks && slots.some((s) => s.locked) ? 'Regenerated the unlocked positions' : `Generated ${res.slots.length} tracks, ${formatTime(res.evaluation.totalSec)}`);
  };

  // ----- drag and drop -----
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  const lastOver = useRef<string | null>(null);
  const onDragStart = (e: DragStartEvent) => {
    lastOver.current = null;
    setDragId(String(e.active.id));
  };
  // Live preview: the chart, timing and transitions update while dragging.
  // The sortable list itself keeps the committed order (dnd-kit animates it).
  const onDragOver = (e: DragOverEvent) => {
    const overId = e.over ? String(e.over.id) : null;
    if (!overId || overId === lastOver.current) return;
    lastOver.current = overId;
    const from = slots.findIndex((s) => s.trackId === e.active.id);
    const to = slots.findIndex((s) => s.trackId === overId);
    if (from < 0 || to < 0) return;
    setPreview(from === to ? null : arrayMove(slots, from, to));
  };
  const onDragEnd = (e: DragEndEvent) => {
    setDragId(null);
    setPreview(null);
    lastOver.current = null;
    if (!e.over || e.active.id === e.over.id) return;
    const from = slots.findIndex((s) => s.trackId === e.active.id);
    const to = slots.findIndex((s) => s.trackId === e.over!.id);
    const next = arrayMove(slots, from, to).map((s) => (s.trackId === e.active.id && s.locked ? { ...s, role: 'pinned' as const } : s));
    commitSlots(next);
    const t = byId.get(String(e.active.id));
    if (t) toast(`Moved “${t.title}” to position ${to + 1}`);
  };

  // Screen-reader announcements name the track and its position, not internal ids.
  const clipName = (id: UniqueIdentifier) => `“${byId.get(String(id))?.title || 'Untitled'}”`;
  const clipPos = (id: UniqueIdentifier) => `position ${slots.findIndex((s) => s.trackId === id) + 1} of ${slots.length}`;
  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up ${clipName(active.id)} at ${clipPos(active.id)}.`,
    onDragOver: ({ active, over }) => (over ? `${clipName(active.id)} moved to ${clipPos(over.id)}.` : `${clipName(active.id)} is not over a position.`),
    onDragEnd: ({ active, over }) => (over ? `Dropped ${clipName(active.id)} at ${clipPos(over.id)}.` : `Dropped ${clipName(active.id)}.`),
    onDragCancel: ({ active }) => `Move cancelled. ${clipName(active.id)} stays at ${clipPos(active.id)}.`,
  };

  const updateSlot = (i: number, p: Partial<SetSlot>) => {
    const next = slots.map((s, j) => (j === i ? { ...s, ...p } : s));
    setDraft((d) => ({ ...d, slots: next }));
  };
  const toggleLock = (i: number, position: number, count: number) => {
    const s = slots[i];
    if (s.locked) updateSlot(i, { locked: false, role: undefined });
    else updateSlot(i, { locked: true, role: position === 0 ? 'opener' : position === count - 1 ? 'closer' : 'pinned' });
  };
  const removeAt = (i: number) => commitSlots(slots.filter((_, j) => j !== i), i > 0 && i < slots.length - 1 ? [i] : []);
  const replace = (i: number, trackId: string) => {
    commitSlots(slots.map((s, j) => (j === i ? { trackId, locked: false } : s)));
    setReplaceAt(null);
  };

  const save = async () => {
    try {
      const s = await api.saveSet({ id: draft.id ?? undefined, name: config.name || 'Untitled set', config, slots });
      setDraft((d) => ({ ...d, id: s.id }));
      setSaved(await api.sets());
      toast(`Saved “${s.name}”`);
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };
  const openSaved = (id: string) => {
    const s = saved.find((x) => x.id === id);
    if (!s) return;
    setDraft({ id: s.id, config: { ...DEFAULT_SET_CONFIG, ...s.config, name: s.name }, slots: s.slots });
    setNotes([]);
    setChanged(new Set());
    toast(`Opened “${s.name}”`);
  };
  const newSet = () => {
    setDraft({ id: null, config: { ...config, name: 'Untitled set', poolIds: [] }, slots: [] });
    setNotes([]);
  };
  const savedCurrent = draft.id ? saved.find((x) => x.id === draft.id) : undefined;
  const deleteSaved = async () => {
    if (!savedCurrent) return;
    const ok = await askConfirm({
      title: `Delete saved set “${savedCurrent.name}”?`,
      body: <p>It’s removed from your saved sets. The running order stays on screen as an unsaved set, and no tracks are deleted. This can’t be undone.</p>,
      confirmLabel: 'Delete set',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteSet(savedCurrent.id);
      setDraft((d) => (d.id === savedCurrent.id ? { ...d, id: null } : d));
      setSaved(await api.sets());
      toast(`Deleted “${savedCurrent.name}”`);
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  };
  const exportCsv = () => {
    downloadText(`${config.name || 'set'}.csv`, setToCsv(ev), 'text/csv;charset=utf-8');
    toast('Exported the running order as CSV');
  };

  const missingSlots = slots.filter((s) => !byId.has(s.trackId)).length;
  const replaceRow = replaceAt === null ? undefined : ev.rows.find((row) => row.slotIndex === replaceAt);
  const target = config.targetMinutes * 60;
  const diff = ev.totalSec - target;

  return (
    <div className="setbuilder">
      <header className="page-head">
        <h2>Set Builder</h2>
        <p>Choose tracks and an energy shape on the left, generate a running order, then drag, lock or replace tracks until it feels right.</p>
      </header>
      <header className="sb-bar glass">
        <label className="sb-name">
          <span className="sr-only">Set name</span>
          <input value={config.name} onChange={(e) => setConfig({ name: e.target.value })} aria-label="Set name" />
        </label>
        <div className="sb-bar-actions">
          <label className="sb-open">
            <span className="sr-only">Open a saved set</span>
            <select value="" onChange={(e) => openSaved(e.target.value)} disabled={!saved.length}>
              <option value="">{saved.length ? `Open saved set (${saved.length})` : 'No saved sets yet'}</option>
              {saved.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.slots.length} tracks)
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="btn" onClick={newSet}>
            New set
          </button>
          <button type="button" className="btn" onClick={exportCsv} disabled={!ev.rows.length}>
            Export CSV
          </button>
          <button
            type="button"
            className="btn"
            disabled={!ev.rows.length}
            title="Playlist for Rekordbox, Serato or Traktor"
            onClick={() => {
              downloadText(`${config.name || 'set'}.m3u8`, toM3U(ev.rows.map((r) => r.track), config.name || 'Aero Crate set'), 'audio/x-mpegurl;charset=utf-8');
              toast('Exported the set as an M3U8 playlist');
            }}
          >
            Export M3U8
          </button>
          {savedCurrent && (
            <button type="button" className="btn btn-danger" onClick={() => void deleteSaved()} title="Remove this set from your saved sets">
              Delete set
            </button>
          )}
          <button type="button" className="btn btn-primary" onClick={save} disabled={!slots.length}>
            {draft.id ? 'Save changes' : 'Save set'}
          </button>
        </div>
      </header>

      <aside className="sb-config glass" aria-label="Set options" data-tour="set-config">
        <h2 className="rail-title">Tracks</h2>
        <Segmented<PoolMode>
          label="Track pool"
          value={poolMode}
          onChange={(m) => {
            if (m === 'library') setConfig({ poolIds: [], crate: '' });
            if (m === 'crate') setConfig({ poolIds: [], crate: crates[0] ?? '' });
            if (m === 'picked') setPoolOpen(true);
          }}
          options={[
            { value: 'library', label: 'All' },
            { value: 'crate', label: 'Crate' },
            { value: 'picked', label: 'Picked' },
          ]}
        />
        {poolMode === 'crate' && (
          <label className="field">
            <span>Crate</span>
            <select value={config.crate} onChange={(e) => setConfig({ crate: e.target.value })}>
              {crates.length === 0 && <option value="">No crates yet</option>}
              {crates.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
        )}
        <p className="pool-count">
          <b>{pool.length}</b> tracks in the pool{' '}
          <button type="button" className="link-btn" onClick={() => setPoolOpen(true)}>
            {poolMode === 'picked' ? 'Edit picks' : 'Pick tracks'}
          </button>
        </p>

        <h2 className="rail-title">Shape</h2>
        <div className="curve-seg">
          <Segmented<CurvePreset>
            label="Energy curve"
            value={config.curve}
            onChange={(c) => setConfig({ curve: c })}
            options={(['warmup', 'steady', 'peak', 'custom'] as CurvePreset[]).map((c) => ({ value: c, label: CURVE_LABEL[c] }))}
          />
        </div>
        {config.curve === 'custom' && (
          <div className="custom-curve" role="group" aria-label="Custom curve points">
            {config.customPoints.map((v, i) => (
              <label key={i} className="cc-point">
                <input
                  type="range"
                  min={1}
                  max={10}
                  step={0.5}
                  value={v}
                  aria-label={`Energy at ${['start', 'quarter', 'middle', 'three quarters', 'end'][i]}`}
                  onChange={(e) => setConfig({ customPoints: config.customPoints.map((x, j) => (j === i ? Number(e.target.value) : x)) })}
                />
                <span>{v}</span>
                <small>{['Start', '¼', '½', '¾', 'End'][i]}</small>
              </label>
            ))}
          </div>
        )}
        <div className="field-grid">
          <label className="field">
            <span>Length (min)</span>
            <input type="number" min={TARGET_MINUTES.min} max={TARGET_MINUTES.max} step={5} value={config.targetMinutes} onChange={(e) => setConfig({ targetMinutes: clampTargetMinutes(Number(e.target.value) || 60) })} />
          </label>
          <label className="field">
            <span>Start BPM</span>
            <input type="number" step={0.5} placeholder="Any" value={config.startBpm ?? ''} onChange={(e) => setConfig({ startBpm: e.target.value ? Number(e.target.value) : null })} />
          </label>
          <label className="field">
            <span>Min BPM</span>
            <input type="number" step={0.5} value={config.tempoMin} onChange={(e) => setConfig({ tempoMin: Number(e.target.value) })} />
          </label>
          <label className="field">
            <span>Max BPM</span>
            <input type="number" step={0.5} value={config.tempoMax} onChange={(e) => setConfig({ tempoMax: Number(e.target.value) })} />
          </label>
          {tempoReversed(config) && (
            <p className="fit-range" role="status">
              Min BPM is higher than Max BPM, so the range is read as {config.tempoMax}–{config.tempoMin}.{' '}
              <button type="button" className="link-btn" onClick={() => setConfig({ tempoMin: config.tempoMax, tempoMax: config.tempoMin })}>
                Swap them
              </button>
            </p>
          )}
          {fitRange && (fitRange.min !== config.tempoMin || fitRange.max !== config.tempoMax) && (
            <p className="fit-range">
              {Math.round(inRangeShare * 100)}% of these tracks are in range.{' '}
              <button type="button" className="link-btn" onClick={() => setConfig({ tempoMin: fitRange.min, tempoMax: fitRange.max })}>
                Fit to tracks ({fitRange.min}–{fitRange.max})
              </button>
            </p>
          )}
          <label className="field">
            <span>Play each</span>
            <select value={config.defaultPlaySec} onChange={(e) => setConfig({ defaultPlaySec: Number(e.target.value) })}>
              <option value={0}>Full track</option>
              {[180, 240, 300, 360].map((s) => (
                <option key={s} value={s}>
                  {formatTime(s)}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Overlap (s)</span>
            <input type="number" min={OVERLAP_SEC.min} max={OVERLAP_SEC.max} step={5} value={config.defaultOverlapSec} onChange={(e) => setConfig({ defaultOverlapSec: clampOverlapSec(Number(e.target.value) || 0) })} />
          </label>
        </div>
        <div className="gen-actions">
          {slots.length ? (
            <>
              <button type="button" className="btn btn-primary btn-wide" onClick={() => generate(true)}>
                {slots.some((s) => s.locked) ? `Regenerate unlocked (${slots.filter((s) => s.locked).length} locked)` : 'Regenerate'}
              </button>
              <button type="button" className="btn btn-ghost btn-wide" onClick={() => generate(false)}>
                Start over, ignore locks
              </button>
            </>
          ) : (
            <button type="button" className="btn btn-primary btn-wide" onClick={() => generate(false)} disabled={!pool.length}>
              Generate running order
            </button>
          )}
        </div>
      </aside>

      <section className="sb-main">
        {!tracks.length ? (
          <EmptyState title="Nothing to arrange yet" actions={<button type="button" className="btn btn-primary" onClick={() => go('library', { tab: 'add' })}>Add music</button>}>
            Set Builder plans a running order from your library. Add some tracks first.
          </EmptyState>
        ) : !shown.length ? (
          <div className="glass sb-empty">
            <EnergyChart rows={[]} totalSec={target} config={config} changed={changed} focused={null} onFocusRow={() => undefined} height={220} />
            <EmptyState title="Plan the energy arc" actions={<button type="button" className="btn btn-primary" onClick={() => generate(false)} disabled={!pool.length}>Generate running order</button>}>
              The dashed line is your {CURVE_LABEL[config.curve]} target. Generate a running order from {pool.length} tracks, then drag, lock and replace to taste.
            </EmptyState>
          </div>
        ) : (
          <>
            <div className="sb-stats" aria-live="polite">
              <div className={`stat ${Math.abs(diff) > 300 ? 'stat-warn' : ''}`}>
                <span className="stat-label">Running time</span>
                <span className="stat-value">{formatTime(ev.totalSec)}</span>
                <span className="stat-sub">{Math.abs(diff) < 30 ? 'on target' : `${diff > 0 ? '+' : '−'}${formatTime(Math.abs(diff))} vs ${config.targetMinutes} min`}</span>
              </div>
              <div className="stat">
                <span className="stat-label">Tracks</span>
                <span className="stat-value">{ev.rows.length}</span>
                <span className="stat-sub">{slots.filter((s) => s.locked).length} locked</span>
              </div>
              <div className={`stat ${ev.weakCount ? 'stat-warn' : ''}`}>
                <span className="stat-label">Transitions</span>
                <span className="stat-value">{transitionGrade(ev.avgTransition).label}</span>
                <span className="stat-sub">{ev.weakCount ? `${ev.weakCount} weak` : 'none weak'}</span>
              </div>
              <div className="stat">
                <span className="stat-label">Curve fit</span>
                <span className="stat-value">±{ev.energyError.toFixed(1)}</span>
                <span className="stat-sub">avg energy off target</span>
              </div>
            </div>

            {(notes.length > 0 || ev.warnings.length > 0 || missingSlots > 0) && (
              <div className="notice" role="status">
                <ul>
                  {missingSlots > 0 && <li>{missingSlots} track(s) in this set were removed from your library and are skipped.</li>}
                  {[...new Set([...notes, ...ev.warnings])].map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
              </div>
            )}

            <div className="glass chart-panel">
              <EnergyChart rows={ev.rows} totalSec={ev.totalSec} config={config} changed={liveChanged} focused={focusRow} onFocusRow={setFocusRow} />
            </div>

            <DndContext sensors={sensors} accessibility={{ announcements }} collisionDetection={closestCenter} onDragStart={onDragStart} onDragOver={onDragOver} onDragEnd={onDragEnd} onDragCancel={() => { setPreview(null); setDragId(null); }}>
              <SortableContext items={slots.map((s) => s.trackId)} strategy={horizontalListSortingStrategy}>
                <ol className="timeline" aria-label="Arrangement timeline. Drag clips, or focus one and press Space then the arrow keys, to reorder.">
                  {slots.map((s) => {
                    const r = rowById.get(s.trackId);
                    if (!r) return null;
                    return <Clip key={s.trackId} row={r} total={ev.totalSec} changed={liveChanged.has(r.index)} focused={focusRow === r.index} dragging={dragId === s.trackId} />;
                  })}
                </ol>
              </SortableContext>
            </DndContext>

            <div className="order glass">
              <table>
                <thead>
                  <tr>
                    <th scope="col">#</th>
                    <th scope="col">Start</th>
                    <th scope="col">Track</th>
                    <th scope="col">BPM</th>
                    <th scope="col">Key</th>
                    <th scope="col">Energy</th>
                    <th scope="col">Play</th>
                    <th scope="col">Overlap</th>
                    <th scope="col">Transition in</th>
                    <th scope="col" className="row-actions">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {ev.rows.map((r) => (
                    <OrderRow
                      key={r.slot.trackId}
                      r={r}
                      last={r.index === ev.rows.length - 1}
                      changed={liveChanged.has(r.index)}
                      focused={focusRow === r.index}
                      onFocus={() => setFocusRow(r.index)}
                      onLock={() => toggleLock(r.slotIndex, r.index, ev.rows.length)}
                      onRole={(role) => updateSlot(r.slotIndex, { role })}
                      onPlay={(sec) => updateSlot(r.slotIndex, { playSec: sec ?? undefined })}
                      onOverlap={(sec) => updateSlot(r.slotIndex, { overlapSec: sec ?? undefined })}
                      onReplace={() => setReplaceAt(r.slotIndex)}
                      onRemove={() => removeAt(r.slotIndex)}
                    />
                  ))}
                </tbody>
              </table>
              <div className="order-add">
                <TrackPicker tracks={tracks.filter((t) => !slots.some((s) => s.trackId === t.id))} value={null} onChange={(id) => commitSlots([...slots, { trackId: id, locked: false }])} label="Add a track to the end" placeholder="Add a track to the end…" />
              </div>
            </div>
          </>
        )}
      </section>

      {replaceAt !== null && replaceRow && (
        <ReplaceModal index={replaceRow.index} slots={ev.rows.map((row) => row.slot)} pool={pool.length > slots.length ? pool : tracks} config={config} onPick={(id) => replace(replaceAt, id)} onClose={() => setReplaceAt(null)} />
      )}
      {poolOpen && (
        <PoolModal
          tracks={tracks}
          crates={crates}
          initial={config.poolIds.length ? config.poolIds : pool.map((t) => t.id)}
          onClose={() => setPoolOpen(false)}
          onSave={(ids) => {
            setConfig({ poolIds: ids.length === tracks.length ? [] : ids, crate: '' });
            setPoolOpen(false);
          }}
        />
      )}
    </div>
  );
}

function Clip({ row, total, changed, focused, dragging }: { row: EvaluatedRow; total: number; changed: boolean; focused: boolean; dragging: boolean }) {
  const { fmtKey, fmtKeys } = useApp();
  const { attributes, listeners, setNodeRef, transform, transition } = useSortable({ id: row.slot.trackId });
  const t = row.track;
  const g = row.transition ? transitionGrade(row.transition.score) : null;
  return (
    <li
      ref={setNodeRef}
      className={`clip ${row.weak ? 'clip-weak' : ''} ${changed ? 'clip-changed' : ''} ${focused ? 'clip-focus' : ''} ${dragging ? 'clip-dragging' : ''} ${row.slot.locked ? 'clip-locked' : ''}`}
      style={{ transform: CSS.Translate.toString(transform), transition, flex: `${Math.round((row.playSec / Math.max(1, total)) * 1000)} 1 0px` }}
      {...attributes}
      {...listeners}
      aria-label={`${row.index + 1}. ${t.title} by ${t.artist}, starts ${formatTime(row.startSec)}, ${t.bpm ?? 'no'} BPM, key ${t.camelot ?? 'unknown'}, energy ${t.energy ?? 'unknown'}${row.slot.locked ? ', locked' : ''}${g ? `, ${g.label.toLowerCase()} transition in` : ''}`}
    >
      {g && (
        <span className={`clip-join tone-${g.tone}`} title={`${g.label}: ${fmtKeys(row.transition!.reason)}`} aria-hidden>
          {g.icon}
        </span>
      )}
      <span className="clip-energy" style={{ height: `${((t.energy ?? 0) / 10) * 100}%` }} aria-hidden />
      <span className="clip-head">
        <span className="clip-n">{row.index + 1}</span>
        {row.slot.locked && <LockIcon size={12} />}
        <span className="clip-time">{formatTime(row.startSec)}</span>
      </span>
      <span className="clip-title">{t.title}</span>
      <span className="clip-meta">
        <b>{t.camelot ? fmtKey(t.camelot) : '—'}</b>
        <span>{t.bpm ?? '—'}</span>
        <span>E{t.energy ?? '?'}</span>
      </span>
    </li>
  );
}

function OrderRow({ r, last, changed, focused, onFocus, onLock, onRole, onPlay, onOverlap, onReplace, onRemove }: { r: EvaluatedRow; last: boolean; changed: boolean; focused: boolean; onFocus: () => void; onLock: () => void; onRole: (role: SetSlot['role']) => void; onPlay: (s: number | null) => void; onOverlap: (s: number | null) => void; onReplace: () => void; onRemove: () => void }) {
  const { fmtKey, fmtKeys } = useApp();
  const t = r.track;
  const g = r.transition ? transitionGrade(r.transition.score) : null;
  const [play, setPlay] = useState(formatTime(r.playSec));
  useEffect(() => setPlay(formatTime(r.playSec)), [r.playSec]);
  const diff = t.energy !== null ? t.energy - r.targetEnergy : null;
  return (
    <tr className={`${r.weak ? 'row-weak' : ''} ${changed ? 'row-changed' : ''} ${focused ? 'row-focus' : ''}`} onFocusCapture={onFocus}>
      <td className="num">{r.index + 1}</td>
      <td className="num time">{formatTime(r.startSec)}</td>
      <td>
        <div className="row-track">
          <Art track={t} size={36} />
          <span>
            <strong>{t.title}</strong>
            <span className="muted">
              {t.artist} <RemixBadge t={t} />
            </span>
          </span>
        </div>
      </td>
      <td className="num">{t.bpm ?? '—'}</td>
      <td className={`num ${t.camelot?.endsWith('A') ? 'key-minor' : t.camelot ? 'key-major' : ''}`}>{t.camelot ? fmtKey(t.camelot) : '—'}</td>
      <td>
        <span className="row-energy">
          <EnergyMeter energy={t.energy} estimated={t.prov.energy === 'estimated'} />
          {diff !== null && Math.abs(diff) >= 1.5 && <span className="muted small">target {Math.round(r.targetEnergy)}</span>}
        </span>
      </td>
      <td>
        <input
          className="in-time"
          aria-label={`Play time for ${t.title}`}
          value={play}
          onChange={(e) => setPlay(e.target.value)}
          onBlur={() => onPlay(parseDuration(play))}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
        {r.durationAssumed && <abbr title="No duration in library; assumed 6:00" className="small"> ~</abbr>}
      </td>
      <td>
        {last ? (
          <span className="muted">—</span>
        ) : (
          <input className="in-overlap" type="number" min={0} max={180} step={5} aria-label={`Overlap into next track, seconds`} value={r.slot.overlapSec ?? r.overlapSec} onChange={(e) => onOverlap(e.target.value === '' ? null : clampOverlapSec(Number(e.target.value) || 0))} />
        )}
      </td>
      <td className="row-trans">
        {r.transition && g ? (
          <>
            <span className={`grade tone-${g.tone}`}>
              <span aria-hidden>{g.icon}</span> {g.label}
            </span>
            <KeyMatchTag m={r.transition.key} compact />
            <span className="reason">{fmtKeys(r.transition.reason)}</span>
            {changed && <span className="changed-pill">Updated</span>}
            <Flags flags={r.transition.flags} max={2} />
          </>
        ) : (
          <span className="muted">Opener</span>
        )}
      </td>
      <td className="row-actions">
        <div className="row-actions-inner">
        <button type="button" className={`btn-icon ${r.slot.locked ? 'on' : ''}`} aria-pressed={r.slot.locked} onClick={onLock} title={r.slot.locked ? 'Unlock' : 'Lock this position'} aria-label={r.slot.locked ? `Unlock ${t.title}` : `Lock ${t.title} in position`}>
          <LockIcon open={!r.slot.locked} />
        </button>
        {r.slot.locked && (
          <select className="role" aria-label="Locked role" value={r.slot.role ?? 'pinned'} onChange={(e) => onRole(e.target.value as SetSlot['role'])}>
            <option value="opener">Opener</option>
            <option value="peak">Peak</option>
            <option value="closer">Closer</option>
            <option value="pinned">Pinned</option>
          </select>
        )}
        <button type="button" className="btn-icon" onClick={onReplace} aria-label={`Replace ${t.title}`} title="Replace">
          <SwapIcon />
        </button>
        <button type="button" className="btn-icon" onClick={onRemove} aria-label={`Remove ${t.title} from the set`} title="Remove">
          ✕
        </button>
        </div>
      </td>
    </tr>
  );
}

/** Two opposing arrows: swap this track for another. Follows the text colour. */
function SwapIcon({ size = 15 }: { size?: number }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2.5 5h10M10 2.5 12.5 5 10 7.5M13.5 11h-10M6 8.5 3.5 11 6 13.5" />
    </svg>
  );
}

function ReplaceModal({ index, slots, pool, config, onPick, onClose }: { index: number; slots: SetSlot[]; pool: Track[]; config: SetConfig; onPick: (id: string) => void; onClose: () => void }) {
  const { byId, settings } = useApp();
  const opts = useMemo(() => replacementOptions(index, slots, pool, config, settings.mixPrefs, 8), [index, slots, pool, config, settings.mixPrefs]);
  const cur = byId.get(slots[index].trackId);
  const prev = index > 0 ? byId.get(slots[index - 1].trackId) : undefined;
  const next = index < slots.length - 1 ? byId.get(slots[index + 1].trackId) : undefined;
  return (
    <Modal title={`Replace #${index + 1}${cur ? `: ${cur.title}` : ''}`} onClose={onClose} wide>
      <p className="muted">
        Options that fit {prev ? `“${prev.title}” (${prev.camelot ?? '?'}, ${prev.bpm ?? '?'} BPM)` : 'the start'} and {next ? `“${next.title}” (${next.camelot ?? '?'}, ${next.bpm ?? '?'} BPM)` : 'the end'}.
      </p>
      {opts.length === 0 ? (
        <EmptyState title="No unused tracks left">Every track in the pool is already in the set. Widen the pool to get options.</EmptyState>
      ) : (
        <ul className="replace-list">
          {opts.map((o) => (
            <li key={o.track.id}>
              <button type="button" className="replace-opt" onClick={() => onPick(o.track.id)}>
                <Art track={o.track} size={44} />
                <span className="ro-name">
                  <strong>{o.track.title}</strong>
                  <span className="muted">{o.track.artist}</span>
                </span>
                <span className="ro-fit">
                  {o.inTransition && (
                    <span>
                      In: <KeyMatchTag m={o.inTransition.key} compact /> {o.inTransition.reason.split(', ').slice(1, 2).join('')}
                    </span>
                  )}
                  {o.outTransition && (
                    <span>
                      Out: <KeyMatchTag m={o.outTransition.key} compact />
                    </span>
                  )}
                </span>
                <span className="ro-energy">
                  <EnergyMeter energy={o.track.energy} />
                </span>
                <span className="ro-score">{Math.round(o.score * 100)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

function PoolModal({ tracks, crates, initial, onClose, onSave }: { tracks: Track[]; crates: string[]; initial: string[]; onClose: () => void; onSave: (ids: string[]) => void }) {
  const { fmtKey } = useApp();
  const [sel, setSel] = useState(new Set(initial));
  const [q, setQ] = useState('');
  const [crate, setCrate] = useState('');
  const visible = tracks.filter((t) => (!crate || t.crates.includes(crate)) && `${t.artist} ${t.title} ${t.genre}`.toLowerCase().includes(q.toLowerCase()));
  const toggle = (id: string) => {
    const n = new Set(sel);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    setSel(n);
  };
  return (
    <Modal title="Pick tracks for this set" onClose={onClose} wide>
      <div className="pool-tools">
        <input type="search" placeholder="Filter by artist, title or genre…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter tracks" />
        <select value={crate} onChange={(e) => setCrate(e.target.value)} aria-label="Filter by crate">
          <option value="">All crates</option>
          {crates.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
        <button type="button" className="btn btn-small" onClick={() => setSel(new Set([...sel, ...visible.map((t) => t.id)]))}>
          Select shown
        </button>
        <button type="button" className="btn btn-small" onClick={() => setSel(new Set([...sel].filter((id) => !visible.some((t) => t.id === id))))}>
          Clear shown
        </button>
      </div>
      <ul className="pool-list">
        {visible.map((t) => (
          <li key={t.id}>
            <label className="check pool-item">
              <input type="checkbox" checked={sel.has(t.id)} onChange={() => toggle(t.id)} />
              <Art track={t} size={32} />
              <span className="pool-name">
                <strong>{t.title}</strong> <span className="muted">{t.artist}</span>
              </span>
              <span className="pool-meta">
                <span>{t.bpm ?? '—'}</span>
                <span>{t.camelot ? fmtKey(t.camelot) : '—'}</span>
                <span>E{t.energy ?? '?'}</span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      <footer className="modal-foot">
        <span>{sel.size} selected</span>
        <button type="button" className="btn btn-primary" onClick={() => onSave([...sel])} disabled={!sel.size}>
          Use {sel.size} tracks
        </button>
      </footer>
    </Modal>
  );
}
