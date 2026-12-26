/**
 * What the preview shows, opened in the person's own browser. Whoever asks names no address: the page on show is taken from the view itself, when
 * the person first presses, and nothing a page or an agent wrote is taken for one (`externalAddress` in main/requests.ts lets no `http:` address
 * out; an `https:` one of this computer goes out like any other, unasked, as it did before this). A page may move itself to a port that is not the
 * session's, so the service is asked for the port each time; and what looks like this computer may be another one's port passed on, so the port is
 * tried here. Not known: whether what answers here is the server of there. An agent of another computer chooses the port it listens on.
 */
import { connect } from "node:net";
import type { Reply } from "../shared/bridge";
import { isLocal } from "../shared/local";
import type { PreviewOutside } from "../shared/preview";
import type { Client } from "./client";
import type { PreviewPage } from "./preview-host";
import { Refused } from "./tunnel";

const no = (code: string, message: string) => ({ ok: false as const, error: { code, message } });
const notHere = () => no("NOT_HERE", "这个服务不在这台电脑上，没法在你的浏览器里打开。");

const answers = (host: string, port: number) => new Promise<boolean>(done => {
  const socket = connect({ host, port, timeout: 1000 }), end = (there: boolean) => { socket.destroy(); done(there); };
  socket.once("connect", () => end(true)); socket.once("error", () => end(false)); socket.once("timeout", () => end(false));
});
/** On either of this computer's two addresses: a development server may listen on one alone. */
export const listensHere = async (port: number): Promise<boolean> => (await Promise.all([answers("127.0.0.1", port), answers("::1", port)])).includes(true);

/** `localhost` leads to both addresses. Joined as words: a path that starts with two slashes stays a path of this computer's. */
const addressOf = ({ secure, port, path }: PreviewPage): string => new URL(`${secure ? "https" : "http"}://localhost:${port}${path}`).href;

export function previewOpener(client: Client, open: (url: string) => Promise<void>) {
  /** By session: the page that was on show when the person pressed, while they are asked. */
  const pressed = new Map<string, PreviewPage>();
  return async (spaceId: string, sessionId: string, agreed: boolean): Promise<Reply<PreviewOutside>> => {
    const space = client.opened(spaceId), key = `${spaceId}:${sessionId}`, place = `preview-outside:${sessionId}`;
    if (!space) return no("SPACE_GONE", "这个项目已经不在打开状态。");
    if (!isLocal(space.info.origin)) return notHere();
    const page = agreed ? pressed.get(key) : client.preview?.page(spaceId, sessionId);
    pressed.delete(key);
    if (!page) return no("NO_PAGE", "这一页还没打开。");
    // Said once for each session, and remembered with what else is kept of the project on this computer.
    if (agreed) space.store.setPlace(place, "agreed");
    if (space.engine.link.view.state !== "online") return no("OFFLINE", "现在连不上服务。");
    try { (await space.engine.openTunnel(sessionId, page.port)).destroy(); }
    catch (error) { return no("NOT_GIVEN", error instanceof Refused ? error.message : `打不开 localhost:${page.port}：没有服务在听，或这个端口不是这个会话起的。`); }
    if (!await listensHere(page.port)) return notHere();
    if (!agreed && space.store.place(place) !== "agreed") { pressed.set(key, page); return { ok: true, value: "ask" }; }
    await open(addressOf(page));
    return { ok: true, value: "opened" };
  };
}
