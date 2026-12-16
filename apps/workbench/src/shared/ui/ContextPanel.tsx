// The right column: facts about what the center shows, plus objects opened beside it (docs/frontend/layout.md 右栏).
// Pages fill it with <ContextPanelContent>; objects open as tabs with openInPanel(). Width and open/closed are kept
// per space. Below 1100px the panel opens as a drawer (right) and below 760px as a sheet from the bottom.
import * as React from "react";
import { createPortal } from "react-dom";
import { X, ArrowUpRight } from "lucide-react";
import { Button, Icon, IconButton, Sheet, SheetContent, SheetTitle, SheetDescription, cn } from "@evoloop/ui";
import { appPath, currentPath, onAddressChange, onNavigate } from "../navigation";
import { parseRoute } from "../routes";
import { PageActive } from "./pageActive";
import { useMediaQuery } from "./useMediaQuery";
export { PageActive } from "./pageActive";
/** The space the panel state belongs to (app/shell/spaces.ts); kept as a string so shared code does not depend on app. */
type Space = string;

export const panelWidth = { min: 280, max: 560, initial: 320 } as const;
export const maxObjectTabs = 5;

export interface PanelObject {
  /** Stable identity such as `document:{id}@{revision}`; opening it again selects the existing tab. */
  id: string;
  title: string;
  /** The task page that opened this object. Changing to another task closes it instead of showing it out of context. */
  ownerTaskId?: string;
  /** Address of the same object in the center column. */
  href?: string;
  render: () => React.ReactNode;
}

/** Open or closed, kept per space. */
interface PanelState { open: boolean }
/** What the column draws: whether it is shown and its width in px. */
interface ShownState { open: boolean; width: number }
type Store = Pick<Storage, "getItem" | "setItem"> & Partial<Pick<Storage, "removeItem">>;

export function clampWidth(value: number): number {
  return Math.min(panelWidth.max, Math.max(panelWidth.min, Math.round(value)));
}

/** Per-space memory of open/closed. Wide screens start open, narrower ones closed; 今天 (kept under `overview`: the page itself and the pages opened from its rows, app/shell/AppShell.tsx) starts closed at every width (its first screen is the day, docs/frontend/pages/overview.md), and a reader's own choice is kept as everywhere. */
export function readPanelState(store: Store | null, space: Space, wide: boolean): PanelState {
  migrateFirstVersion(store, space);
  try {
    const saved = JSON.parse(store?.getItem(openKey(space)) ?? "null") as Partial<PanelState> | null;
    if (saved && typeof saved.open === "boolean") return { open: saved.open };
  } catch { /* fall back to defaults */ }
  return { open: wide && space !== "overview" };
}
const openKey = (space: Space) => `evoloop:panel-v2:${space}`;
/**
 * The first version kept open/closed and a width per space under `evoloop:panel:{space}`. A reader who had closed the column in a space would
 * otherwise see it open again once, and the old entry would stay in the browser: its open/closed is carried over once (unless the new entry
 * already holds a choice) and the old entry is removed. Its width is not carried: widths are now kept per page (统筹安排 and an agent's page
 * share 团队 but not a width), and the page's own default is the better start. Storage that refuses is left as it is.
 */
function migrateFirstVersion(store: Store | null, space: Space): void {
  const oldKey = `evoloop:panel:${space}`;
  try {
    const old = store?.getItem(oldKey);
    if (old == null || !store) return;
    let saved: Partial<PanelState> | null = null;
    try { saved = JSON.parse(old) as Partial<PanelState> | null; } catch { /* unreadable: only removed */ }
    if (saved && typeof saved.open === "boolean" && store.getItem(openKey(space)) == null) store.setItem(openKey(space), JSON.stringify({ open: saved.open }));
    store.removeItem?.(oldKey);
  } catch { /* storage refused: nothing is carried, nothing is lost */ }
}

/**
 * The page a dragged width belongs to (audit 〇-2): one space holds pages drawn at different widths (统筹安排 300, an agent's page 340), so a
 * width dragged on one page must not move another's. A task and the task list are one page; `/sessions` with no agent is 统筹安排.
 */
