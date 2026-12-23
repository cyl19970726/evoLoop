import { join } from "node:path";
import { BrowserWindow, shell, type Session } from "electron";
import { pageAddress } from "./page";
import { externalAddress } from "./requests";

/** A link that leaves the application opens in the person's own browser, or not at all. */
export async function openOutside(value: string): Promise<void> { const url = externalAddress(value); if (url) await shell.openExternal(url); }

let quitting = false;
export const letWindowsClose = (): void => { quitting = true; };

export function createWindow(session: Session, preload: string): BrowserWindow {
  const window = new BrowserWindow({
    width: 1440, height: 900, minWidth: 760, minHeight: 480, show: false,
    backgroundColor: "#111214", titleBarStyle: "hiddenInset", trafficLightPosition: { x: 16, y: 16 },
    // Left alone for an hour, a throttled page is moved out of memory and takes about 0.1 s of its own to draw again; this one a quarter of that. The page
    // then never learns that its window is closed, so what moves by itself is stopped from here, and new text comes once a second (main/chats.ts).
    webPreferences: { backgroundThrottling: false, session, preload, contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, webviewTag: false, spellcheck: false, navigateOnDragDrop: false },
  });
  const { webContents } = window;
  webContents.setWindowOpenHandler(({ url }) => { void openOutside(url); return { action: "deny" }; });
  // The page is one document and moves inside itself; anything that would load another one is a link to the outside.
  webContents.on("will-navigate", event => { event.preventDefault(); void openOutside(event.url); });
  webContents.on("will-attach-webview", event => event.preventDefault());
  // Closing only hides: coming back shows the page as it was. Quitting is what ends it.
  window.on("close", event => {
    if (quitting) return;
    event.preventDefault();
    if (window.isFullScreen()) { window.once("leave-full-screen", () => window.hide()); window.setFullScreen(false); } else window.hide();
  });
  const away = (value: boolean) => { if (!webContents.isDestroyed() && !webContents.isCrashed()) void webContents.executeJavaScript(`document.documentElement.toggleAttribute("data-away", ${value}), 0`).catch(() => undefined); };
  window.on("hide", () => away(true)); window.on("minimize", () => away(true));
  window.on("show", () => away(false)); window.on("restore", () => away(false));
  // The system may end a page's process, for memory for example. A new one draws from the copy on this computer; not in a tight circle, though.
  let lastLoss = 0;
  webContents.on("render-process-gone", (_event, { reason }) => {
    if (reason === "clean-exit" || window.isDestroyed()) return;
    const wait = Date.now() - lastLoss < 10_000 ? 5000 : 0;
    lastLoss = Date.now();
    setTimeout(() => { if (!window.isDestroyed()) webContents.reload(); }, wait);
  });
  window.once("ready-to-show", () => window.show());
  void window.loadURL(pageAddress);
  return window;
}
export const preloadPath = join(__dirname, "preload.cjs");
export const rendererPath = join(__dirname, "renderer");
