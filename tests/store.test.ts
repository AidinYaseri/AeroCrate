import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import express from 'express';
import { afterAll, describe, expect, it } from 'vitest';
import { createApi } from '../server/app';
import { Store } from '../server/store';
import { csvToTracks } from '../shared/importers';
import { DEFAULT_SET_CONFIG } from '../shared/setbuilder';

const dir = mkdtempSync(join(tmpdir(), 'aero-crate-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('SQLite persistence', () => {
  it('keeps imported tracks, vibe and energy edits after a restart', () => {
    const file = join(dir, 'persist.db');
    const csv = readFileSync(resolve(import.meta.dirname, '../public/example-library.csv'), 'utf8');
    let store = new Store(file);
    const { rows } = csvToTracks(csv);
    const { added } = store.addTracks(rows, 'csv');
    expect(added.length).toBeGreaterThan(5);
    const t = added[0];
    store.updateTrack(t.id, { energy: 9, tags: { ...t.tags, mood: ['peak-time', 'euphoric'] } });
    store.saveSet({ name: 'Friday', config: DEFAULT_SET_CONFIG, slots: [{ trackId: t.id, locked: true, role: 'opener' }] });
    store.saveSettings({ providerEnabled: true });
    store.close();

    store = new Store(file); // "restart"
    const again = store.getTrack(t.id)!;
    expect(again.energy).toBe(9);
    expect(again.prov.energy).toBe('user');
    expect(again.tags.mood).toEqual(['peak-time', 'euphoric']);
    expect(store.listSets()[0].slots[0]).toMatchObject({ trackId: t.id, locked: true, role: 'opener' });
    expect(store.getSettings().providerEnabled).toBe(true);
    // duplicates are skipped on re-import
    expect(store.addTracks(rows, 'csv').skipped).toBe(rows.length);
    store.close();
  });

  it('keeps the wishlist separate from owned tracks', () => {
    const store = new Store(join(dir, 'wish.db'));
    store.addWishlist({ artist: 'A', title: 'B', version: '', genre: 'House', durationSec: 300, artworkUrl: '', source: 'Apple iTunes Search', url: 'https://example.com/1', note: '' });
    expect(store.listWishlist()).toHaveLength(1);
    expect(store.listTracks()).toHaveLength(0);
    store.close();
  });
});

describe('HTTP API', () => {
  it('imports, edits and marks tracks played over HTTP', async () => {
    const store = new Store(join(dir, 'http.db'));
    const app = express().use('/api', createApi(store));
    const server = app.listen(0);
    const port = (server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}/api`;
    const j = (r: Response) => r.json();
    try {
      const imp = await fetch(`${base}/import/csv`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'artist,title,bpm,key\nX,Y,128,Am\n' }) }).then(j);
      expect(imp.added).toBe(1);
      const [t] = await fetch(`${base}/tracks`).then(j);
      expect(t.camelot).toBe('8A');
      const ed = await fetch(`${base}/tracks/${t.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ energy: 7 }) }).then(j);
      expect(ed.energy).toBe(7);
      await fetch(`${base}/tracks/played`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: [t.id], played: true }) });
      const [t2] = await fetch(`${base}/tracks`).then(j);
      expect(t2.played).toBe(true);
      const prov = await fetch(`${base}/provider/search?q=test`);
      expect(prov.status).toBe(403); // provider is off by default
    } finally {
      server.close();
      store.close();
    }
  });
});
