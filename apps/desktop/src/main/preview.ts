/**
 * The preview views. Each session's is a page of its own, shut as every view of another's page is (main/shut-view.ts); no window opened, and no way
 * out but its proxy (main/preview-proxy.ts). It lies over our page, where the page says; what has to lie on top of it asks for a still picture first.
 */
import { BrowserWindow, WebContentsView, webContents, type Session, type WebContents } from "electron";
import type { Duplex } from "node:stream";
import { z } from "zod";
import { alreadyThere, byHand, FILES, filesHost, noPreview, ofFiles, stuckPage, type PickedElement, type PreviewRect, type PreviewState, type PreviewStill } from "../shared/preview";
import type { PreviewHost, PreviewPage } from "./preview-host";
import { toLoad, watchLoading, watchStart, watchTyping } from "./preview-page";
import { answersPage } from "./preview-probe";
import { isLocalName, startProxy, type PreviewProxy } from "./preview-proxy";
import { shutContents, shutPartition, shutPreferences, soon } from "./shut-view";

/** Views not on screen are kept, so that coming back finds the page as it was; only so many. */
const kept = 4;
/**
 * `window.print` does nothing to begin with. The page may still write over it or declare its own: a preview behaves as a browser does, and that
 * matters more than the dialog. A frame of another site is not reached by this, and can open it.
 */
const unprintable = 'Object.defineProperty(window, "print", { value: () => undefined, writable: true, configurable: true });';

interface Entry {
  spaceId: string; sessionId: string; state: PreviewState; listeners: Set<(state: PreviewState) => void>;
  made: Promise<{ view: WebContentsView; proxy: PreviewProxy }> | null;
  view: WebContentsView | null; proxy: PreviewProxy | null;
  /** Kept through every view of this session's: what the page stored, a sign-in among it, is there when it is made anew. */
  partition: Session | null;
  place: { rect: PreviewRect; width: number | null } | null;
  /** The port the pane last asked for. The page may move itself to another one of the session's, and is left there. */
  asked: number | null;
  /** Whether the page that came last came over https. */
  secure: boolean;
  /** Wanted on screen; each change of mind outdates what is still being made for the one before. */
  shown: boolean; turn: number;
  refusal: string | null; used: number; gone: boolean;
}

const local = (value: string): URL | null => {
  try { const url = new URL(value); return (url.protocol === "http:" || url.protocol === "https:") && isLocalName(url.hostname) ? url : null; } catch { return null; }
};
const outside = (value: string): string | null => {
  try { const url = new URL(value); return url.protocol === "https:" || url.protocol === "http:" ? url.href.slice(0, 4000) : null; } catch { return null; }
};

const picked = z.object({ selector: z.string(), text: z.string(), rect: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }) });
/** Run in a world of its own beside the page's, on the node that was pointed at: what it is called, what it says, where it is. */
const describe = `function () {
  const element = this.nodeType === 1 ? this : this.parentElement;
  if (!element) return null;
  const name = node => {
    let text = node.localName;
    if (node.id) return text + "#" + node.id;
    for (const word of Array.from(node.classList).slice(0, 2)) text += "." + word;
    return text;
  };
  const chain = [];
  for (let node = element; node && node.localName !== "body" && node.localName !== "html" && chain.length < 3; node = node.parentElement) {
    chain.unshift(name(node));
    if (node.id) break;
  }
  const box = element.getBoundingClientRect();
  const words = element.innerText || element.getAttribute("aria-label") || element.getAttribute("alt") || element.getAttribute("placeholder") || "";
  return { selector: (chain.join(" > ") || element.localName).slice(0, 200), text: String(words).slice(0, 500), rect: { x: box.x, y: box.y, width: box.width, height: box.height } };
}`;

export class Previews implements PreviewHost {
  private readonly entries = new Map<string, Entry>();
  private count = 0;
  private nextSearchFocus = 0;
  private searchFocus: { id: number; view: WebContentsView; restore: boolean } | null = null;
  constructor(private readonly deps: { window(): BrowserWindow | null; tunnel(spaceId: string, sessionId: string, port: number): Promise<Duplex> }) {}

