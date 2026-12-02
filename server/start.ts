/**
 * Starts the local Aero Crate server (API + built UI). Used by the Windows desktop app
 * (electron/main.ts) and by the `npm start` / `npm run dev` command-line entry (server/index.ts).
 */
import express from 'express';
import { existsSync } from 'node:fs';
import type { Server } from 'node:http';
import { join } from 'node:path';
import { createApi } from './app';
import { LiveLink } from './live';
import { Store } from './store';

export interface StartOptions {
  dbFile: string;
  /** Folder with the built UI (index.html). Ignored when `vite` middleware is given. */
  staticDir?: string;
  /** Preferred port; the next free ones are tried if it's busy. */
  port: number;
  /** Extra ports to try if `port` is taken (0 = none). */
  portFallbacks?: number;
  /** Dev mode: Vite middleware handler serving the UI with hot reload. */
  devMiddleware?: express.RequestHandler;
  /** Load the fictional sample library on first run (off for releases). */
  seedDemo?: boolean;
}

export interface Running {
  port: number;
  url: string;
  store: Store;
  close: () => Promise<void>;
}

function listen(app: express.Express, port: number): Promise<Server> {
  return new Promise((resolveP, reject) => {
    const server = app.listen(port, '127.0.0.1');
    server.once('listening', () => resolveP(server));
    server.once('error', reject);
  });
}

export async function startServer(opts: StartOptions): Promise<Running> {
  const store = new Store(opts.dbFile);
  if (opts.seedDemo && !store.getFlag('seeded')) {
    store.loadDemo();
    store.setFlag('seeded');
  }

  const live = new LiveLink(store);
  let lastError: unknown;
  for (let i = 0; i <= (opts.portFallbacks ?? 0); i++) {
    const port = opts.port + i;
    const app = express();
    app.use('/api', createApi(store, port, live));
    if (opts.devMiddleware) app.use(opts.devMiddleware);
    else if (opts.staticDir) {
      if (!existsSync(join(opts.staticDir, 'index.html'))) throw new Error(`No built UI in ${opts.staticDir}. Run "npm run build" first.`);
      app.use(express.static(opts.staticDir));
      const index = join(opts.staticDir, 'index.html');
      app.get('/{*splat}', (_req, res) => res.sendFile(index));
    }
    try {
      const server = await listen(app, port);
      return {
        port,
        url: `http://localhost:${port}`,
        store,
        // Close promptly even if a browser keeps a connection open, and never hang shutdown.
        close: () =>
          new Promise<void>((done) => {
            let finished = false;
            const finish = () => {
              if (finished) return;
              finished = true;
              live.stop();
              try {
                store.close();
              } catch {
                /* already closed */
              }
              done();
            };
            server.close(finish);
            server.closeAllConnections();
            setTimeout(finish, 2000);
          }),
      };
    } catch (e) {
      lastError = e;
      if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE') break;
    }
  }
  live.stop();
  store.close();
  throw lastError;
}
