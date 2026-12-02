import { useEffect, useMemo, useRef, useState } from 'react';
import { jobs, useJobState, type JobName, type JobState, type LogLine } from '../jobs';
import type { AnalysisResult } from '../../shared/analysis';
import type { TrackInput } from '../../shared/normalize';
import type { Track } from '../../shared/types';
import { api } from '../api';
import { analyzeBytes, analyzeInWorker, decodeToMono, identifyFile, readTags, thumbnailFromPicture } from '../audio';
import { desktop } from '../desktop';
import { useApp } from '../state';

const AUDIO_RE = /\.(mp3|wav|wave|flac|m4a|aac|ogg|opus|aif|aiff)$/i;
const APPLE_GAP_MS = 3600; // stay under Apple's ~20 searches per minute
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function describe(r: AnalysisResult): string {
  return [r.bpm ? `${r.bpm} BPM` : 'no clear beat', r.camelot ? `${r.camelot} (${r.keyName})` : 'no clear key', r.energy ? `energy ${r.energy}` : ''].filter(Boolean).join(', ');
}

/** Adapter over the shared job store (jobs keep running when you switch screens). */
function useJob(name: JobName) {
  const st = useJobState(name);
  return {
    running: st.running,
    progress: st.progress,
    log: st.log,
    stop: {
      get current() {
        return jobs.stopped(name);
      },
      set current(v: boolean) {
        if (v) jobs.stop(name);
      },
    },
    start: (total: number) => jobs.start(name, total),
    push: (l: LogLine) => jobs.push(name, l),
    set: (p: JobState['progress']) => jobs.progress(name, p),
    finish: () => jobs.finish(name),
  };
}

