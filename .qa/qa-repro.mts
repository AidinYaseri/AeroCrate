import assert from 'node:assert/strict';
import express from 'express';
import { Store } from '../server/store.ts';
import { createApi } from '../server/app.ts';
import { DEFAULT_SET_CONFIG, evaluateSet } from '../shared/setbuilder.ts';

const store = new Store(':memory:');
const added = store.addTracks([
  { id: 'qa-deleted', artist: 'QA', title: 'Deleted opener' },
  { id: 'qa-remaining', artist: 'QA', title: 'Remaining track' },
], 'manual').added;
const slots = added.map(t => ({ trackId: t.id, locked: false }));
store.deleteTrack('qa-deleted');
const byId = new Map(store.listTracks().map(t => [t.id, t]));
const row = evaluateSet(slots, byId, DEFAULT_SET_CONFIG).rows[0];
console.log(JSON.stringify({ case: 'deleted-set-slot', visibleTrack: row.track.id, displayedIndex: row.index, handlerTargetsTrack: slots[row.index].trackId, passes: row.track.id === slots[row.index].trackId }));

const server = express().use('/api', createApi(store)).listen(0, '127.0.0.1');
await new Promise<void>(resolve => server.once('listening', resolve));
const port = (server.address() as { port: number }).port;
try {
  const before = store.getTrack('qa-remaining');
  assert.equal(before?.bpm, null);
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/tracks`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ artist: 'QA', title: 'Remaining track', bpm: 124 }),
      signal: AbortSignal.timeout(1500),
    });
    console.log(JSON.stringify({ case: 'manual-duplicate-with-new-bpm', status: response.status, body: await response.text(), persistedBpm: store.getTrack('qa-remaining')?.bpm }));
  } catch (error) {
    console.log(JSON.stringify({ case: 'manual-duplicate-with-new-bpm', error: (error as Error).name, persistedBpm: store.getTrack('qa-remaining')?.bpm, passes: false }));
  }
} finally {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  store.close();
}
