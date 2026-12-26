import { ipcMain, type IpcMainInvokeEvent, type WebContents, type WebFrameMain } from "electron";
import { channels } from "../shared/channels";
import type { Client } from "./client";
import { pageOrigin } from "./page";
import { parseTopic, requestHandler, type Computer } from "./requests";

const maxSubscriptions = 500;

/** Only our own page, in the top frame of a window, may talk to the main process. */
const ours = (frame: WebFrameMain | null, contents: WebContents): boolean => !!frame && frame === contents.mainFrame && frame.origin === pageOrigin;

export function serveRequests(client: Client, openExternal: (url: string) => Promise<void>, openPreview: (url: string) => Promise<void>, computer: Computer): void {
  const handle = requestHandler(client, openExternal, openPreview, computer);
  const refused = { ok: false, error: { code: "INVALID_REQUEST", message: "页面发来的请求不对。" } };
  const watching = new Map<number, Map<string, () => void>>();
  const leaveAll = (id: number) => { for (const leave of watching.get(id)?.values() ?? []) leave(); watching.delete(id); };

  ipcMain.handle(channels.request, (event: IpcMainInvokeEvent, name: unknown, input: unknown) => ours(event.senderFrame, event.sender) ? handle(name, input) : refused);
  ipcMain.on(channels.subscribe, (event, id: unknown, value: unknown) => {
    const { sender } = event, topic = parseTopic(value);
    if (!ours(event.senderFrame, sender) || typeof id !== "string" || id.length > 64 || !topic) return;
    let mine = watching.get(sender.id);
    if (!mine) {
      watching.set(sender.id, mine = new Map());
      sender.once("destroyed", () => leaveAll(sender.id));
      // A reloaded page starts with nothing subscribed.
      sender.on("did-start-navigation", details => { if (details.isMainFrame && !details.isSameDocument) leaveAll(sender.id); });
    }
    if (mine.has(id) || mine.size >= maxSubscriptions) return;
    mine.set(id, client.watch(topic, message => { if (!sender.isDestroyed()) sender.send(channels.push, id, message); }));
  });
  ipcMain.on(channels.unsubscribe, (event, id: unknown) => {
    if (!ours(event.senderFrame, event.sender) || typeof id !== "string") return;
    const mine = watching.get(event.sender.id);
    mine?.get(id)?.(); mine?.delete(id);
  });
}