function Progress({ job, minutesLeft }: { job: ReturnType<typeof useJob>; minutesLeft?: number }) {
  const { progress, running, log } = job;
  if (!running && !log.length) return null;
  const pct = progress.total ? Math.round((progress.done / progress.total) * 100) : 0;
  return (
    <div className="analysis-progress" aria-live="polite">
      <div className="analysis-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Progress">
        <span style={{ width: `${pct}%` }} />
      </div>
      <p>
        {running ? 'Working' : 'Finished'}: {progress.done} of {progress.total}, {progress.ok} done, {progress.skipped} skipped
        {running && minutesLeft ? `, about ${minutesLeft} min left` : ''}.{' '}
        {running && (
          <button type="button" className="link-btn" onClick={() => (job.stop.current = true)}>
            Stop
          </button>
        )}
      </p>
      <ul className="analysis-log">
        {log.map((l, i) => (
          <li key={i} className={`al-${l.tone}`}>
            <span aria-hidden>{l.tone === 'ok' ? '✓' : l.tone === 'warn' ? '!' : '✕'}</span> {l.text}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Add music → Audio files: read tags + cover art, add/match tracks, detect BPM/key/energy. */
export function AudioImport() {
  const { reload, toast } = useApp();
  const [detect, setDetect] = useState(true);
  const [overwrite, setOverwrite] = useState(false);
  const job = useJob('files');
  const fileRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);

  const run = async (list: FileList | null) => {
    const files = [...(list ?? [])].filter((f) => AUDIO_RE.test(f.name) || /^audio\//.test(f.type));
    if (!files.length) return toast('No MP3, FLAC or WAV files in that selection.', 'error');
    if (!job.start(files.length)) return toast('An audio import is already running.', 'error');
    let ok = 0;
    let skipped = 0;
    for (let i = 0; i < files.length && !job.stop.current; i++) {
      const f = files[i];
      try {
        const head = await f.slice(0, 3 * 1024 * 1024).arrayBuffer();
        const tags = readTags(head);
        const id = identifyFile(f.name, head);
        const [artworkUrl, decoded] = await Promise.all([thumbnailFromPicture(tags.picture), decodeToMono(await f.arrayBuffer())]);
        const row: TrackInput = {
          artist: id.artist,
          title: id.title || f.name.replace(AUDIO_RE, ''),
          version: id.version,
          bpm: tags.bpm ?? null,
          key: tags.key ?? '',
          genre: tags.genre ?? '',
          duration: Math.round(decoded.samples.length / decoded.sampleRate),
          artworkUrl,
          filePath: desktop?.pathForFile(f) ?? '',
        };
        const { results } = await api.importFiles([row]);
        const res = results[0];
        let note = res.status === 'added' ? 'added' : res.status === 'updated' ? 'matched, updated its missing details or file location' : 'already in library';
        if (detect) {
          const a = await analyzeInWorker(decoded.samples, decoded.sampleRate);
          await api.saveAnalysis(res.id, { bpm: a.bpm, camelot: a.camelot, energy: a.energy, overwrite });
          note += `; detected ${describe(a)}`;
          if (tags.bpm || tags.key) note += overwrite ? '' : ' (tagged BPM/key kept)';
        }
        ok++;
        job.push({ text: `${row.artist ? `${row.artist} – ` : ''}${row.title}: ${note}`, tone: 'ok' });
      } catch (e) {
        skipped++;
        job.push({ text: `${f.name}: couldn’t read this file (${(e as Error).message || 'unsupported format'})`, tone: 'bad' });
      }
      job.set({ done: i + 1, total: files.length, ok, skipped });
      if ((i + 1) % 15 === 0) void reload();
    }
    await reload();
    job.finish();
    toast(`Imported ${ok} audio file${ok === 1 ? '' : 's'}`);
  };

  return (
    <section className="glass import-card feature-card" aria-labelledby="audio-import-title" data-tour="add-music">
      <h3 id="audio-import-title">
        <span className="card-icon" aria-hidden>
          ♪
        </span>
        Audio files
      </h3>
      <p>
        MP3, FLAC or WAV (also M4A). Reads artist, title, BPM, key, genre and cover art from the tags, then listens to the audio to detect BPM, key and energy.
        Files already in your library just get missing details filled in. Nothing is uploaded; the audio is read in this browser.
      </p>
      <div className="analysis-options">
        <label className="check">
          <input type="checkbox" checked={detect} onChange={(e) => setDetect(e.target.checked)} disabled={job.running} />
          <span>Detect BPM, key and energy</span>
        </label>
        <label className="check">
          <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} disabled={job.running || !detect} />
          <span>Replace BPM/key/energy that are already set</span>
        </label>
      </div>
      <input ref={fileRef} type="file" accept="audio/*,.mp3,.wav,.flac,.m4a,.aif,.aiff,.ogg" multiple className="sr-only" tabIndex={-1} onChange={(e) => void run(e.target.files).then(() => (e.target.value = ''))} />
      <input ref={folderRef} type="file" className="sr-only" tabIndex={-1} {...({ webkitdirectory: '', directory: '' } as Record<string, string>)} onChange={(e) => void run(e.target.files).then(() => (e.target.value = ''))} />
      <div className="import-actions">
        <button type="button" className="btn btn-primary" disabled={job.running} onClick={() => fileRef.current?.click()}>
          Choose audio files
        </button>
        <button type="button" className="btn" disabled={job.running} onClick={() => folderRef.current?.click()}>
          Choose a folder
        </button>
      </div>
      <Progress job={job} />
    </section>
  );
}

/** Add music → fill in missing BPM/key/energy from Apple's 30-second previews. */
export function PreviewAnalysis() {
  const { tracks, settings, reload, toast, go } = useApp();
  const [overwrite, setOverwrite] = useState(false);
  const job = useJob('previews');
  const needsData = useMemo(() => tracks.filter((t) => t.bpm === null || t.camelot === null), [tracks]);

  const save = (t: Track, r: AnalysisResult) => api.saveAnalysis(t.id, { bpm: r.bpm, camelot: r.camelot, energy: r.energy, overwrite });

  const run = async () => {
    const queue = needsData;
    if (!queue.length) return;
    if (!job.start(queue.length)) return toast('Preview analysis is already running.', 'error');
    let ok = 0;
    let skipped = 0;
    for (let i = 0; i < queue.length && !job.stop.current; i++) {
      const t = queue[i];
      const started = Date.now();
      try {
        const p = await api.findPreview(t.artist, t.title, t.version);
        const r = await analyzeBytes(await api.previewAudio(p.previewUrl));
        await save(t, r);
        ok++;
        job.push({ text: `${t.artist} – ${t.title}: ${describe(r)}${p.exactVersion || !t.version ? '' : ' (from a different version)'}`, tone: r.bpm && r.camelot ? 'ok' : 'warn' });
      } catch (e) {
        const status = (e as { status?: number }).status;
        if (status === 429) {
          job.push({ text: 'Apple’s search limit reached, waiting a minute…', tone: 'warn' });
          await sleep(60_000);
          i--;
          continue;
        }
        skipped++;
        job.push({ text: `${t.artist} – ${t.title}: ${(e as Error).message}`, tone: status === 404 ? 'warn' : 'bad' });
      }
      job.set({ done: i + 1, total: queue.length, ok, skipped });
      if ((i + 1) % 10 === 0) void reload();
      const wait = APPLE_GAP_MS - (Date.now() - started);
      if (wait > 0 && i + 1 < queue.length) await sleep(wait);
    }
    await reload();
    job.finish();
    toast(`Estimated ${ok} track${ok === 1 ? '' : 's'} from Apple previews`);
  };

  const minutesLeft = Math.ceil(((job.progress.total - job.progress.done) * APPLE_GAP_MS) / 60000);
  return (
    <section className="glass import-card" aria-labelledby="preview-title">
      <h3 id="preview-title">Fill in BPM and key from Apple previews</h3>
      <p>
        For tracks you don’t have as files, like Spotify imports. {needsData.length} track{needsData.length === 1 ? ' is' : 's are'} missing BPM or key. Uses
        30-second previews, so it’s less accurate than your own files. About 17 tracks a minute; keep this tab open.
      </p>
      {settings.providerEnabled ? (
        <>
          <label className="check">
            <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} disabled={job.running} />
            <span>Replace values that are already set</span>
          </label>
          <div className="import-actions">
            <button type="button" className="btn" disabled={job.running || !needsData.length} onClick={run}>
              Analyse {needsData.length} track{needsData.length === 1 ? '' : 's'}
            </button>
          </div>
        </>
      ) : (
        <p className="notice">
          Needs Apple iTunes Search.{' '}
          <button type="button" className="link-btn" onClick={() => go('library', { tab: 'settings' })}>
            Turn it on in Settings
          </button>
        </p>
      )}
      <Progress job={job} minutesLeft={minutesLeft} />
    </section>
  );
}

/** Add music → fill missing genre and mood tags from Last.fm's crowd tags. */
export function CrowdTagsFill() {
  const { tracks, reload, toast, go } = useApp();
  const [connected, setConnected] = useState<boolean | null>(null);
  const job = useJob('tags');
  useEffect(() => {
    api.crowdStatus().then((s) => setConnected(s.configured)).catch(() => setConnected(false));
  }, []);
  const needs = useMemo(() => tracks.filter((t) => !t.genre || !t.tags.mood.length), [tracks]);

  const run = async () => {
    const queue = needs;
    if (!queue.length) return;
    if (!job.start(queue.length)) return toast('Tag filling is already running.', 'error');
    let ok = 0;
    let skipped = 0;
    for (let i = 0; i < queue.length && !job.stop.current; i++) {
      const t = queue[i];
      try {
        const r = await api.crowdTags(t.id);
        if (r.changed) {
          ok++;
          job.push({ text: `${t.artist} – ${t.title}: ${[r.genre, ...r.moods].filter(Boolean).join(', ')} (from ${r.from} tags)`, tone: 'ok' });
        } else {
          skipped++;
          job.push({ text: `${t.artist} – ${t.title}: no usable tags on Last.fm`, tone: 'warn' });
        }
      } catch (e) {
        const status = (e as { status?: number }).status;
        if (status === 429) {
          job.push({ text: 'Last.fm asked us to slow down, waiting a minute…', tone: 'warn' });
          await sleep(60_000);
          i--;
          continue;
        }
        skipped++;
        job.push({ text: `${t.artist} – ${t.title}: ${(e as Error).message}`, tone: 'bad' });
      }
      job.set({ done: i + 1, total: queue.length, ok, skipped });
      if ((i + 1) % 20 === 0) void reload();
    }
    await reload();
    job.finish();
    toast(`Added genre or mood to ${ok} track${ok === 1 ? '' : 's'}`);
  };

  return (
    <section className="glass import-card" aria-labelledby="tags-title">
      <h3 id="tags-title">Genre and mood from Last.fm</h3>
      <p>
        Fills empty genres and mood tags from what Last.fm listeners tag each track (or the artist). Helps Discover and recommendations for imports that arrive
        without them, like Spotify. {needs.length} track{needs.length === 1 ? ' needs' : 's need'} it. Your own values are never replaced.
      </p>
      {connected ? (
        <div className="import-actions">
          <button type="button" className="btn" disabled={job.running || !needs.length} onClick={run}>
            Fill {needs.length} track{needs.length === 1 ? '' : 's'}
          </button>
        </div>
      ) : (
        <p className="notice">
          Needs a Last.fm API key.{' '}
          <button type="button" className="link-btn" onClick={() => go('library', { tab: 'settings' })}>
            Connect it in Settings
          </button>
        </p>
      )}
      <Progress job={job} />
    </section>
  );
}