export function panelPageOf(path: string): string {
  const route = parseRoute(path);
  if (route.section === "sessions") return route.session ? "agent" : "arrangement";
  if (route.section === "runtime" && route.session?.includes(":")) return "agent";
  if (route.section === "task" || route.section === "create-task") return "work";
  return route.section;
}
const widthKey = (page: string) => `evoloop:panel-width:${page}`;
/** The width the reader dragged on this page, or null: the page's own default (its `defaultWidth`, else 320) applies. */
export function readPanelWidth(store: Store | null, page: string): number | null {
  try {
    const saved = Number(store?.getItem(widthKey(page)) ?? NaN);
    return Number.isFinite(saved) && saved > 0 ? clampWidth(saved) : null;
  } catch { return null; }
}

/** Opening an object: an existing tab is reused, a new one goes first, and at most five stay (oldest dropped). */
export function addObjectTab(tabs: readonly PanelObject[], next: PanelObject): PanelObject[] {
  if (tabs.some(tab => tab.id === next.id)) return tabs.map(tab => tab.id === next.id ? next : tab);
  return [next, ...tabs].slice(0, maxObjectTabs);
}

interface PanelApi {
  open: boolean;
  setOpen(open: boolean): void;
  openInPanel(object: PanelObject): void;
  hasContent: boolean;
  /** A page that carries its own open/close switch in its header claims it: the shell then hides its own 收起右栏 / 展开右栏 so there is one switch, not two. Returns the release. */
  claimSwitch(): () => void;
  /**
   * A page that reads something beside the conversation folds the column to its own strip while it reads (agent-chat canvas row 6): the
   * column is not drawn and the reader's open/closed choice is not touched, so it comes back as it was. Returns the release.
   */
  claimFold(): () => void;
  /** While folded: the column floats over the page from its right edge (点一下浮出来，两边不动), or not. */
  floating: boolean;
  setFloating(floating: boolean): void;
}
interface PanelInternals extends PanelApi {
  state: ShownState; update(next: ShownState): void; inline: boolean;
  target: HTMLElement | null; host(node: HTMLElement | null): void; register(defaultWidth?: number): () => void;
  providers: number; ownSwitches: number; folds: number; tabs: PanelObject[]; active: string; setActive(id: string): void; close(id: string): void;
}
const PanelContext = React.createContext<PanelInternals | null>(null);

export function useContextPanel(): PanelApi | null {
  return React.useContext(PanelContext);
}

/** A page's default facts for the right column. Renders nothing when the shell has no panel (tests, samples). */
/**
 * A page's facts in the right column. `defaultWidth` is the column's width as the page is drawn (统筹安排 300, an agent's page 340; 320
 * when not given); a width the reader drags is kept for that page and wins.
 */
export function ContextPanelContent({ children, defaultWidth }: { children: React.ReactNode; defaultWidth?: number }) {
  const panel = React.useContext(PanelContext);
  const pageActive = React.useContext(PageActive);
  const register = panel?.register;
  React.useEffect(() => pageActive ? register?.(defaultWidth) : undefined, [register, pageActive, defaultWidth]);
  return pageActive && panel?.target ? createPortal(children, panel.target) : null;
}

/** Where an address points for the right column: the page and the revision it reads, without view state. */
export function panelPlace(href: string): string {
  const [pathname = "", query = ""] = (appPath(href) ?? href).split("#")[0]!.split("?");
  const revision = new URLSearchParams(query).get("revision");
  return revision ? `${pathname}?revision=${revision}` : pathname;
}

/**
 * After the center moves to an address, a tab showing the same object would repeat the center: it closes, and the
 * column shows 信息 (the facts of what the center now reads) when that tab was the one in front.
 */
export function afterCenterMoved(tabs: readonly PanelObject[], active: string, path: string): { tabs: PanelObject[]; active: string } {
  const here = panelPlace(path);
  const kept = tabs.filter(tab => !tab.href || panelPlace(tab.href) !== here);
  return { tabs: kept, active: active !== "facts" && !kept.some(tab => tab.id === active) ? "facts" : active };
}

