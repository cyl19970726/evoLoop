import { app, BrowserWindow, powerMonitor, safeStorage, session as sessions } from "electron";
import { Client } from "./client";
import { serveRequests } from "./ipc";
import { declareScheme, servePages } from "./page";
import { Vault, type Cipher } from "./vault";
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
    const pages = sessions.fromPartition("pages"), service = sessions.fromPartition("service");
    pages.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
    pages.setPermissionCheckHandler(() => false);
    servePages(pages, rendererPath);
    const client = new Client({ dir, vault: new Vault(join(dir, "keys"), keychain), fetch: (url, init) => service.fetch(url, init) });
    serveRequests(client, openOutside);
    app.on("before-quit", () => { letWindowsClose(); client.stop(); });
    app.on("activate", () => { if (BrowserWindow.getAllWindows().length) show(); else createWindow(pages, preloadPath); });
    powerMonitor.on("resume", () => client.woke());
    void client.start();
    createWindow(pages, preloadPath);
  });
}
