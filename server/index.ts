/** Command-line entry: `npm run dev` (with hot reload) or `npm start` (built UI). */
import { resolve } from 'node:path';
import { startServer } from './start';

const root = resolve(import.meta.dirname, '..');
const dev = process.argv.includes('--dev');
const port = Number(process.env.PORT ?? 4870);
const dbFile = process.env.AERO_DB ?? resolve(root, 'data', 'aero-crate.db');

let devMiddleware;
if (dev) {
  const { createServer } = await import('vite');
  const vite = await createServer({ root, server: { middlewareMode: true }, appType: 'spa' });
  devMiddleware = vite.middlewares;
}

try {
  const running = await startServer({ dbFile, port, devMiddleware, staticDir: dev ? undefined : resolve(root, 'dist'), seedDemo: process.env.AERO_DEMO === '1' });
  console.log(`Aero Crate running at ${running.url}  (database: ${dbFile})`);
  const shutdown = () => void running.close().then(() => process.exit(0));
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
