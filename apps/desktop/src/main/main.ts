import { app, BrowserWindow, clipboard, ClipboardItem, Menu, nativeTheme, net, powerMonitor, safeStorage, session as sessions, shell } from "electron";
import { Client } from "./client";
import { Previews } from "./preview";
import { Webdocs } from "./webdoc";
import { serveRequests } from "./ipc";
import { declareScheme, servePages } from "./page";
import { Vault, type Cipher } from "./vault";
import { menu } from "./menu";
import { keptLook } from "./look";
import { createWindow, letWindowsClose, openOutside, preloadPath, rendererPath } from "./window";
import { join } from "node:path";

// The name is also the data directory and the keychain entry. The older Mac client is "evoLoop" (app.evoloop.mac); this one never shares them.
app.setName("evoLoop Desktop");
declareScheme();
app.enableSandbox();

const keychain: Cipher = {
  available: () => safeStorage.isAsyncEncryptionAvailable(),
  encrypt: text => safeStorage.encryptStringAsync(text),
  decrypt: async data => (await safeStorage.decryptStringAsync(data)).result,
};

if (!app.requestSingleInstanceLock()) app.quit();
else {
  const show = () => { const [window] = BrowserWindow.getAllWindows(); if (window) { if (window.isMinimized()) window.restore(); window.show(); window.focus(); } };
  app.on("second-instance", show);
  app.on("window-all-closed", () => { /* A Mac application stays until it is quit. */ });
  void app.whenReady().then(async () => {
    const dir = join(app.getPath("userData"), "evoloop");
    // Pages and requests to the service use separate sessions, both in memory: no cookie or cache of either is written to disk.
    const pages = sessions.fromPartition("pages");
    pages.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
    pages.setPermissionCheckHandler(() => false);
    const look = keptLook(dir, () => nativeTheme.shouldUseDarkColors);
    const ground = () => { for (const window of BrowserWindow.getAllWindows()) window.setBackgroundColor(look.ground()); };
    nativeTheme.on("updated", ground);
    servePages(pages, rendererPath, look.written);
    // The window of our own page: the preview views lie on it.
    const previews = new Previews({ window: () => BrowserWindow.getAllWindows()[0] ?? null,
      tunnel: (spaceId, sessionId, port) => client.opened(spaceId)?.engine.openTunnel(sessionId, port) ?? Promise.reject(new Error("gone")) });
    const webdocs = new Webdocs({ window: () => BrowserWindow.getAllWindows()[0] ?? null });
    const client: Client = new Client({ dir, preview: previews, webdoc: webdocs, vault: new Vault(join(dir, "keys"), keychain),
      // Six connections to one address are the most a session makes. Each event stream has a session of its own, so it never keeps a read waiting.
      fetch: (url, init, lane) => sessions.fromPartition(lane ?? "service").fetch(url, init),
      network: () => net.isOnline(),
      onWaiting: total => { app.setBadgeCount(total); } });
    Menu.setApplicationMenu(menu(contents => previews.rememberSearchFocus(contents)));
    // The second is only for what the preview shows (main/preview-outside.ts), which is on this computer: `openOutside` opens no `http:` address.
    // The last is for pictures: the clipboard, and the folder a kept one is written into.
    serveRequests(client, openOutside, url => shell.openExternal(url), {
      copyPicture: png => clipboard.write([new ClipboardItem({ "image/png": new Blob([png as Uint8Array<ArrayBuffer>], { type: "image/png" }) })]),
      downloads: () => app.getPath("downloads"),
      reveal: path => shell.showItemInFolder(path),
      look: next => { look.keep(next); ground(); },
    });
    app.on("before-quit", () => { letWindowsClose(); previews.close(); webdocs.close(); client.stop(); });
    const open = () => {
      const window = createWindow(pages, preloadPath, look.ground()), seen = () => client.setVisible(window.isVisible() && !window.isMinimized());
      window.on("show", seen); window.on("hide", seen); window.on("minimize", seen); window.on("restore", seen);
      window.on("focus", () => client.lookedAt());
      // A page that starts over knows nothing of the views it had put up.
      window.webContents.on("did-start-navigation", details => { if (details.isMainFrame && !details.isSameDocument) { previews.hideAll(); webdocs.hideAll(); } });
      window.webContents.on("render-process-gone", () => { previews.hideAll(); webdocs.hideAll(); });
    };
    // A click on the Dock icon.
    app.on("activate", () => { if (BrowserWindow.getAllWindows().length) show(); else open(); });
    powerMonitor.on("resume", () => client.woke());
    void client.start();
    open();
  });
}
