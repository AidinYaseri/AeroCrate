/**
 * Aero Crate for Windows: the Electron main process.
 * Starts the local server (API + UI + SQLite) inside the app and shows it in a native window.
 * Data lives in %APPDATA%\Aero Crate\aero-crate.db, so it survives updates and reinstalls.
 */
import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from 'electron';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { startServer, type Running } from '../server/start';

const PORT = Number(process.env.AERO_PORT) || 4870; // matches the Spotify redirect URI http://127.0.0.1:4870/api/spotify/callback
/** Height of the app's own title bar; Windows draws its minimize / maximize / close buttons inside it. */
const TITLEBAR_HEIGHT = 52;

// For testing a second copy side by side: separate data folder (and single-instance lock)
if (process.env.AERO_USER_DATA) app.setPath('userData', process.env.AERO_USER_DATA);

let running: Running | null = null;
let win: BrowserWindow | null = null;

app.setAppUserModelId('com.aerocrate.app');

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  app.whenReady().then(boot);
}

/** Sites the window may open itself: the app, and Spotify's login (incl. its "continue with" providers). */
function allowedInWindow(url: string): boolean {
  try {
    const u = new URL(url);
    if ((u.hostname === 'localhost' || u.hostname === '127.0.0.1') && Number(u.port) === running?.port) return true;
    return /(^|\.)spotify\.com$|^accounts\.google\.com$|(^|\.)facebook\.com$|^appleid\.apple\.com$/.test(u.hostname);
  } catch {
    return false;
  }
}

async function boot() {
  Menu.setApplicationMenu(null);
  ipcMain.handle('aero:open-data-folder', () => shell.openPath(app.getPath('userData')));
  ipcMain.handle('aero:info', () => ({ version: app.getVersion(), dataFolder: app.getPath('userData') }));
  const dbFile = join(app.getPath('userData'), 'aero-crate.db');
  const staticDir = join(app.getAppPath(), 'dist');
  try {
    running = await startServer({ dbFile, staticDir, port: PORT, portFallbacks: 10 });
  } catch (e) {
    dialog.showErrorBox('Aero Crate couldn’t start', `${(e as Error).message}\n\nDatabase: ${dbFile}`);
    app.quit();
    return;
  }
  if (running.port !== PORT) {
    void dialog.showMessageBox({
      type: 'warning',
      title: 'Aero Crate',
      message: `Port ${PORT} is busy, so Aero Crate is using port ${running.port}.`,
      detail: 'Everything works, but Spotify login needs the Redirect URI shown in Library → Add music → Spotify. Close the other program using port 4870 to go back to the usual one.',
    });
  }
  createWindow();
}

function createWindow() {
  const icon = join(app.getAppPath(), 'build', 'icon.png');
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    title: 'Aero Crate',
    backgroundColor: '#000000',
    icon: existsSync(icon) ? icon : undefined,
    show: false,
    autoHideMenuBar: true,
    // No Windows title bar: the app's own bar is the title bar (like Spotify). Windows still draws the
    // native caption buttons over its right edge, so snap layouts, double-click to maximise and
    // drag-to-edge all keep working.
    titleBarStyle: 'hidden',
    // 1px shorter than the bar so its green bottom line runs under the buttons too
    titleBarOverlay: { color: '#0a0b0b', symbolColor: '#c8d3cc', height: TITLEBAR_HEIGHT - 1 },
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, preload: join(app.getAppPath(), 'dist-electron', 'preload.cjs') },
  });
  win.once('ready-to-show', () => {
    win?.maximize();
    win?.show();
  });
  win.on('closed', () => (win = null));

  // Links that open a new tab (Spotify/Last.fm/Apple pages) go to the normal browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  // In-window navigation: only the app itself and the Spotify login flow
  win.webContents.on('will-navigate', (e, url) => {
    if (allowedInWindow(url)) return;
    e.preventDefault();
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
  });
  win.webContents.on('will-redirect', (e, url) => {
    if (!allowedInWindow(url)) e.preventDefault();
  });
  // F5 reload, F12 developer tools, Ctrl +/- zoom
  win.webContents.on('before-input-event', (_e, input) => {
    if (input.type !== 'keyDown' || !win) return;
    if (input.key === 'F5') win.webContents.reload();
    if (input.key === 'F12') win.webContents.toggleDevTools();
  });

  void win.loadURL(`${running!.url}/#home`);
}

app.on('window-all-closed', () => {
  const r = running;
  running = null;
  void (r?.close() ?? Promise.resolve()).finally(() => app.exit(0));
});
