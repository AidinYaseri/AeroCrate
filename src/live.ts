/**
 * Live link on the client: polls /api/live/status while it's switched on and shares the result
 * with every screen (title bar pill, Play Next, Settings).
 */
import { useSyncExternalStore } from 'react';
import type { LiveSettings, LiveStatus } from '../shared/live';
import { api } from './api';

let status: LiveStatus | null = null;
let timer = 0;
let inflight = false;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

function schedule(ms: number) {
  window.clearTimeout(timer);
  timer = window.setTimeout(refresh, ms);
}

async function refresh() {
  if (inflight) return;
  inflight = true;
  try {
    status = await api.liveStatus();
    emit();
  } catch {
    /* server busy or restarting: keep the last status */
  } finally {
    inflight = false;
    // Fast while following a DJ app, slow when it's switched off (to notice a change from another window)
    schedule(status?.settings.enabled ? 1500 : 15000);
  }
}

export const live = {
  get: () => status,
  refresh,
  async save(patch: Partial<LiveSettings>) {
    status = await api.liveSettings(patch);
    emit();
    schedule(1500);
    return status;
  },
  set(next: LiveStatus) {
    status = next;
    emit();
  },
};

export function useLive(): LiveStatus | null {
  return useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      if (subs.size === 1 && !timer) void refresh();
      return () => subs.delete(cb);
    },
    () => status,
  );
}

/** Following a DJ app right now (switched on, found, and in a session). */
export const isFollowing = (s: LiveStatus | null) => !!s?.settings.enabled && !!s.app && s.active;
