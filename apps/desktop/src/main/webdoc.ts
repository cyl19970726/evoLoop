/**
 * The views of web-format Documents. Each fixed revision's is shut as every view of another's page is (main/shut-view.ts), and shut further: no
 * script runs; nothing is asked for but the Document's own files, at an address of a scheme of its own; no proxy and no tunnel leads out; it goes
 * nowhere and opens nothing.
 */
import { BrowserWindow, WebContentsView, type Session } from "electron";
import type { PreviewRect, PreviewStill } from "../shared/preview";
import { noWebdoc, type WebdocLack, type WebdocState } from "../shared/webdoc";
import { shutContents, shutPartition, shutPreferences, soon } from "./shut-view";
import type { WebdocHost, WebdocKey } from "./webdoc-host";
import { allowedFrom, answerWebdoc, blockedFrom, webdocScheme, zoomStyle, type Webdoc, type WebdocRead } from "./webdoc-source";

/** Views not on screen are kept, so that coming back finds the place in the Document; only so many, each holding up to 16 MiB. */
const kept = 2;

interface Entry {
  key: WebdocKey; state: WebdocState; listeners: Set<(state: WebdocState) => void>;
  view: WebContentsView | null; partition: Session | null; doc: Webdoc | null; reading: Promise<void> | null;
  place: { rect: PreviewRect; zoom: number } | null;
  /** Its address, of a scheme of its own: the same through every view of this entry's. */
  own: string;
  shown: boolean; used: number; gone: boolean;
  /** The view's page is there: only then does a zoom hold. */
  there: boolean;
  /** The zoom the page was last given its width for, and the key of the style that does it. */
  zoomed: number; style: Promise<string | null>;
  /** How it is read, kept from the last `show` for a `retry`. */
  read: (() => Promise<WebdocRead>) | null;
}

const named = ({ spaceId, documentId, revisionId }: WebdocKey) => `${spaceId}:${documentId}:${revisionId}`;

export class Webdocs implements WebdocHost {
  private readonly entries = new Map<string, Entry>();
  private count = 0;
  constructor(private readonly deps: { window(): BrowserWindow | null }) {}

  private entry(of: WebdocKey): Entry {
    let entry = this.entries.get(named(of));
    if (!entry) this.entries.set(named(of), entry = { key: { spaceId: of.spaceId, documentId: of.documentId, revisionId: of.revisionId },
      state: noWebdoc, listeners: new Set(), view: null, partition: null, doc: null, reading: null, place: null, own: `${webdocScheme}://d${++this.count}`, shown: false, used: 0, gone: false, there: false, zoomed: 1, style: Promise.resolve(null), read: null });
    return entry;
  }
  private tell(entry: Entry, more: Partial<WebdocState>): void {
    entry.state = { ...entry.state, ...more };
    for (const listener of entry.listeners) listener(entry.state);
  }

  watch(of: WebdocKey, listener: (state: WebdocState) => void): () => void {
    const entry = this.entry(of);
    entry.listeners.add(listener);
    listener(entry.state);
    return () => { entry.listeners.delete(listener); };
  }

  show(of: WebdocKey, place: { rect: PreviewRect; zoom: number }, read: () => Promise<WebdocRead>): void {
    const entry = this.entry(of);
    entry.place = place; entry.shown = true; entry.used = Date.now(); entry.read = read;
    if (entry.view) { this.put(entry); entry.view.setVisible(true); return; }
    // A revision does not change: once read, it is not asked for again.
    if (entry.state.state !== "failed") this.begin(entry);
  }
  retry(of: WebdocKey): void {
    const entry = this.entries.get(named(of));
    if (!entry || entry.state.state !== "failed") return;
    // A page that crashed is loaded again from what is here.
    if (entry.view) this.load(entry); else this.begin(entry);
  }
  private begin(entry: Entry): void {
    const read = entry.read;
    if (read) entry.reading ??= this.open(entry, read).finally(() => { entry.reading = null; });
  }
  private async open(entry: Entry, read: () => Promise<WebdocRead>): Promise<void> {
    this.tell(entry, { state: "loading", message: null, offline: false, missing: [] });
    try {
      const got: WebdocRead = entry.doc ?? await read();
      if (entry.gone) return;
      if (!("files" in got)) return this.tell(entry, { state: "failed", message: got.problem, offline: got.offline });
      entry.doc = got;
      this.make(entry);
      this.load(entry);
      if (entry.shown) { this.put(entry); entry.view!.setVisible(true); }
      this.trim();
    } catch { if (!entry.gone) this.tell(entry, { state: "failed", message: "这份文档没有开起来。" }); }
  }

  hide(of: WebdocKey): void {
    const entry = this.entries.get(named(of));
    if (entry) this.away(entry);
  }
  private away(entry: Entry): void { entry.shown = false; entry.view?.setVisible(false); }
  hideAll(): void { for (const entry of this.entries.values()) this.away(entry); }

  async still(of: WebdocKey): Promise<PreviewStill | null> {
    const entry = this.entries.get(named(of)), view = entry?.view;
    if (!entry || !view || !entry.shown) return null;
    try {
      const image = await soon(view.webContents.capturePage()), bounds = view.getBounds();
      if (!image || image.isEmpty() || !entry.shown) return null;
      const scale = this.deps.window()?.webContents.getZoomFactor() ?? 1;
      // Left where it is: the page puts it away when it has drawn the picture.
      return { image: image.toDataURL(), width: Math.round(bounds.width / scale), height: Math.round(bounds.height / scale) };
    } catch { return null; }
  }