  private entry(spaceId: string, sessionId: string): Entry {
    const key = `${spaceId}:${sessionId}`;
    let entry = this.entries.get(key);
    if (!entry) this.entries.set(key, entry = { spaceId, sessionId, state: noPreview, listeners: new Set(), made: null, view: null, proxy: null, partition: null, place: null, asked: null, secure: false, shown: false, turn: 0, refusal: null, used: 0, gone: false });
    return entry;
  }
  private found(spaceId: string, sessionId: string): Entry | undefined { return this.entries.get(`${spaceId}:${sessionId}`); }
  private tell(entry: Entry, more: Partial<PreviewState>): void {
    entry.state = { ...entry.state, ...more };
    for (const listener of entry.listeners) listener(entry.state);
  }

  watch(spaceId: string, sessionId: string, listener: (state: PreviewState) => void): () => void {
    const entry = this.entry(spaceId, sessionId);
    entry.listeners.add(listener);
    listener(entry.state);
    return () => { entry.listeners.delete(listener); };
  }

  rememberSearchFocus(contents: WebContents): number | undefined {
    if (this.deps.window()?.webContents !== contents) return;
    const focused = webContents.getFocusedWebContents();
    const view = [...this.entries.values()].find(entry => entry.shown && entry.view?.webContents === focused)?.view;
    if (!view?.getVisible()) return;
    const id = ++this.nextSearchFocus;
    this.searchFocus = { id, view, restore: false };
    return id;
  }

  restoreSearchFocus(id: number): void {
    const saved = this.searchFocus;
    if (!saved || saved.id !== id) return;
    saved.restore = true;
    this.focusAfterSearch(saved.view);
  }

  private focusAfterSearch(view: WebContentsView): void {
    if (!this.searchFocus?.restore || this.searchFocus.view !== view || !view.getVisible()) return;
    this.searchFocus = null;
    if (this.deps.window()?.isFocused() && !view.webContents.isDestroyed()) view.webContents.focus();
  }

  show(spaceId: string, sessionId: string, { port, rect, width }: { port: number; rect: PreviewRect; width: number | null }): void {
    const entry = this.entry(spaceId, sessionId), turn = ++entry.turn;
    entry.place = { rect, width }; entry.shown = true; entry.used = Date.now();
    void this.make(entry).then(({ view }) => {
      if (entry.gone || entry.turn !== turn) return;
      this.put(entry);
      view.setVisible(true);
      this.focusAfterSearch(view);
      const path = toLoad(entry.asked, entry.state, port);
      if (path === null) entry.asked = port; else this.load(entry, port, path);
      this.trim();
    }).catch(() => this.tell(entry, { state: "failed", message: "预览没有开起来。" }));
  }
  hide(spaceId: string, sessionId: string): void {
    const entry = this.found(spaceId, sessionId);
    if (entry) this.away(entry);
  }
  private away(entry: Entry): void { entry.shown = false; entry.turn++; entry.view?.setVisible(false); }
  hideAll(): void { for (const entry of this.entries.values()) this.away(entry); }

