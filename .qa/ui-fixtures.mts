import { Store } from '../server/store.ts';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SET_CONFIG } from '../shared/setbuilder.ts';

const store = new Store(fileURLToPath(new URL('./ui-verifier.db', import.meta.url)));
try {
  store.addTracks([
    { id: 'ui-art', artist: 'UI Review', title: 'Embedded Cover', version: 'Original Mix', isRemix: true, bpm: 124, key: '8A', energy: 6, duration: 240, artworkUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=' },
    { id: 'ui-vanish', artist: 'UI Review', title: 'Delete First', bpm: 123, key: '8A', energy: 5, duration: 240 },
    { id: 'ui-closer', artist: 'UI Review', title: 'Remaining Closer', bpm: 125, key: '9A', energy: 7, duration: 300 },
  ], 'manual');
  store.saveSet({ id: 'ui-regression', name: 'UI regression set', config: { ...DEFAULT_SET_CONFIG, name: 'UI regression set' }, slots: ['ui-vanish', 'ui-art', 'ui-closer'].map(trackId => ({ trackId, locked: false })) });
  console.log('Prepared UI-only fixtures and saved set in .qa/ui-verifier.db');
} finally {
  store.close();
}