  drop(spaceId: string): void { for (const [name, entry] of this.entries) if (entry.key.spaceId === spaceId) this.destroy(name, entry); }
  close(): void { for (const [name, entry] of this.entries) this.destroy(name, entry); }
  private destroy(name: string, entry: Entry): void {
    this.entries.delete(name);
    entry.gone = true;
    this.giveUp(entry);
    entry.doc = null;
    void entry.partition?.clearStorageData().catch(() => undefined);
  }
  private giveUp(entry: Entry): void {
    const view = entry.view;
    entry.view = null;
    if (!view) return;
    const window = this.deps.window();
    if (window && !window.isDestroyed()) window.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed()) view.webContents.close();
  }
  private trim(): void {
    const idle = [...this.entries.values()].filter(entry => entry.view && !entry.shown).sort((a, b) => a.used - b.used);
    let made = [...this.entries.values()].filter(entry => entry.view).length;
    // What was read goes with the view: kept, it would be the larger part.
    for (const entry of idle) { if (made <= kept) return; this.giveUp(entry); entry.doc = null; made--; }
  }

  private make(entry: Entry): void {
    const partition = entry.partition ??= this.partition(entry);
    const view = new WebContentsView({ webPreferences: { ...shutPreferences(partition), javascript: false } });
    view.setVisible(false);
    view.setBackgroundColor("#ffffff");
    this.wire(entry, view);
    entry.view = view; entry.there = false;
    this.deps.window()?.contentView.addChildView(view);
  }
  private partition(entry: Entry): Session {
    const { own } = entry, partition = shutPartition(`webdoc-${own.slice(own.lastIndexOf("/") + 1)}`);
    partition.protocol.handle(webdocScheme, request => {
      if (!entry.doc || !allowedFrom(own, request.url)) return new Response("not found", { status: 404 });
      const answer = answerWebdoc(entry.doc, request.url, request.method, request.headers.get("accept") ?? "");
      if (answer.lacking) this.lacks(entry, answer.lacking);
      return new Response(answer.body as BodyInit, { status: answer.status, headers: answer.headers });
    });
    partition.webRequest.onBeforeRequest((details, answer) => answer({ cancel: !allowedFrom(own, details.url) }));
    // What makes no request of its own, an early connection for one, goes to a proxy that is not there.
    void partition.setProxy({ proxyRules: "127.0.0.1:1", proxyBypassRules: "<-loopback>" });
    return partition;
  }

  private lacks(entry: Entry, what: WebdocLack): void {
    if (!entry.state.missing.some(one => one.path === what.path)) this.tell(entry, { missing: [...entry.state.missing, what] });
  }

  private wire(entry: Entry, view: WebContentsView): void {
    const contents = view.webContents;
    shutContents(contents);
    contents.on("login", event => event.preventDefault());
    contents.on("console-message", event => { const what = entry.view === view && blockedFrom(event.message); if (what) this.lacks(entry, what); });
    // It goes nowhere: not by a link, not by itself. An anchor within the page is not a navigation, and works.
    contents.on("will-navigate", event => event.preventDefault());
    contents.on("will-redirect", event => event.preventDefault());
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    const say = (more: Partial<WebdocState>) => { if (entry.view === view) this.tell(entry, more); };
    // Set before the page is there, a zoom is not applied (tried: at `did-navigate` it is still too early).
    contents.on("dom-ready", () => { if (entry.view === view) { entry.there = true; entry.zoomed = 1; entry.style = Promise.resolve(null); this.put(entry); } });
    contents.on("did-finish-load", () => say({ state: "ready", message: null }));
    contents.on("did-fail-load", (_event, code, _description, _url, isMainFrame) => { if (isMainFrame && code !== -3) say({ state: "failed", message: "这份文档没有开起来。" }); });
    contents.on("render-process-gone", () => say({ state: "failed", message: "这个页面崩了。" }));
  }

  private load(entry: Entry): void {
    this.tell(entry, { state: "loading", message: null });
    void entry.view?.webContents.loadURL(`${entry.own}/${entry.doc!.entry.split("/").map(encodeURIComponent).join("/")}`).catch(() => undefined);
  }

  /** The page's pixels to the window's. */
  private put(entry: Entry): void {
    const window = this.deps.window(), view = entry.view;
    if (!window || window.isDestroyed() || !view || !entry.place) return;
    const scale = window.webContents.getZoomFactor(), { rect, zoom } = entry.place;
    view.setBounds({ x: Math.round(rect.x * scale), y: Math.round(rect.y * scale), width: Math.round(rect.width * scale), height: Math.round(rect.height * scale) });
    if (!entry.there) return;
    view.webContents.setZoomFactor(zoom * scale);
    if (zoom !== entry.zoomed) this.widen(entry, view, zoom);
  }
  /** The new width before the old one goes, so that the page is never laid out for neither. */
  private widen(entry: Entry, view: WebContentsView, zoom: number): void {
    const contents = view.webContents, before = entry.style, css = zoomStyle(zoom);
    entry.zoomed = zoom;
    entry.style = css === null ? Promise.resolve(null) : contents.insertCSS(css).catch(() => null);
    void Promise.all([before, entry.style]).then(([old]) => old === null ? undefined : contents.removeInsertedCSS(old)).catch(() => undefined);
  }
}
