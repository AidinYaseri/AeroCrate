/**
 * Small, safe bridge between the page and the desktop app (sandboxed preload).
 * Exposes only: the real path of a file you picked, opening the data folder, and the app version.
 */
import { contextBridge, ipcRenderer, webUtils } from 'electron';

contextBridge.exposeInMainWorld('aero', {
  isDesktop: true,
  /** Full path of a File chosen in a file picker (so the app can play it later). */
  pathForFile: (file: File): string => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
  openDataFolder: (): Promise<string> => ipcRenderer.invoke('aero:open-data-folder'),
  info: (): Promise<{ version: string; dataFolder: string }> => ipcRenderer.invoke('aero:info'),
});
