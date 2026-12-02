/** Bridge to the Windows desktop app (undefined in a normal browser). */
export interface DesktopBridge {
  isDesktop: true;
  pathForFile: (file: File) => string;
  openDataFolder: () => Promise<string>;
  info: () => Promise<{ version: string; dataFolder: string }>;
}

export const desktop: DesktopBridge | undefined = (globalThis as unknown as { aero?: DesktopBridge }).aero;
