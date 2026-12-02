import express from 'express';
import { createServer } from 'vite';
import { createApi } from '../server/app.ts';
import { Store } from '../server/store.ts';

// Only test data: deterministic catalog responses, with no provider requests.
const store = new Store(':memory:');
store.loadDemo();
store.saveSettings({ providerEnabled: true });
const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'spa' });
const app = express();
app.get('/api/provider/search', (req, res) => {
  const q = String(req.query.q ?? '');
  console.log(`Catalog fixture requested: ${q}`);
  setTimeout(() => res.json({ source: 'UI catalog fixture', results: [{ externalId: q, source: 'UI catalog fixture', artist: 'UI Review', title: `Result ${q}`, version: '', genre: 'House', durationSec: 240, url: `https://example.com/test/${encodeURIComponent(q)}` }] }), q === 'slow' ? 6000 : 50);
});
app.use('/api', createApi(store, 4984));
app.use(vite.middlewares);
const server = app.listen(4984, '127.0.0.1', () => console.log('UI catalog fixture at http://127.0.0.1:4984'));
process.on('SIGINT', () => { server.closeAllConnections(); server.close(); void vite.close(); store.close(); process.exit(0); });
