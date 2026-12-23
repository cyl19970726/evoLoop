import { join } from "node:path";
import { BrowserWindow, shell, type Session } from "electron";
import { pageAddress } from "./page";
import { externalAddress } from "./requests";

/** A link that leaves the application opens in the person's own browser, or not at all. */
export async function openOutside(value: string): Promise<void> { const url = externalAddress(value); if (url) await shell.openExternal(url); }

export function createWindow(session: Session, preload: string): BrowserWindow {
  const window = new BrowserWindow({
    width: 1440, height: 900, minWidth: 760, minHeight: 480, show: false,
    backgroundColor: "#111214", titleBarStyle: "hiddenInset", trafficLightPosition: { x: 16, y: 16 },
    webPreferences: { session, preload, contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, webviewTag: false, spellcheck: false, navigateOnDragDrop: false },
  });
  const { webContents } = window;
  webContents.setWindowOpenHandler(({ url }) => { void openOutside(url); return { action: "deny" }; });
  // The page is one document and moves inside itself; anything that would load another one is a link to the outside.
  webContents.on("will-navigate", event => { event.preventDefault(); void openOutside(event.url); });
  webContents.on("will-attach-webview", event => event.preventDefault());
  window.once("ready-to-show", () => window.show());
  void window.loadURL(pageAddress);
  return window;
}
export const preloadPath = join(__dirname, "preload.cjs");
export const rendererPath = join(__dirname, "renderer");