  go(spaceId: string, sessionId: string, { port, path, keep }: { port: number; path: string; keep?: boolean }): void {
    const entry = this.entry(spaceId, sessionId);
    // Taken as asked for, or the next `show` would take the port for a new one and load its first page.
    if (keep && entry.view && alreadyThere(entry.state, port, path)) { entry.asked = port; return; }
    void this.make(entry).then(() => { if (!entry.gone) this.load(entry, port, path); }).catch(() => undefined);
  }
  probe(spaceId: string, sessionId: string, { port, path }: { port: number; path: string }): Promise<boolean> {
    return answersPage(() => this.deps.tunnel(spaceId, sessionId, port), port, path);
  }
  back(spaceId: string, sessionId: string): void {
    const history = this.found(spaceId, sessionId)?.view?.webContents.navigationHistory;
    // Not onto the empty page the view started with.
    if (history?.canGoBack() && local(history.getEntryAtIndex(history.getActiveIndex() - 1)?.url ?? "")) history.goBack();
  }
  reload(spaceId: string, sessionId: string, { itself }: { itself?: boolean } = {}): void {
    const entry = this.found(spaceId, sessionId);
    if (!entry || entry.state.port === null) return;
    // By itself only a page that is there and answers is read: one that hangs is ended for being read only when the person asks (below).
    if (itself) { if (entry.state.state === "ready" && entry.state.message !== stuckPage) entry.view?.webContents.reload(); return; }
    void this.revive(entry).then(async revived => {
      if (revived) return;
      const had = !!entry.view, { view } = await this.make(entry), { port, path, state } = entry.state;
      if (entry.gone || port === null) return;
      // After a failure there is no page to read again, and after a view was given up there is none at all: the address is asked for anew.
      if (!had || state === "failed") { if (entry.shown) { this.put(entry); view.setVisible(true); } this.load(entry, port, path); } else view.webContents.reload();
    }).catch(() => undefined);
  }
  /**
   * A page that no longer answers can be neither left nor read again: its process is ended and the view made anew, at the same address. Only when
   * the person asks for it to be read again: a page that is merely busy keeps what was typed into it.
   */
  private async revive(entry: Entry): Promise<boolean> {
    const view = entry.view;
    if (!view) return false;
    const answers = await soon(view.webContents.mainFrame.executeJavaScript("0").then(() => true, () => true));
    if (answers || entry.view !== view) return false;
    const { port, path } = entry.state;
    this.giveUp(entry);
    const made = await this.make(entry);
    if (entry.gone) return true;
    if (entry.shown) { this.put(entry); made.view.setVisible(true); }
    if (port !== null) this.load(entry, port, path);
    return true;
  }
  live(spaceId: string, sessionId: string): void {
    const entry = this.found(spaceId, sessionId);
    if (!entry?.view || !entry.shown) return;
    this.put(entry); entry.view.setVisible(true);
  }

  page(spaceId: string, sessionId: string): PreviewPage | null {
    const entry = this.found(spaceId, sessionId);
    return entry?.view && entry.state.state === "ready" && entry.state.port !== null && entry.state.port !== FILES ? { secure: entry.secure, port: entry.state.port, path: entry.state.path } : null;
  }

  async still(spaceId: string, sessionId: string): Promise<PreviewStill | null> {
    const entry = this.found(spaceId, sessionId), view = entry?.view;
    if (!entry || !view || !entry.shown) return null;
    try {
      const image = await soon(view.webContents.capturePage()), bounds = view.getBounds(), zoom = view.webContents.getZoomFactor();
      if (!image || image.isEmpty() || !entry.shown) return null;
      // Left where it is: the page puts it away when it has drawn the picture, so that there is no blank between the two.
      return { image: image.toDataURL(), width: Math.round(bounds.width / zoom), height: Math.round(bounds.height / zoom) };
    } catch { return null; }
  }

  async at(spaceId: string, sessionId: string, point: { x: number; y: number }): Promise<PickedElement | null> {
    const contents = this.found(spaceId, sessionId)?.view?.webContents;
    if (!contents) return null;
    // A page stuck in a loop answers none of this.
    return await soon(this.pick(contents, point)) ?? null;
  }
  private async pick(contents: WebContents, point: { x: number; y: number }): Promise<PickedElement | null> {
    try {
      if (!contents.debugger.isAttached()) contents.debugger.attach("1.3");
      const ask = (method: string, params?: object) => contents.debugger.sendCommand(method, params) as Promise<any>;
      // The page is asked nothing: the engine is, and what it names is looked at from a world the page's scripts do not reach.
      await ask("DOM.getDocument", { depth: 0 });
      const hit = await ask("DOM.getNodeForLocation", { x: Math.max(0, Math.round(point.x)), y: Math.max(0, Math.round(point.y)), includeUserAgentShadowDOM: false, ignorePointerEventsNone: true });
      const tree = await ask("Page.getFrameTree");
      const world = await ask("Page.createIsolatedWorld", { frameId: hit.frameId ?? tree.frameTree.frame.id, worldName: "preview-pick" });
      const node = await ask("DOM.resolveNode", { backendNodeId: hit.backendNodeId, executionContextId: world.executionContextId });
      const answer = await ask("Runtime.callFunctionOn", { objectId: node.object.objectId, returnByValue: true, functionDeclaration: describe });
      const read = picked.safeParse(answer.result?.value);
      // The page as a whole is not a thing pointed at.
      return read.success && !/^(body|html)\b[^ >]*$/.test(read.data.selector) ? read.data : null;
    } catch { return null; }
  }

