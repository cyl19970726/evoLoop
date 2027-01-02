/**
 * 预览: an empty frame here, the native view over it. Whatever has to lie on top first takes a picture of the view and puts that in its place.
 * Picking an element is done on such a picture: the page under it gets no events and cannot draw over the mark.
 */
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, IconButton } from "@evoloop/ui";
import { ArrowLeft, Check, ChevronDown, ExternalLink, LoaderCircle, MousePointer2, RotateCw, X } from "lucide-react";
import { fileAt, fileShown, readAddress } from "./address";
import { FILES } from "../../../shared/preview-state";
import type { SceneProcesses } from "@evoloop/contracts/scene";
import type { SceneProps } from "../session/slot";
import { NotDone } from "../../shell/NotDone";
import { dimmed, Why } from "../../shell/Why";
import { drawn, isCovered, registerView, useFloating, useUnderDialogs } from "./cover";
import { refused, useIO, type Preview, type PreviewState } from "./io";
import { shownName } from "../../../shared/pointed";
import { pointedFromElement, samePointed, type PickedElement } from "./pointed";
import { SayBox, useBoxed } from "./SayBox";
import { latestOf, stale, type Done } from "./stale";
import { Moved, useEvery, useSteadyRead } from "./steady";
import { Reading } from "../../shell/Reading";

const widths = [{ value: 390, name: "手机 390" }, { value: 768, name: "平板 768" }, { value: null, name: "跟着窗口" }] as const;
const notOurs = "只能看这个会话在本机开的服务。";
/** What 让它开起来 says for the person, in the chat as if typed. */
const startWords = "把能在预览里看的服务开起来，开好告诉我地址。";
const restartWords = (port: number) => `把 localhost:${port} 的服务重新开起来，开好告诉我地址。`;
/** The ports each session has been seen to serve, while the window lives: one of these that no longer listens is one that stopped. */
const served = new Map<string, Set<number>>();
type Still = NonNullable<Awaited<ReturnType<Preview["still"]>>>;

/**
 * A service stopped and started again on the same port leaves the preview on the stopped one's page: it is opened once more. Only when everything
 * now listening on the port the page is on started after that page was loaded: a page loaded since, by hand or by itself, is left as it is, and so
 * is one that was never cut off, or one typed into. Each age is told by one clock: a process's by the service's, the page's by this computer's.
 */
function useOpenAgain(state: PreviewState | null, processes: SceneProcesses | null, again: () => void): void {
  // When the list got here.
  const got = useMemo(() => Date.now(), [processes]);
  const on = state?.state === "ready" ? state.port : null, loaded = state?.loadedAt ?? null, typed = !!state?.typedAt;
  useEffect(() => {
    if (on === null || loaded === null || typed || !processes) return;
    const listening = processes.services.filter(service => service.port === on);
    if (listening.length && listening.every(service => got - (Date.parse(processes.asOf) - Date.parse(service.since)) > loaded)) again();
  }, [processes, on, loaded]);
}

/** A file's words as the page that shows it was loaded with, by session and path, while the window lives. `late`: first read only after a Turn had
 * begun since the load, so they may be the new ones. */
const loadedWords = new Map<string, { loadedAt: number; asked: number; words: string; late: boolean }>();
let asks = 0;
/**
 * A file shown is looked at itself once the work is over: what wrote it may not have said so (a command that patches and goes on to something else,
 * where there is no repository to ask). Answers the change seen so since the page was loaded, by this computer's clock: of the Turn that began
 * last, so that what they did in the page since then is theirs. `unsure`: the words it was loaded with were not read in time to tell.
 */