/** The task whose page or selected table row supplies the right column's default facts. */
export function currentTaskId(path: string): string | null {
  const route = parseRoute(path);
  if (route.section === "task") return route.id ?? null;
  if (route.section !== "work") return null;
  return new URLSearchParams(path.split("?")[1] ?? "").get("selected") || null;
}

/** A task's opened objects stay while that task remains current; another task starts from its own 信息, not stale text. */
export function afterTaskChanged(tabs: PanelObject[], active: string, path: string): { tabs: PanelObject[]; active: string } {
  const taskId = currentTaskId(path);
  if (!taskId) return { tabs, active };
  const kept = tabs.filter(tab => !tab.ownerTaskId || tab.ownerTaskId === taskId);
  if (kept.length === tabs.length) return { tabs, active };
  return { tabs: kept, active: active !== "facts" && !kept.some(tab => tab.id === active) ? "facts" : active };
}

/** Panel state for one space; the shell places <ContextPanelColumn> where the column belongs. */
export function ContextPanelProvider({ space, children }: { space: Space; children: React.ReactNode }) {
  const wide = useMediaQuery("(min-width: 1440px)");
  const inline = useMediaQuery("(min-width: 1100px)");
  // Reading window.localStorage itself throws where storage is disabled; the panel state then lives in this page only.
  const store = (() => { try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; } })();
  const [states, setStates] = React.useState<Partial<Record<Space, PanelState>>>({});
  const state = states[space] ?? readPanelState(store, space, wide);
  const update = (next: PanelState) => {
    setStates(previous => ({ ...previous, [space]: next }));
    try { store?.setItem(openKey(space), JSON.stringify(next)); } catch { /* memory only */ }
  };
  // Width: the page on screen's dragged width, else the default its content declares, else 320.
  const page = panelPageOf(React.useSyncExternalStore(onAddressChange, currentPath, currentPath));
  const [dragged, setDragged] = React.useState<Record<string, number | null>>({});
  const pageWidth = page in dragged ? dragged[page]! : readPanelWidth(store, page);
  const [declared, setDeclared] = React.useState<number[]>([]);
  // One container for the page's facts for the whole life of the shell. The column, the drawer or a hidden holder
  // takes it in turn (moved in the DOM), so the portal never changes target and forms in it keep their state when the
  // panel collapses or switches between column and drawer.
  const [target] = React.useState<HTMLElement | null>(() => typeof document === "undefined" ? null : document.createElement("div"));
  const host = React.useCallback((node: HTMLElement | null) => { if (node && target && target.parentNode !== node) node.appendChild(target); }, [target]);
  const [providers, setProviders] = React.useState(0);
  const register = React.useCallback((defaultWidth?: number) => {
    setProviders(count => count + 1);
    if (defaultWidth !== undefined) setDeclared(list => [...list, defaultWidth]);
    return () => {
      setProviders(count => count - 1);
      if (defaultWidth !== undefined) setDeclared(list => { const at = list.lastIndexOf(defaultWidth); return at < 0 ? list : [...list.slice(0, at), ...list.slice(at + 1)]; });
    };
  }, []);
  const [ownSwitches, setOwnSwitches] = React.useState(0);
  const claimSwitch = React.useCallback(() => { setOwnSwitches(count => count + 1); return () => setOwnSwitches(count => count - 1); }, []);
  const [folds, setFolds] = React.useState(0);
  const [floating, setFloating] = React.useState(false);
  const claimFold = React.useCallback(() => { setFolds(count => count + 1); return () => { setFolds(count => count - 1); setFloating(false); }; }, []);
  const [tabs, setTabs] = React.useState<PanelObject[]>([]);
  const [active, setActive] = React.useState<string>("facts");
  const latest = React.useRef({ tabs, active });
  latest.current = { tabs, active };
  // Below 1100px the panel is a modal drawer: it opens only when asked and is never restored on its own.
  const [drawerOpen, setDrawerOpen] = React.useState(false);
  React.useEffect(() => { if (inline) setDrawerOpen(false); }, [inline]);
  // Following a link (from the drawer or anywhere else) closes the drawer, so it never reopens over the next page
  // or over this one when the reader comes back. 在中间打开 (or any link to an open tab's object) closes that tab:
  // the center reads it in full now, and 信息 shows its facts.
  React.useEffect(() => onNavigate(() => {
    setDrawerOpen(false);
    const moved = afterCenterMoved(latest.current.tabs, latest.current.active, currentPath());
    const next = afterTaskChanged(moved.tabs, moved.active, currentPath());
    if (next.tabs !== latest.current.tabs) setTabs(next.tabs);
    if (next.active !== latest.current.active) setActive(next.active);
  }), []);
  // Table row selection changes the current task with a quiet address rewrite rather than navigation.
  React.useEffect(() => onAddressChange(() => {
    const next = afterTaskChanged(latest.current.tabs, latest.current.active, currentPath());
    if (next.tabs !== latest.current.tabs) setTabs(next.tabs);
    if (next.active !== latest.current.active) setActive(next.active);
  }), []);
  const hasContent = providers > 0 || tabs.length > 0;
  const shown = inline ? state.open : drawerOpen;
  const setShown = (open: boolean) => inline ? update({ ...state, open }) : setDrawerOpen(open);
  const width = pageWidth ?? clampWidth(declared.at(-1) ?? panelWidth.initial);
  const dragTo = (next: number) => {
    setDragged(previous => ({ ...previous, [page]: next }));
    try { store?.setItem(widthKey(page), String(next)); } catch { /* memory only */ }
  };
  const value: PanelInternals = {
    open: shown && hasContent, hasContent, state: { open: shown, width }, update: next => { if (next.open !== shown) setShown(next.open); if (next.width !== width) dragTo(next.width); },
    inline, target, host, register, claimSwitch, ownSwitches, providers, tabs, active, setActive,
    claimFold, folds, floating: folds > 0 && floating, setFloating,
    setOpen: setShown,
    openInPanel: object => { setTabs(current => addObjectTab(current, object)); setActive(object.id); setShown(true); },
    close: id => { setTabs(current => current.filter(tab => tab.id !== id)); if (active === id) setActive("facts"); },
  };
  return <PanelContext.Provider value={value}>{children}</PanelContext.Provider>;
}

