/**
 * Long-running jobs (audio import, preview analysis) live outside React components, so they keep
 * running and keep their progress when you switch screens, and a job can't be started twice.
 */
import { useSyncExternalStore } from 'react';

export interface LogLine {
  text: string;
  tone: 'ok' | 'warn' | 'bad';
}

export interface JobState {
  running: boolean;
  progress: { done: number; total: number; ok: number; skipped: number };
  log: LogLine[];
}

export type JobName = 'files' | 'previews' | 'tags';

const initial = (): JobState => ({ running: false, progress: { done: 0, total: 0, ok: 0, skipped: 0 }, log: [] });
const states: Record<JobName, JobState> = { files: initial(), previews: initial(), tags: initial() };
const stops: Record<JobName, { current: boolean }> = { files: { current: false }, previews: { current: false }, tags: { current: false } };
const listeners = new Set<() => void>();

function set(name: JobName, patch: Partial<JobState>) {
  states[name] = { ...states[name], ...patch };
  for (const l of listeners) l();
}

export const jobs = {
  get: (name: JobName) => states[name],
  anyRunning: () => Object.values(states).some((s) => s.running),
  start(name: JobName, total: number): boolean {
    if (states[name].running) return false;
    stops[name].current = false;
    set(name, { running: true, log: [], progress: { done: 0, total, ok: 0, skipped: 0 } });
    return true;
  },
  push(name: JobName, line: LogLine) {
    set(name, { log: [line, ...states[name].log].slice(0, 80) });
  },
  progress(name: JobName, p: JobState['progress']) {
    set(name, { progress: p });
  },
  finish(name: JobName) {
    set(name, { running: false });
  },
  stop(name: JobName) {
    stops[name].current = true;
  },
  stopped: (name: JobName) => stops[name].current,
};

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function useJobState(name: JobName): JobState {
  return useSyncExternalStore(subscribe, () => states[name]);
}

export function useAnyJobRunning(): boolean {
  return useSyncExternalStore(subscribe, () => jobs.anyRunning());
}