function useFileChanged(sessionId: string, state: PreviewState | null, turns: SceneProps["turns"], working: boolean): { at: number; since: number; unsure?: true } | null {
  const io = useIO(), moved = useContext(Moved);
  // From when the load begins: what is read then is what the page is loaded with. A link followed in the page says where it goes before it is there.
  const standing = state && (state.state === "loading" && state.going || state.path);
  const path = state?.port === FILES && state.state !== "failed" ? fileAt(standing!) : null, loadedAt = state?.loadedAt ?? null;
  const [again, setAgain] = useState(0);
  const began = turns?.began ?? null, over = turns?.over ?? 0;
  const [found, setFound] = useState<{ loadedAt: number; at: number; unsure?: true } | null>(null);
  useEffect(() => {
    if (path === null || loadedAt === null) return;
    const key = `${sessionId}:${path}`;
    let gone = false;
    const asked = ++asks;
    void io.fileNow?.(path).then(file => {
      if (!file || file.kind !== "text" && file.kind !== "html") return;
      const words = `${file.byteSize}\n${file.text}`;
      const before = loadedWords.get(key);
      let was = before;
      // What was asked first of this load is nearest what the page got: it counts even where its answer comes after the page has moved on. Of
      // two loads the one asked about later is the later one: the clock may have been set back in between.
      if (!was || (was.loadedAt === loadedAt ? was.asked > asked : was.asked < asked))
        loadedWords.set(key, was = { loadedAt, asked, words, late: began !== null && began > loadedAt });
      if (gone) {
        // The first read of this load, answered after the others: what they were held against was not it, so look again.
        if (before?.loadedAt === loadedAt && was !== before && before.words !== words) setAgain(n => n + 1);
        return;
      }
      // At work, a change half made is not read into the page.
      if (working) return;
      if (was.words !== words) setFound({ loadedAt, at: Date.now() });
      else if (was.late) setFound({ loadedAt, at: Date.now(), unsure: true });
    });
    return () => { gone = true; };
  }, [sessionId, path, loadedAt, state?.state, working, moved, over, again]); // eslint-disable-line react-hooks/exhaustive-deps
  return useMemo(() => !found || found.loadedAt !== loadedAt ? null
    : { at: found.at, since: began ?? found.loadedAt, ...found.unsure ? { unsure: true as const } : {} }, [found, loadedAt, began]);
}

/** What was done for a session's latest change, kept while the window lives: turning away and back does not read its page again under the person. */
const done = new Map<string, Done>();

/** Reads the page again after a Turn changed files, or says on the button that it is, or may be, behind (stale.ts). */
function useBehind(sessionId: string, edited: SceneProps["edited"], state: PreviewState | null, held: boolean, again: () => void): "mark" | "maybe" | null {
  let kept = done.get(sessionId);
  if (!kept) done.set(sessionId, kept = { reloaded: null, marked: null });
  const what = stale(edited ?? [], state, held, kept), at = latestOf(edited ?? []);
  useEffect(() => {
    if (!what) return;
    if (what === "reload") { kept.reloaded = at; again(); } else kept.marked = at;
  }, [what, at]); // eslint-disable-line react-hooks/exhaustive-deps
  return what === "reload" ? null : what;
}

/** What each session's preview showed last, while the window lives: come back to, it shows that again. */
const lastShown = new Map<string, number>();

