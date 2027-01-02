import { contextBridge, ipcRenderer } from "electron";
import type { DesktopBridge } from "../shared/bridge";
import { channels } from "../shared/channels";

/** Runs in the sandbox beside the page. It never gives the page Electron, a channel name or an event object. */
const listeners = new Map<string, (message: unknown) => void>();
let next = 0;
ipcRenderer.on(channels.push, (_event, id: string, message: unknown) => listeners.get(id)?.(message));

const bridge: DesktopBridge = {
  request: (name, input) => ipcRenderer.invoke(channels.request, name, input),
  onSearch: open => {
    const pressed = (_event: Electron.IpcRendererEvent, previewFocus?: number) => open(previewFocus);
    ipcRenderer.on(channels.search, pressed);
    return () => { ipcRenderer.removeListener(channels.search, pressed); };
  },
  subscribe: (topic, onMessage) => {
    const id = `s${next += 1}`;
    listeners.set(id, onMessage as (message: unknown) => void);
    ipcRenderer.send(channels.subscribe, id, topic);
    return () => { if (listeners.delete(id)) ipcRenderer.send(channels.unsubscribe, id); };
  },
};
contextBridge.exposeInMainWorld("evoloop", bridge);