/** The right column itself. The facts container always exists (hidden while empty) so pages can portal into it. */
/** `embedded` gives the column a fixed height inside another page (the /ui samples) instead of following the viewport. */
export function ContextPanelColumn({ embedded = false }: { embedded?: boolean } = {}) {
  const panel = React.useContext(PanelContext);
  // The drawer opens from a page's own button (所选任务信息, 任务信息) or 展开右栏, never from a Radix trigger, so
  // Radix would leave focus on <body> when it closes. Hand focus back to what opened it, as the navigation drawer does.
  const opener = React.useRef<HTMLElement | null>(null);
  if (!panel) return null;
  const { state, update, inline, host, providers, ownSwitches, tabs, active, setActive, close, hasContent, folds, floating, setFloating } = panel;
  const rememberOpener = () => {
    const focused = document.activeElement;
    opener.current = focused instanceof HTMLElement && focused !== document.body ? focused : null;
  };
  const returnFocus = (event: Event) => {
    event.preventDefault();
    const target = opener.current;
    opener.current = null;
    const shown = (element: HTMLElement | null) => !!element?.isConnected && element.getClientRects().length > 0;
    // A link can move focus into the reading pane while the drawer closes.
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && focused !== document.body && shown(focused)) return;
    // 展开右栏 is replaced while the drawer is open; its successor takes the focus.
    const expand = document.querySelector<HTMLElement>("[data-panel-expand]");
    (shown(target) ? target : shown(expand) ? expand : document.getElementById("workspace-main"))?.focus({ preventScroll: true });
  };
  const activeTab = tabs.find(tab => tab.id === active);
  const showFacts = active === "facts" || !activeTab;
  // With only the page's own facts the head is the drawings' quiet row: a small grey 信息 and the collapse button. Objects opened beside
  // the centre turn it into the tab strip, 信息 first. A page that carries its own switch heads the column itself (the agent's page:
  // 动态 / 资料库), so on the wide frame there is no row above it.
  const quiet = tabs.length === 0;
  const headless = quiet && inline && ownSwitches > 0;
  const closeButton = <>
    {inline && ownSwitches === 0 && folds === 0 && <IconButton label="收起右栏" icon={<Icon name="panel-right" size={20} />} onClick={() => update({ ...state, open: false })} />}
    {!inline && <IconButton label="关闭右栏" icon={<X size={17} />} compact onClick={() => update({ ...state, open: false })} />}
  </>;
  const body = <div className="flex h-full min-h-0 flex-1 flex-col" data-ui="">
    {/* The drawings' head row: 14px down, 16px in from both sides, 信息 beside a 36px collapse button (audit 〇-11). */}
    {headless ? null : quiet ? <div className="flex items-center justify-between gap-1 px-4 pt-3.5" data-panel-head="quiet">
      <span className="text-label font-semibold text-text-secondary">信息</span>{closeButton}
    </div> :
    <div className="flex items-center gap-1 border-b border-border px-2 py-1.5" data-panel-head="tabs">
      <div role="tablist" aria-label="右栏内容" className="flex min-w-0 flex-1 gap-1 overflow-x-auto">
        {providers > 0 && <Button role="tab" variant="tab" aria-selected={showFacts} onClick={() => setActive("facts")}>信息</Button>}
        {/* An opened object's tab and its close button share one highlight. */}
        {tabs.map(tab => <span key={tab.id} className={cn("flex shrink-0 items-center rounded-md", active === tab.id ? "bg-accent" : "hover:bg-selected")}>
          <Button role="tab" variant="tab" aria-selected={active === tab.id} onClick={() => setActive(tab.id)} title={tab.title}
            className="min-w-0 max-w-40 pr-1 hover:bg-transparent aria-selected:bg-transparent"><span className="truncate">{tab.title}</span></Button>
          <IconButton label={`关闭 ${tab.title}`} icon={<X aria-hidden="true" />} className="size-6 rounded-sm [&_svg]:size-3.5" onClick={() => close(tab.id)} />
        </span>)}
      </div>
      {activeTab?.href && <a href={activeTab.href} aria-label="在中间打开" title="在中间打开" className="flex size-8 shrink-0 items-center justify-center rounded-md text-primary hover:bg-accent focus-visible:shadow-[var(--focus-ring)] outline-none"><ArrowUpRight size={16} aria-hidden="true" /></a>}
      {closeButton}
    </div>}
    {/* With no head row the page's own top row (an agent's 动态 / 资料库) starts 14px down, as the head row does (AgentE: y 23). */}
    <div className={cn("min-h-0 flex-1 overflow-y-auto px-4 py-3", headless && "pt-3.5")} data-panel-body="">
      <div ref={host} hidden={!showFacts} />
      {activeTab && !showFacts && <div key={activeTab.id}>{activeTab.render()}</div>}
    </div>
  </div>;
  const startDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const startX = event.clientX, startWidth = state.width;
    const move = (e: PointerEvent) => update({ ...state, width: clampWidth(startWidth + (startX - e.clientX)) });
    const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", up);
  };
  // The facts container must stay mounted for portals even while the column is hidden. Collapsed, the column keeps a
  // narrow strip in the work panel for 展开右栏, so the button never covers a page's header; on phones the button sits
  // in the top bar, which keeps room for it. The strip stays while the drawer is open, so the page under the drawer
  // keeps its width (the same element, so focus can come back to it).
  // Wide, it is a 48px margin of the work panel with a borderless button at its top (canvas board 外壳: no line, no ground of its own).
  const strip = hasContent && ownSwitches === 0 && <div data-ui="" data-panel-strip="" className={embedded ? "absolute right-2 top-2"
    : "fixed right-1.5 top-[10.5px] z-40 compact:sticky compact:right-auto compact:top-0 compact:z-auto compact:flex compact:h-dvh compact:w-12 compact:shrink-0 compact:justify-center compact:pt-3.5"}>
    <IconButton data-panel-expand="" label="展开右栏" icon={<Icon name="panel-right" size={20} />} onClick={() => update({ ...state, open: true })} />
  </div>;
  // Folded by a page that reads beside its conversation: the page draws its own strip; asked, the column floats over the page's right
  // side (200ms in from the right, a shadow, the strip left uncovered) and leaves on Esc, on its close key or on a press outside it.
  if (folds > 0 && inline && hasContent) return floating
    ? <FloatingColumn width={state.width} onClose={() => setFloating(false)}>{body}</FloatingColumn>
    : <><div hidden ref={host} />{null}{null}</>;
  if (!hasContent || !state.open) return <><div hidden ref={host} />{strip}{null}</>;
  const bottom = typeof window !== "undefined" && !window.matchMedia("(min-width: 760px)").matches;
  if (!inline) return <>{null}{strip}<Sheet open onOpenChange={open => update({ ...state, open })}>
    {/* The bottom quick view keeps one height (layout.md: about nine tenths of the screen) so content that grows while
        it renders, such as a diagram in a document, never moves the sheet or its tabs. */}
    <SheetContent side={bottom ? "bottom" : "right"} className={cn("p-0", bottom && "h-[85dvh]")} onOpenAutoFocus={rememberOpener} onCloseAutoFocus={returnFocus}>
      <SheetTitle className="sr-only">右栏</SheetTitle><SheetDescription className="sr-only">当前对象的信息与在旁边打开的对象</SheetDescription>
      {body}
    </SheetContent>
  </Sheet></>;
  return <aside aria-label="右栏" style={{ width: state.width }} className={cn("flex shrink-0 flex-col border-l border-border bg-background", embedded ? "relative h-[440px]" : "sticky top-0 h-dvh")}>
    <div role="separator" aria-orientation="vertical" aria-label="调整右栏宽度" aria-valuemin={panelWidth.min} aria-valuemax={panelWidth.max} aria-valuenow={state.width} tabIndex={0}
      onPointerDown={startDrag}
      onKeyDown={event => { if (event.key === "ArrowLeft") update({ ...state, width: clampWidth(state.width + 16) }); if (event.key === "ArrowRight") update({ ...state, width: clampWidth(state.width - 16) }); }}
      className="absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize outline-none focus-visible:bg-primary/30 focus-visible:shadow-[var(--focus-ring)]" />
    {body}
  </aside>;
}

function FloatingColumn({ width, onClose, children }: { width: number; onClose(): void; children: React.ReactNode }) {
  const box = React.useRef<HTMLElement | null>(null);
  const close = React.useRef(onClose);
  close.current = onClose;
  React.useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); close.current(); } };
    // A press on the page's own strip (which opened it) is left to the strip, so pressing its icon again closes it once, not twice.
    const press = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target || box.current?.contains(target) || target.closest("[data-reader-strip], [data-radix-popper-content-wrapper], [role=dialog]")) return;
      close.current();
    };
    window.addEventListener("keydown", key);
    window.addEventListener("pointerdown", press);
    return () => { window.removeEventListener("keydown", key); window.removeEventListener("pointerdown", press); };
  }, []);
  return <aside ref={box} aria-label="右栏" data-panel-floating="" style={{ width }}
    className="fixed right-12 top-0 z-40 flex h-dvh flex-col border-l border-border bg-background shadow-(--shadow-overlay) animate-in fade-in-0 slide-in-from-right-4 duration-(--duration-base) motion-reduce:animate-none">
    <div className="absolute right-2 top-2 z-10"><IconButton label="收起信息" icon={<X size={17} />} compact onClick={onClose} /></div>
    {children}
  </aside>;
}
