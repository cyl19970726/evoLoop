/**
 * 预览: an empty frame here, the native view over it. Whatever has to lie on top first takes a picture of the view and puts that in its place.
 * Picking an element is done on such a picture: the page under it gets no events and cannot draw over the mark.
 */
import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, IconButton } from "@evoloop/ui";
import { ArrowLeft, Check, ChevronDown, ExternalLink, MousePointer2, RotateCw } from "lucide-react";
import { readAddress } from "./address";
import type { SceneProps } from "../session/slot";
import { coverPreview, isCovered, registerView, useFloating } from "./cover";
import { refused, useIO, type Preview, type PreviewState } from "./io";
import { shownName } from "../../../shared/pointed";
import { pointedFromElement, samePointed, type PickedElement } from "./pointed";
import { SayBox, useBoxed } from "./SayBox";
import { useEvery, useSteadyRead } from "./steady";

const widths = [{ value: 390, name: "手机 390" }, { value: 768, name: "平板 768" }, { value: null, name: "跟着窗口" }] as const;
type Still = NonNullable<Awaited<ReturnType<Preview["still"]>>>;
/** When what was just asked to be drawn is on the screen. */
const drawn = () => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));

export function PreviewTab({ props, port, setPort }: { props: SceneProps; port: number | null; setPort(port: number): void }) {
  const io = useIO(), { preview } = io;
  const processes = useSteadyRead("scene.processes", {});
  // The agent's first, then what the person started in the terminal. The one shown does not give way to another that appears.
  const services = [...processes.data?.services ?? []].sort((a, b) => Number(a.by === "terminal") - Number(b.by === "terminal"));
  const last = useRef<number | null>(null);
  const shownPort = port ?? (services.some(service => service.port === last.current) ? last.current : services[0]?.port ?? null);
  last.current = shownPort;
  const fromTerminal = services.find(service => service.port === shownPort)?.by === "terminal";

  const [width, setWidth] = useState<number | null>(390);
  const [state, setState] = useState<PreviewState | null>(null);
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
  const [typed, setTyped] = useState<string | null>(null);
  const pane = useRef<HTMLDivElement>(null), frame = useRef<HTMLDivElement>(null), aside = useRef<HTMLDivElement>(null), picture = useRef<HTMLImageElement>(null);
  /** Read inside callbacks that outlive a drawing. */
  const now = useRef({ port: shownPort, width, picking: false, preview });
  Object.assign(now.current, { port: shownPort, width, preview });

  const show = useCallback(() => {
    const element = frame.current, { port: to, width: wide, picking: held, preview: view } = now.current;
    if (!element || !view || to === null || held || isCovered()) return;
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

  useEffect(() => registerView({ away, back }), [away, back]);
  useEffect(() => preview?.watch(setState), [preview]);
  useEvery(state?.state === "failed", () => preview?.reload());
  // Leaving the tab or the Session takes the view with it.
  useEffect(() => () => { void now.current.preview?.hide(); }, []);
  // A dialog or an enlarged picture anywhere in the application floats over the pane, and the view would lie on top of it.
  const [floating, setFloating] = useState(false);
  useEffect(() => {
    // The preview's own question (`data-held`) has put the view away itself.
    const look = () => setFloating(!!document.querySelector("[role=dialog]:not([data-held]),[role=alertdialog]"));
    // They are put at the end of the body and taken from it.
    const observer = new MutationObserver(look);
    observer.observe(document.body, { childList: true });
    look();
    return () => observer.disconnect();
  }, []);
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
  }, [show, shownPort, width]);
  useEffect(() => {
    if (!props.covered && !floating) return;
    const holding = coverPreview();
    return () => { void holding.then(release => release()); };
  }, [props.covered, floating]);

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
    if (!picking) return;
    // With the box open this is its 取消; with nothing picked yet it only ends the picking, and what was written stays.
    const escape = (event: KeyboardEvent) => {
      // 229 and `isComposing`: the Esc is the input method's, dropping its candidates.
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      takeBack.current?.();
      props.point(null); leave();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [picking, leave, props]);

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
  const at = shownPort === null ? "" : state?.port ? `localhost:${state.port}${state.path}` : `localhost:${shownPort}/`;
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
    const to = readAddress(address, shownPort ?? 0);
    setTyped(null);
    // What cannot be read as a place here is another machine's: said, not silently put back.
    setElsewhere(!to && !!address.trim());
    if (!to || !to.port) return;
    setPort(to.port);
    preview?.go(to);
  };
  // Beside the frame when there is room for the box, otherwise over the picture under what was picked.
  const beside = (aside.current?.clientWidth ?? 0) >= 248;

  if (!preview) return <p className="px-4 py-3 text-small text-text-secondary">这里看不了预览。</p>;
  return (
    <div className="@container flex min-h-0 flex-1 flex-col">
      {/* Short of room, what stands after the address goes to a second line: the narrowest window leaves this half 191px. */}
      <div className="relative flex min-h-11 flex-none flex-wrap items-center gap-x-1.5 gap-y-1 border-b border-border px-2.5 py-1">
        <IconButton compact label="后退" icon={<ArrowLeft aria-hidden="true" />} disabled={picking || shownPort === null} onClick={() => preview.back()} />
        <IconButton compact label="重新读取" icon={<RotateCw aria-hidden="true" />} disabled={picking || shownPort === null} onClick={() => preview.reload()} />
        <input aria-label="地址" value={address} spellCheck={false} disabled={picking} onChange={event => { setTyped(event.target.value); setElsewhere(false); }} onBlur={() => setTyped(null)}
          onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) go(); }}
          className="h-7 min-w-16 flex-[1_1_64px] rounded-md border border-border bg-transparent px-2.5 font-mono text-label outline-none focus-visible:border-figure-rest" />
        <div className="ml-auto flex max-w-full flex-none flex-wrap items-center justify-end gap-x-1.5 gap-y-1">
        {preview.outside && (
          <span className="relative flex-none">
            <IconButton ref={outsideButton} compact label="在浏览器里打开" icon={<ExternalLink aria-hidden="true" />} aria-haspopup="dialog" aria-expanded={leaving}
              disabled={picking || shownPort === null || state?.state !== "ready" || state.port === null} onClick={() => { if (leaving) openLeaving(false); else void openOutside(false); }} />
            {/* Its corner lies over the edge of the question under it. */}
            {leaving && <i aria-hidden="true" className="absolute left-1/2 top-[calc(100%+1px)] z-20 size-2.5 -translate-x-1/2 rotate-45 border-l border-t border-line-strong bg-card" />}
          </span>
        )}
        {(services.length > 1 || fromTerminal) && (
          <DropdownMenu open={which} onOpenChange={openWhich}>
            <DropdownMenuTrigger asChild>
              <button type="button" aria-label="看哪个服务" disabled={picking} className="flex h-8 flex-none items-center gap-1.5 rounded-md px-2 text-label hover:bg-selected">
                {fromTerminal ? "终端里开的" : "服务"}<ChevronDown size={12} aria-hidden="true" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-[240px]">
              {services.map(service => (
                <DropdownMenuItem key={`${service.pid}:${service.port}`} onSelect={() => { setElsewhere(false); setPort(service.port); preview.go({ port: service.port, path: "/" }); }}>
                  <span className="flex-none font-mono">:{service.port}</span><span className="min-w-0 flex-1 truncate">{service.name}</span>
                  {service.by === "terminal" && <span className="flex-none text-text-secondary">终端里开的</span>}
                  {service.port === shownPort && <Check size={13} className="flex-none" aria-label="已选" />}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <DropdownMenu open={menu} onOpenChange={openMenu}>
          <DropdownMenuTrigger asChild>
            <button type="button" aria-label="画面宽度" disabled={picking} className="flex h-8 flex-none items-center gap-1.5 rounded-md px-2 text-label hover:bg-selected">
              <span>{width ?? "跟着窗口"}{width !== null && shownPort !== null && size.height > 0 && <span className="@max-[400px]:hidden"> × {size.height}</span>}</span><ChevronDown size={12} aria-hidden="true" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-[160px]">
            {widths.map(item => (
              <DropdownMenuItem key={item.name} onSelect={() => setWidth(item.value)}>
                <span className="min-w-0 flex-1">{item.name}</span>{item.value === width && <Check size={13} aria-label="已选" />}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <Button variant={picking ? "primary" : "secondary"} size="compact" aria-label="选取元素" title="选取元素" aria-pressed={picking} disabled={shownPort === null} className="flex-none" onClick={() => void pick()}><MousePointer2 aria-hidden="true" /><span className="@max-[400px]:hidden">选取元素</span></Button>
        </div>
        {leaving && (
          <div ref={question} role="dialog" data-held aria-labelledby="outside-title" aria-describedby="outside-words"
            className="absolute right-3 top-full z-10 flex w-[min(420px,calc(100%-24px))] flex-col gap-3 rounded-lg bg-card px-4 py-3.5 text-body leading-[1.6] shadow-[var(--shadow-overlay)]">
            <strong id="outside-title" className="font-semibold">在你自己的浏览器里打开？</strong>
            <span id="outside-words">那边没有预览这层隔离：这一页能连外网，也可能读到本机别的网页存下的登录信息。</span>
            <div className="flex justify-end gap-2.5">
              <Button autoFocus className="h-[34px] px-[18px] @max-[260px]:px-2.5" onClick={() => openLeaving(false)}>不打开</Button>
              <Button variant="primary" className="h-[34px] px-[18px] @max-[260px]:px-2.5" onClick={() => { openLeaving(false); void openOutside(true); }}>打开</Button>
            </div>
          </div>
        )}
      </div>
      {elsewhere && <p role="alert" className="flex-none border-b border-border px-4 py-1.5 text-label text-warning">只能看这个会话在本机开的服务。</p>}
      {unopened && <p role="alert" className="flex-none border-b border-border px-4 py-1.5 text-label text-warning">{unopened.why}</p>}
      {trouble && (
        // Above the frame, never in it: the view lies over whatever is drawn there.
        <div role="alert" className="flex flex-none items-center gap-2 border-b border-border px-4 py-1.5 text-label text-warning">
          <span className="min-w-0 truncate" title={external ?? undefined}>{trouble}{external && ` ${external}`}</span>
          {/* Only https leaves for the person's own browser. */}
          {external?.startsWith("https:") && <Button variant="secondary" size="compact" className="flex-none" onClick={() => io.openExternal(external)}>在浏览器里打开</Button>}
          {state?.state === "failed" && <Button variant="secondary" size="compact" className="flex-none" onClick={() => preview.reload()}>再试一次</Button>}
        </div>
      )}
      <div ref={pane} className={`relative flex min-h-0 flex-1 p-3 ${shownPort === null ? "justify-center" : ""}`}>
        {shownPort === null ? <p className="self-start text-small text-text-secondary">{processes.data?.unavailable ?? processes.error ?? (processes.data ? "它还没开能看的服务。" : "正在读…")}</p> : (<>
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
                    <span className="pointer-events-none absolute max-w-full truncate bg-running px-1.5 font-mono text-label text-black" style={{ left: marked.rect.x * scale, top: Math.max(0, marked.rect.y * scale - 20) }}>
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