  drop(spaceId: string): void { for (const [key, entry] of this.entries) if (entry.spaceId === spaceId) this.destroy(key, entry); }
  close(): void { for (const [key, entry] of this.entries) this.destroy(key, entry); }
  private destroy(key: string, entry: Entry): void {
    this.entries.delete(key);
    entry.gone = true;
    this.giveUp(entry);
    void entry.partition?.clearStorageData().catch(() => undefined);
  }
  /** The page and what it holds go; where it was, and who listens, stay. */
  private giveUp(entry: Entry): void {
    const view = entry.view;
    // First, so that what the old view still says is not taken for the page's.
    entry.view = null;
    if (view) {
      if (this.searchFocus?.view === view) this.searchFocus = null;
      const window = this.deps.window();
      if (window && !window.isDestroyed()) window.contentView.removeChildView(view);
      // A renderer stuck in a loop does not close when asked.
      if (!view.webContents.isDestroyed()) { view.webContents.forcefullyCrashRenderer(); view.webContents.close(); }
    }
    entry.proxy?.close();
    entry.proxy = null; entry.made = null; entry.asked = null;
    // What was typed went with the page. The view's own word that it went is no longer taken.
    if (entry.state.typedAt !== null) this.tell(entry, { typedAt: null });
  }
  private trim(): void {
    const idle = [...this.entries].filter(([, entry]) => entry.view && !entry.shown).sort(([, a], [, b]) => a.used - b.used);
    let made = [...this.entries.values()].filter(entry => entry.view).length;
    for (const [, entry] of idle) { if (made <= kept) return; this.giveUp(entry); made--; }
  }

  private make(entry: Entry): Promise<{ view: WebContentsView; proxy: PreviewProxy }> {
    return entry.made ??= (async () => {
      const proxy = await startProxy({ tunnel: port => this.deps.tunnel(entry.spaceId, entry.sessionId, port), refused: message => { entry.refusal = message; } });
      const partition = entry.partition ??= shutPartition(`preview-${++this.count}`);
      // Connections kept from the view before go to a proxy that is gone.
      await partition.closeAllConnections();
      await partition.setProxy({ proxyRules: `http=127.0.0.1:${proxy.port};https=127.0.0.1:${proxy.port}`, proxyBypassRules: "<-loopback>" });
      // A page that comes does not take the cursor from what is being typed beside it: it opens by itself at times.
      const view = new WebContentsView({ webPreferences: { ...shutPreferences(partition), focusOnNavigation: false } });
      view.setVisible(false);
      view.setBackgroundColor("#ffffff");
      this.wire(entry, view, proxy);
      // There is no process to tell anything before the first page.
      await soon(view.webContents.loadURL("about:blank"));
      view.webContents.debugger.attach("1.3");
      await soon(view.webContents.debugger.sendCommand("Page.enable").then(() => view.webContents.debugger.sendCommand("Page.addScriptToEvaluateOnNewDocument", { source: unprintable })));
      if (entry.gone) { view.webContents.close(); proxy.close(); throw new Error("gone"); }
      entry.view = view; entry.proxy = proxy;
      this.deps.window()?.contentView.addChildView(view);
      return { view, proxy };
    })().catch(error => { entry.made = null; throw error; });
  }