export function PreviewTab({ props, port, setPort, unseen = false }: { props: SceneProps; port: number | null; setPort(port: number): void; unseen?: boolean }) {
  const io = useIO(), { preview } = io;
  const processes = useSteadyRead("scene.processes", {});
  // The agent's first, then what the person started in the terminal. The one shown does not give way to another that appears.
  const services = [...processes.data?.services ?? []].sort((a, b) => Number(a.by === "terminal") - Number(b.by === "terminal"));
  const [state, setState] = useState<PreviewState | null>(null);
  const before = lastShown.get(props.sessionId) ?? null;
  // Where no port has been said, a page they have typed into is asked for again, not the first listed: coming back would lose what is in it.
  const typedOn = state?.typedAt && (state.port === FILES || services.some(service => service.port === state.port)) ? state.port : null;
  // A file shown is still what is looked at, whatever listens; a server, for as long as it is listed.
  const shownPort = port ?? typedOn ?? (before === FILES || services.some(service => service.port === before) ? before : services[0]?.port ?? (state?.port === FILES ? FILES : null));
  if (shownPort !== null) lastShown.set(props.sessionId, shownPort);
  const fromTerminal = services.find(service => service.port === shownPort)?.by === "terminal";

  const [width, setWidth] = useState<number | null>(390);
  const [size, setSize] = useState({ width: 0, height: 0 });
  /** While a picture stands in for the view. */
  const [still, setStill] = useState<Still | null>(null);
  const [picking, setPicking] = useState(false);
  const [hover, setHover] = useState<PickedElement | null>(null);
  const [picked, setPicked] = useState<{ element: PickedElement; pointed: ReturnType<typeof pointedFromElement> } | null>(null);
  const [menu, openMenu] = useFloating();
  const [which, openWhich] = useFloating();
  /** Asked before the page is opened in the person's own browser, and why it was not. */
  const [leaving, openLeaving] = useFloating();
  const [unopened, setUnopened] = useState<{ at: string; why: string } | null>(null);
  const [elsewhere, setElsewhere] = useState(false);
  // Why an address was refused is shown at once, the cursor being in the box, and again wherever it is pointed at or stood on.
  const [told, setTold] = useState(false);
  const [typed, setTyped] = useState<string | null>(null);
  const pane = useRef<HTMLDivElement>(null), frame = useRef<HTMLDivElement>(null), aside = useRef<HTMLDivElement>(null), picture = useRef<HTMLImageElement>(null);
  /** Read inside callbacks that outlive a drawing. */
  /** The application has said how the page stands: nothing is asked of it before, or a page typed into could be put aside unseen. */
  const known = state !== null;
  const now = useRef({ port: shownPort, width, picking: false, preview, known, unseen });
  Object.assign(now.current, { port: shownPort, width, preview, known, unseen });

  const show = useCallback(() => {
    const element = frame.current, { port: to, width: wide, picking: held, preview: view, known: said, unseen: under } = now.current;
    if (!element || !view || !said || under || to === null || held || isCovered()) return;
    // Inside the frame's edge, where the still is drawn too: nothing moves when one takes the other's place.
    const box = element.getBoundingClientRect(), rect = { x: box.x + element.clientLeft, y: box.y + element.clientTop, width: element.clientWidth, height: element.clientHeight };
    if (rect.width < 1 || rect.height < 1) return;
    setSize(old => old.width === rect.width && old.height === rect.height ? old : { width: rect.width, height: rect.height });
    view.show({ port: to, rect, width: wide });
  }, []);
  /** The view out of the way, its picture in its place before anything else is drawn over. */
  const away = useCallback(async () => {
    const view = now.current.preview, needed = () => now.current.picking || isCovered();
    const taken = await view?.still() ?? null;
    // Let go while the picture was being taken (two quick presses): the live page stays.
    if (!needed()) return;
    if (taken) {
      // Read before it is put in the page, then drawn under the view, and only then the view goes: no blank between them.
      const picture = new Image();
      picture.src = taken.image;
      await picture.decode().catch(() => undefined);
      setStill(taken);
      await drawn();
      if (!needed()) { setStill(null); return; }
    }
    await view?.hide();
  }, []);
  const back = useCallback(() => {
    if (now.current.picking || isCovered()) return;
    show();
    // The view first, over its picture; then the picture goes from under it.
    void drawn().then(() => { if (!now.current.picking && !isCovered()) setStill(null); });
  }, [show]);

  const onPicking = props.picking;
  useEffect(() => { if (!picking) return; onPicking?.(true); return () => onPicking?.(false); }, [picking, onPicking]);
  useEffect(() => registerView({ away, back }), [away, back]);
  useEffect(() => preview?.watch(setState), [preview]);
  useOpenAgain(state, processes.data, () => preview?.reload());
  const rewritten = useFileChanged(props.sessionId, state, props.turns, props.own?.activity === "working" || !!props.own?.helpersAtWork);
  const edited = useMemo(() => rewritten ? [...props.edited ?? [], rewritten] : props.edited, [props.edited, rewritten]);
  const behind = useBehind(props.sessionId, edited, state, picking || props.pointed?.kind === "preview", () => preview?.reload(true));
  useEvery(state?.state === "failed", () => preview?.reload());
  // Leaving the tab or the Session takes the view with it.
  useEffect(() => () => { void now.current.preview?.hide(); }, []);
  useUnderDialogs(props.covered);
  // Unseen under the conversation, its page is put away; seen again, it comes back.
  useEffect(() => { if (unseen) void now.current.preview?.hide(); else back(); }, [unseen, back]);
  // Where the frame is: whatever moves it changes its size or the size of what holds it.
  useEffect(() => {
    show();
    const observer = new ResizeObserver(show);
    if (frame.current) observer.observe(frame.current);
    if (pane.current) observer.observe(pane.current);
    window.addEventListener("resize", show);
    // A page that slides into place changes no size: where the frame came to rest is measured when it has stopped.
    document.addEventListener("animationend", show, true);
    return () => { observer.disconnect(); window.removeEventListener("resize", show); document.removeEventListener("animationend", show, true); };
  }, [show, shownPort, width, known]);

  const leave = useCallback(() => {
    now.current.picking = false;
    setPicking(false); setPicked(null); setHover(null);
    back();
  }, [back]);
  const pick = async () => {
    if (picking) return leave();
    now.current.picking = true;
    setPicking(true);
    await away();
  };
  const saying = !!picked && samePointed(picked.pointed, props.pointed);
  const box = saying && !props.away;
  useBoxed(props, box);
  const takeBack = useRef<() => void>(null);
  // Sent, or let go: the live page comes back.
  useEffect(() => { if (picked && !saying) leave(); }, [picked, saying, leave]);
  // The page loaded again by itself: the picture is of what is no longer there.
  useEffect(() => { if (state?.state === "loading" && now.current.picking) leave(); }, [state?.state, leave]);
  useEffect(() => {
    if (!picking || unseen) return;
    // With the box open this is its 取消; with nothing picked yet it only ends the picking, and what was written stays.
    const escape = (event: KeyboardEvent) => {
      // 229 and `isComposing`: the Esc is the input method's, dropping its candidates.
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      takeBack.current?.();
      props.point(null); leave();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [picking, unseen, leave, props]);

  const scale = still && picture.current?.clientWidth ? picture.current.clientWidth / still.width : 1;
  const point = (event: PointerEvent) => {
    const box = event.currentTarget.getBoundingClientRect();
    return { x: (event.clientX - box.x) / scale, y: (event.clientY - box.y) / scale };
  };
  // One question at a time; the latest place wins.
  const asking = useRef<{ busy: boolean; next: { x: number; y: number } | null }>({ busy: false, next: null });
  const look = async (at: { x: number; y: number }) => {
    asking.current.next = at;
    if (asking.current.busy || !preview) return;
    asking.current.busy = true;
    while (asking.current.next) {
      const where = asking.current.next;
      asking.current.next = null;
      const found = await preview.at(where);
      if (now.current.picking) setHover(found);
    }
    asking.current.busy = false;
  };
  const choose = async (event: PointerEvent) => {
    const found = await preview?.at(point(event));
    if (!found || !now.current.picking || shownPort === null) return;
    const pointed = pointedFromElement(address, still?.width ?? size.width, found);
    setPicked({ element: found, pointed });
    setHover(null);
    props.point(pointed);
  };

  // Where the view is: a page may have moved itself to another port of the session's, and is left there.
  // A file is called by its name: its address is this computer's own making.
  const at = shownPort === null ? "" : state?.port === FILES ? fileShown(state.path) : state?.port ? `localhost:${state.port}${state.path}` : shownPort === FILES ? "" : `localhost:${shownPort}/`;
  // Said of the page that was pressed on: gone with it, also when that page comes back.
  if (unopened && unopened.at !== at) setUnopened(null);
  const trouble = state?.state === "failed" ? state.message ?? "打不开这个地址。" : state?.message ?? null;
  const external = state?.external ?? null;

  // Which page it is the main process knows: none is named here.
  const opening = useRef(false);
  const openOutside = async (agreed: boolean) => {
    if (opening.current || !preview?.outside) return;
    opening.current = true;
    setUnopened(null);
    const answer = await preview.outside(agreed);
    opening.current = false;
    // Gone from the screen meanwhile: a question nobody sees would hold the view away.
    if (!pane.current) return;
    if (refused(answer)) setUnopened({ at, why: answer.message }); else if (answer === "ask") openLeaving(true);
  };
  const outsideButton = useRef<HTMLButtonElement>(null), question = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!leaving) return;
    const button = outsideButton.current;
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape" && !event.isComposing) { event.preventDefault(); openLeaving(false); } };
    // Its own button closes it by being pressed.
    const beside = (event: Event) => { const to = event.target as Node; if (!question.current?.contains(to) && !button?.contains(to)) openLeaving(false); };
    document.addEventListener("keydown", escape, true);
    document.addEventListener("pointerdown", beside, true);
    return () => {
      document.removeEventListener("keydown", escape, true);
      document.removeEventListener("pointerdown", beside, true);
      // Where the cursor was; a press on something else has taken it there.
      if (document.activeElement === document.body) button?.focus({ preventScroll: true });
    };
  }, [leaving, openLeaving]);

  const marked = picked?.element ?? hover;
  const address = typed ?? at;
  const go = () => {
    const to = readAddress(address, shownPort ?? -1);
    setTyped(null);
    // What cannot be read as a place here is another machine's: said, not silently put back.
    setElsewhere(!to && !!address.trim());
    setTold(!to && !!address.trim());
    if (!to || to.port < 0) return;
    props.chose?.();
    setPort(to.port);
    preview?.go(to);
  };
  // Beside the frame when there is room for the box, otherwise over the picture under what was picked.
  const beside = (aside.current?.clientWidth ?? 0) >= 248;
  // The server of the page that fails no longer listens: it can be asked for again. With nothing to look at at all, the button stands in the middle.
  // While others listen, only one seen listening here is taken to have stopped: another port may be nobody's of this session, or mistyped.
  const seen = served.get(props.sessionId) ?? new Set<number>();
  served.set(props.sessionId, seen);
  for (const service of services) seen.add(service.port);
  if (state?.state === "ready") startTrouble.delete(props.sessionId);
  const failed = state?.state === "failed" && state.port !== FILES ? state.port : null;
  const stopped = failed !== null && shownPort !== null && !!processes.data && !processes.data.unavailable && !processes.error
    && !services.some(service => service.port === failed) && (!services.length || seen.has(failed));
  // Nothing picked yet: the button says what to do, and pressed again calls it off.
  const aiming = picking && !picked, pickWords = aiming ? "点一下要改的地方" : "选取元素";

  if (!preview) return <p className="px-4 py-3 text-small text-text-secondary">这里看不了预览。</p>;
  return (
    <div className="@container flex min-h-0 flex-1 flex-col">
      {/* Short of room, what stands after the address goes to a second line: the narrowest window leaves this half 191px. */}
      <div className="relative flex min-h-12 flex-none flex-wrap items-center gap-x-1.5 gap-y-1 border-b border-border px-2.5 py-1">
        <IconButton compact label="后退" icon={<ArrowLeft aria-hidden="true" />} disabled={picking || shownPort === null} onClick={() => { props.chose?.(true); preview.back(); }} />
        <span className="relative flex-none">
          <IconButton compact label={props.found ? "重新读取，有新的" : behind === "mark" ? "重新读取，改过了" : behind ? "重新读取，可能改过了" : "重新读取"} icon={<RotateCw aria-hidden="true" />} disabled={picking || shownPort === null} onClick={() => props.found ? props.found() : preview.reload()} />
          {(behind || props.found) && <i aria-hidden="true" className="pointer-events-none absolute right-0.5 top-0.5 size-[7px] rounded-full bg-running" />}
        </span>
        <Why words={elsewhere ? notOurs : null} open={told && elsewhere} onOpenChange={setTold}>
          <input aria-label="地址" aria-invalid={elsewhere || undefined} value={address} spellCheck={false} disabled={picking} onChange={event => { setTyped(event.target.value); setElsewhere(false); }} onBlur={() => setTyped(null)}
            onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) go(); }}
            className={`h-8 min-w-16 flex-[1_1_64px] rounded-md border bg-transparent px-2.5 font-mono text-label outline-none ${elsewhere ? "border-destructive" : "border-border focus-visible:border-figure-rest"}`} />
        </Why>
        {/* The box only turns red to the eye: it is said once, too. */}
        {elsewhere && <span role="alert" className="sr-only">{notOurs}</span>}
        <div className="ml-auto flex max-w-full flex-none flex-wrap items-center justify-end gap-x-1.5 gap-y-1">
        {preview.outside && (
          <span className="relative flex-none">
            <IconButton ref={outsideButton} compact label="在浏览器里打开" icon={<ExternalLink aria-hidden="true" />} aria-haspopup="dialog" aria-expanded={leaving}
              disabled={picking || shownPort === null || state?.state !== "ready" || state.port === null || state.port === FILES} onClick={() => { if (leaving) openLeaving(false); else void openOutside(false); }} />
            {/* Its corner lies over the edge of the question under it. */}
            {leaving && <i aria-hidden="true" className="absolute left-1/2 top-[calc(100%+1px)] z-20 size-2.5 -translate-x-1/2 rotate-45 border-l border-t border-line-strong bg-popover" />}
          </span>
        )}
        {(services.length > 1 || fromTerminal || shownPort === FILES && services.length > 0) && (
          <DropdownMenu open={which} onOpenChange={openWhich}>
            <DropdownMenuTrigger asChild>
              <button type="button" aria-label="看哪个服务" disabled={picking} className="flex h-8 flex-none items-center gap-1.5 rounded-md px-2 text-label hover:bg-selected">
                {fromTerminal ? "终端里开的" : "服务"}<ChevronDown size={16} aria-hidden="true" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-[240px]">
              {services.map(service => (
                <DropdownMenuItem key={`${service.pid}:${service.port}`} onSelect={() => { props.chose?.(); setElsewhere(false); setPort(service.port); preview.go({ port: service.port, path: "/" }); }}>
                  <span className="flex-none font-mono">:{service.port}</span><span className="min-w-0 flex-1 truncate">{service.name}</span>
                  {service.by === "terminal" && <span className="flex-none text-text-secondary">终端里开的</span>}
                  {service.port === shownPort && <Check size={16} className="flex-none" aria-label="已选" />}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <DropdownMenu open={menu} onOpenChange={openMenu}>
          <DropdownMenuTrigger asChild>
            <button type="button" aria-label="画面宽度" disabled={picking} className="flex h-8 flex-none items-center gap-1.5 rounded-md px-2 text-label hover:bg-selected">
              <span>{width ?? "跟着窗口"}{width !== null && shownPort !== null && size.height > 0 && <span className="@max-[400px]:hidden"> × {size.height}</span>}</span><ChevronDown size={16} aria-hidden="true" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-[160px]">
            {widths.map(item => (
              <DropdownMenuItem key={item.name} onSelect={() => setWidth(item.value)}>
                <span className="min-w-0 flex-1">{item.name}</span>{item.value === width && <Check size={16} aria-label="已选" />}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <Button variant={picking ? "primary" : "secondary"} size="compact" aria-label={pickWords} title={aiming ? "再按一次取消" : pickWords} aria-pressed={picking} disabled={shownPort === null} className="flex-none" onClick={() => void pick()}><MousePointer2 aria-hidden="true" /><span className={aiming ? "" : "@max-[400px]:hidden"}>{pickWords}</span></Button>
        </div>
        {leaving && (
          <div ref={question} role="dialog" data-held aria-labelledby="outside-title" aria-describedby="outside-words"
            className="absolute right-3 top-full z-10 flex w-[min(420px,calc(100%-24px))] flex-col gap-3 rounded-lg bg-popover px-4 py-3.5 text-body leading-6 shadow-[var(--shadow-overlay)]">
            <strong id="outside-title" className="font-semibold">在你自己的浏览器里打开？</strong>
            <span id="outside-words">它能连外网，也可能读到你别的网页的登录。</span>
            <div className="flex justify-end gap-2.5">
              <Button autoFocus className="h-8 px-[18px] @max-[260px]:px-2.5" onClick={() => openLeaving(false)}>不打开</Button>
              <Button variant="primary" className="h-8 px-[18px] @max-[260px]:px-2.5" onClick={() => { openLeaving(false); void openOutside(true); }}>打开</Button>
            </div>
          </div>
        )}
      </div>
      {unopened && <NotDone className="flex-none border-b border-border px-4 py-1.5 text-label">{unopened.why}</NotDone>}
      {trouble && (
        // Above the frame, never in it: the view lies over whatever is drawn there.
        <div role="alert" className="flex flex-none flex-wrap items-center gap-2 border-b border-border px-4 py-1.5 text-label">
          {state?.state === "failed" && <X size={16} aria-hidden="true" className="flex-none text-destructive" />}
          <span className="min-w-0 truncate" title={external ?? undefined}>{trouble}{external && ` ${external}`}</span>
          {/* Only https leaves for the person's own browser. */}
          {external?.startsWith("https:") && <Button variant="secondary" size="compact" className="flex-none" onClick={() => io.openExternal(external)}>在浏览器里打开</Button>}
          {state?.state === "failed" && <Button variant="secondary" size="compact" className="flex-none" onClick={() => preview.reload()}>重试</Button>}
          {stopped && <StartButton props={props} words={seen.has(failed) ? restartWords(failed) : startWords} />}
        </div>
      )}
      <div ref={pane} className={`relative flex min-h-0 flex-1 p-3 ${shownPort === null ? "justify-center" : ""}`}>
        {shownPort === null ? processes.data && !processes.data.unavailable && !processes.error ? <NoService props={props} />
          : processes.data?.unavailable || processes.error ? <p className="self-start text-small">{processes.data?.unavailable ?? processes.error}</p> : <Reading className="self-start" /> : (<>
          <div aria-hidden="true" className="min-w-0 flex-1" />
          <div ref={frame} aria-label="预览画面" role="region" className="relative h-full max-w-full border border-border" style={{ width: width === null ? "100%" : width + 2 }}>
            {still && (
              <div className={`absolute inset-0 overflow-hidden ${picking && !picked ? "cursor-crosshair" : ""}`}
                onPointerMove={event => { if (picking && !picked) void look(point(event)); }} onPointerLeave={() => setHover(null)}
                onPointerUp={event => { if (picking && !picked && event.button === 0) void choose(event); }}>
                <img ref={picture} src={still.image} alt="定住的画面" draggable={false} className="block w-full" />
                {picking && marked && (
                  <>
                    <div aria-hidden="true" className="pointer-events-none absolute border-2 border-running" style={{ left: marked.rect.x * scale, top: marked.rect.y * scale, width: marked.rect.width * scale, height: marked.rect.height * scale }} />
                    <span className="pointer-events-none absolute max-w-full truncate bg-running px-1.5 font-mono text-label text-(--on-running)" style={{ left: marked.rect.x * scale, top: Math.max(0, marked.rect.y * scale - 20) }}>
                      {shownName(pointedFromElement("", still.width, marked))} {Math.round(marked.rect.width)} × {Math.round(marked.rect.height)}
                    </span>
                  </>
                )}
              </div>
            )}
          </div>
          {/* Room for the box: the picture moves left of centre before the box would have to lie over it. */}
          <div ref={aside} className="relative flex-1" style={{ minWidth: width === null ? 0 : `min(260px, max(0px, 100% - ${width + 2}px))` }}>
            {box && picked && beside && (
              <div className="absolute left-3 right-0 z-10" style={{ top: Math.min(Math.max(0, picked.element.rect.y * scale - 20), Math.max(0, (aside.current?.clientHeight ?? 0) - 130)) }}>
                <SayBox props={props} focus takeBack={takeBack} style={{ width: "min(292px, 100%)" }} />
              </div>
            )}
          </div>
        </>)}
        {box && picked && !beside && (
          <div className="absolute z-10" style={{ right: 16, top: picked.element.rect.y * scale > (pane.current?.clientHeight ?? 0) / 2 ? 16 : undefined, bottom: picked.element.rect.y * scale > (pane.current?.clientHeight ?? 0) / 2 ? undefined : 16 }}>
            <SayBox props={props} focus takeBack={takeBack} />
          </div>
        )}
      </div>
    </div>
  );
}

/** When 让它开起来 was pressed, and whether a Turn has been seen since: kept while the window lives, so that turning away and back does not ask twice. */
const startAsked = new Map<string, { at: number; seen: boolean }>();
/** For the Turn to show as under way, and, once one was seen, for a next one to follow it (words that waited their turn). */
const unseenMs = 30_000, seenMs = 5_000;

/** Whether the start of a service is still being waited for, how to say it was asked, and how to take that back. */
function useAskedToStart(sessionId: string, working: boolean): [boolean, () => void, () => void] {
  const [, draw] = useState(0);
  const redraw = useCallback(() => draw(count => count + 1), []);
  const was = useRef(working);
  let now = startAsked.get(sessionId);
  // While it works, and as it stops, the wait starts over from here.
  if (now && (working || was.current)) { now = { at: Date.now(), seen: true }; startAsked.set(sessionId, now); }
  was.current = working;
  const left = now && !working ? now.at + (now.seen ? seenMs : unseenMs) - Date.now() : null;
  if (left !== null && left <= 0) { startAsked.delete(sessionId); now = undefined; }
  useEffect(() => {
    if (left === null || left <= 0) return;
    const timer = setTimeout(redraw, left);
    return () => clearTimeout(timer);
  }, [now?.at, working, redraw]); // eslint-disable-line react-hooks/exhaustive-deps
  return [!!now, () => { startAsked.set(sessionId, { at: Date.now(), seen: working }); redraw(); }, () => { startAsked.delete(sessionId); redraw(); }];
}

/** Why the last asking was not sent, only to outlast the page reading itself again while it fails, which takes the button down and puts it up:
 * forgotten once the page is read, and not believed for other words or a minute later. */
const startTrouble = new Map<string, { why: string; words: string; at: number }>();

/** Asks for the server, in the words the person would have typed. */
function StartButton({ props, words = startWords }: { props: SceneProps; words?: string }) {
  const io = useIO(), working = io.useWorking(), tell = io.useTell();
  const [waiting, asked, takeBack] = useAskedToStart(props.sessionId, working);
  const [trouble, setTrouble] = useState(() => {
    const kept = startTrouble.get(props.sessionId);
    return kept && kept.words === words && Date.now() - kept.at < 60_000 ? kept.why : null;
  });
  const start = async () => {
    if (waiting) return;
    setTrouble(null);
    startTrouble.delete(props.sessionId);
    asked();
    const failure = await tell(words);
    if (failure === null) return;
    takeBack();
    startTrouble.set(props.sessionId, { why: failure, words, at: Date.now() });
    setTrouble(failure);
  };
  return <>
    {/* No button where nothing can be said: offline, not permitted, or the Session is not one to talk to. */}
    {!props.sayBlocked && <Button variant="primary" size="compact" className={`flex-none ${dimmed}`} aria-disabled={waiting || undefined} aria-busy={waiting || undefined} onClick={() => void start()}>
      {waiting && <LoaderCircle aria-hidden="true" className="animate-spin" />}让它开起来
    </Button>}
    {trouble && <NotDone className="text-small">{trouble}</NotDone>}
  </>;
}

/** Nothing to look at yet. */
function NoService({ props }: { props: SceneProps }) {
  return (
    <div className="flex flex-col items-center gap-3 self-start">
      <p className="text-small">还没有能看的服务</p>
      <StartButton props={props} />
    </div>
  );
}