  private wire(entry: Entry, view: WebContentsView, proxy: PreviewProxy): void {
    const contents = view.webContents;
    const say = (more: Partial<PreviewState>) => { if (entry.view === view) this.tell(entry, more); };
    shutContents(contents);
    // Ahead of what says where the page is: the new address is not told with what was typed into the old one.
    watchTyping(contents, say);
    const loading = watchLoading(contents);
    contents.on("login", (event, _details, auth, callback) => {
      if (!auth.isProxy || auth.host !== "127.0.0.1" || auth.port !== proxy.port) return;
      event.preventDefault();
      callback(proxy.user, proxy.password);
    });
    // A page that goes outside is not followed, and no browser is opened for it: the person is told, and may open it.
    const stay = (url: string) => say({ external: outside(url), message: "页面要打开外面的地址，预览里不开。" });
    contents.on("will-navigate", event => { if (!local(event.url)) { event.preventDefault(); stay(event.url); } });
    contents.on("will-redirect", event => { if (event.isMainFrame && !local(event.url)) { event.preventDefault(); stay(event.url); } });
    contents.setWindowOpenHandler(({ url }) => { if (local(url)) void contents.loadURL(url).catch(() => undefined); else stay(url); return { action: "deny" }; });
    // Seen only when somebody clicks or types into it. It is said, and left alone: it may be busy and come back.
    contents.on("unresponsive", () => say({ message: stuckPage }));
    contents.on("responsive", () => { if (entry.state.message === stuckPage) say({ message: null }); });
    // The empty page the view started with is taken out of its history: the page's own "back" would land on it, and nothing would bring it back.
    const forget = () => {
      const history = contents.navigationHistory;
      if (history.getActiveIndex() > 0 && history.getEntryAtIndex(0)?.url === "about:blank") history.clear();
    };
    const where = (value: string) => { const url = local(value); return url ? { port: ofFiles(url) ? FILES : Number(url.port || (url.protocol === "https:" ? 443 : 80)), path: url.pathname + url.search + url.hash } : {}; };
    contents.on("did-start-navigation", details => { if (details.isMainFrame && !details.isSameDocument && local(details.url)) entry.refusal = null; });
    watchStart(contents, loading, local, say);
    /** Gone elsewhere after they had clicked or typed: it stands where they took it. */
    const taken = (to: { port?: number; path?: string }) => entry.state.usedAt !== null && (to.port !== entry.state.port || to.path !== entry.state.path) ? { wandered: true } : {};
    contents.on("did-navigate", (_event, url, status) => {
      const refused = status === 502 && entry.refusal;
      if (entry.view === view) entry.secure = url.startsWith("https:");
      // Got there: where it stands says it from here on, which a redirect may have made another address than the one gone to.
      say({ going: null, ...where(url), ...taken(where(url)), ...refused ? { state: "failed", message: entry.refusal } : {} });
      if (status < 400) forget();
      this.put(entry);
    });
    contents.on("did-navigate-in-page", (_event, url, isMainFrame) => { if (isMainFrame) say({ ...where(url), ...taken(where(url)) }); });
    contents.on("did-stop-loading", () => { if (entry.state.state === "loading") { forget(); say({ state: "ready", loadedAt: loading() }); } });
    contents.on("did-fail-load", (_event, code, description, _url, isMainFrame) => {
      // -3: given up for another one.
      if (isMainFrame && code !== -3) say({ state: "failed", message: entry.refusal ?? `打不开这个地址（${description}）。` });
    });
    contents.on("page-title-updated", (_event, title) => say({ title: title.slice(0, 200) }));
    // Said so that a page somebody is at is not read again or turned elsewhere under their hands (scene/stale.ts, session/useOpens.ts).
    contents.on("input-event", (_event, input) => { if (byHand(input.type)) say({ usedAt: Date.now() }); });
    contents.on("render-process-gone", () => say({ state: "failed", message: "这个页面崩了。" }));
  }

  private load(entry: Entry, port: number, path: string): void {
    entry.asked = port;
    // Asked for anew: nothing has been done in it.
    this.tell(entry, { port, path, going: null, state: "loading", message: null, external: null, usedAt: null, typedAt: null, wandered: false });
    // Joined as words: a path that starts with two slashes stays a path of this server.
    const host = port === FILES ? filesHost : `localhost:${port}`;
    void entry.view?.webContents.loadURL(`http://${host}${path}`).catch(() => undefined);
  }

  /** The page's pixels to the window's; a frame narrower than the width asked for shows the page smaller, not narrower. */
  private put(entry: Entry): void {
    const window = this.deps.window(), view = entry.view;
    if (!window || window.isDestroyed() || !view || !entry.place) return;
    const scale = window.webContents.getZoomFactor(), { rect, width } = entry.place;
    const wide = width ?? rect.width, shrink = Math.max(0.25, Math.min(1, rect.width / (wide || 1))), shown = Math.min(wide * shrink, rect.width);
    view.setBounds({ x: Math.round((rect.x + (rect.width - shown) / 2) * scale), y: Math.round(rect.y * scale), width: Math.round(shown * scale), height: Math.round(rect.height * scale) });
    view.webContents.setZoomFactor(shrink * scale);
  }
}
