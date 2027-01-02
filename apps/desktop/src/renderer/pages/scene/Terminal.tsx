/**
 * 终端: at the left what the agent has run and what it is serving, and the person's own terminals; at the right the output of the chosen command,
 * and under it the person's terminal.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, IconButton } from "@evoloop/ui";
import { LoaderCircle, Plus, RotateCw, X } from "lucide-react";
import type { SceneCommand } from "@evoloop/contracts/scene";
import type { SceneProps } from "../session/slot";
import { NotDone } from "../../shell/NotDone";
import { CommandList, grouped, OnOld, Runs, Typed, type Group } from "./Commands";
import { oldTooOf, type OldToo } from "./old-too";
import { wordsOf } from "./command-name";
import { Why } from "../../shell/Why";
import type { Placed } from "./diff";
import { refused, useIO, type TerminalInfo, type Terminals } from "./io";
import { useLines, within, type Range } from "./lines";
import { linksOn } from "./links";
import { lineLimit, Rest, useWhole } from "./long";
import { plain } from "./plain";
import { pointedFromTerminal, samePointed } from "./pointed";
import { Rows } from "./Rows";
import { SayBox, useBoxed } from "./SayBox";
import { pasteable } from "./paste";
import { useEvery, useMoved, useSteadyRead } from "./steady";
import { Reading } from "../../shell/Reading";

/** What can be typed into a new terminal for the person (contracts/terminal.ts): one line without control characters, 2000 at most. */
export const rerunnable = (command: string): boolean => { const line = command.trim(); return !!line && line.length <= 2000 && !/[\u0000-\u001f\u007f]/.test(line); };

interface Line { at: number; text: string }
const height = () => 24, key = (line: Line) => String(line.at), place = (line: Line): Placed => ({ group: "", kind: "line", text: line.text, number: line.at });

/** As long as the main process refuses typing after a loss. */
const quietMs = 1000;

function Output({ props, command, group, choose, again, old }: { props: SceneProps; command: SceneCommand; group: Group; choose(entry: string): void; again: (() => void) | null; old: OldToo | null }) {
  const io = useIO(), zone = io.useZone();
  const [got, setGot] = useState<{ of: string; lines: Line[]; cut: boolean; trouble: string | null } | null>(null);
  const [pick, setPick] = useState<{ range: Range; lines: Line[]; pointed: ReturnType<typeof pointedFromTerminal>; focus: boolean } | null>(null);
  const saying = !!pick && pick.range.group === command.entryId && samePointed(pick.pointed, props.pointed);
  const box = saying && !props.away;
  useBoxed(props, box);
  const { turnId, nativeItemId, entryId, state, endedAt } = command;
  const latest = useRef(io.command);
  latest.current = io.command;
  const [retry, setRetry] = useState(0);
  useEvery(!!got?.trouble, () => setRetry(count => count + 1));
  useEffect(() => {
    if (!turnId || !nativeItemId) return;
    let here = true, timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      const result = await latest.current(turnId, nativeItemId);
      if (!here) return;
      setGot(refused(result) ? { of: entryId, lines: [], cut: false, trouble: result.message }
        : { of: entryId, lines: plain(result.output).map((text, at) => ({ at: at + 1, text })), cut: result.cut, trouble: null });
      // One that still runs is read again while it is looked at.
      if (state === "running") timer = setTimeout(() => void read(), 2000);
    };
    void read();
    return () => { here = false; clearTimeout(timer); };
  }, [turnId, nativeItemId, entryId, state, endedAt, retry]);

  const lines = saying ? pick.lines : got?.of === command.entryId ? got.lines : [];
  const { handlers } = useLines((range, byNumber) => {
    const pointed = pointedFromTerminal(command.command, lines.slice(range.from - 1, range.to).map(line => line.text).join("\n"));
    setPick({ range: { ...range, group: command.entryId }, lines, pointed, focus: byNumber });
    props.point(pointed);
  });
  const chosen = saying ? pick.range : null;
  const { isCut, show, whole } = useWhole<number>();
  const render = useCallback((line: Line) => (
    <div data-line={line.at} data-group={command.entryId}
      className={`flex h-full select-text whitespace-pre px-4 text-caption leading-6 ${within(chosen, command.entryId, line.at) ? "bg-[color-mix(in_srgb,var(--running)_26%,transparent)]" : ""}
        ${/^\s*[✓✔]/.test(line.text) ? "text-[var(--role-green)]" : /^\s*[✗✖✘]/.test(line.text) ? "text-destructive" : "text-text-secondary"}`}>
      {isCut(line.at, line.text) ? <>{line.text.slice(0, lineLimit)}<Rest length={line.text.length} show={() => show(line.at)} /></> : line.text || " "}
    </div>
  ), [chosen, command.entryId, whole]); // eslint-disable-line react-hooks/exhaustive-deps
  const width = useMemo(() => lines.reduce((widest, line) => Math.max(widest, whole.has(line.at) ? line.text.length : Math.min(line.text.length, lineLimit)), 0), [lines, whole]);
  const say = box && pick ? <div className="sticky left-0 flex justify-end pr-4"><SayBox props={props} focus={pick.focus} /></div> : null;

  return (
    <section aria-label="命令的输出" className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-12 flex-none flex-wrap items-center gap-x-2 border-b border-border py-1.5 pl-4 pr-2.5">
        <h3 className={`min-w-0 truncate ${group.mono ? "font-mono text-caption" : "text-label"}`} title={group.name}>{group.name}</h3>
        <Runs group={group} run={command} zone={zone} choose={choose} />
        {again && <Button variant="secondary" size="compact" className="ml-auto" onClick={event => { if (event.detail < 2) again(); }}><RotateCw aria-hidden="true" /><span className="@max-[560px]:sr-only">重跑</span></Button>}
      </div>
      <Typed key={entryId} words={wordsOf(command)} />
      {old && <OnOld key={`old-${entryId}`} {...old} />}
      {!turnId || !nativeItemId ? <p className="px-4 py-3 text-small text-text-secondary">这条命令的输出读不到。</p>
        : got?.of !== command.entryId ? <div className="px-4 py-3"><Reading what="正在读输出" /></div>
        : got.trouble ? <NotDone className="px-4 py-3 text-small">{got.trouble}</NotDone>
        : <div className="flex min-h-0 flex-1 flex-col" {...handlers}>
            {got.cut && <p className="flex-none px-4 pt-1.5 text-label">只有末尾的部分</p>}
            <Rows key={command.entryId} label="输出内容" items={lines} keyOf={key} heightOf={height} placeOf={place} render={render} width={width} under={say ? { key: String(pick!.range.to), node: say } : null} />
          </div>}
    </section>
  );
}

/**
 * The library writes style elements of its own, and the page's policy lets in only those that carry its number. They get it here, so the policy
 * stays as it is.
 */
function numbered<T>(work: () => T): T {
  const nonce = document.querySelector<HTMLMetaElement>('meta[name="csp-nonce"]')?.content, make = document.createElement;
  if (!nonce) return work();
  document.createElement = function (this: Document, ...args: Parameters<Document["createElement"]>) {
    const element = make.apply(this, args);
    if (args[0].toLowerCase() === "style") element.nonce = nonce;
    return element;
  } as Document["createElement"];
  try { return work(); } finally { document.createElement = make; }
}

/**
 * The library colours some text (a program's own exact colours) by writing a `style` attribute, which the page's policy refuses. The same set
 * through the element's style is let in. This reaches inside the library, whose version is pinned; a browser test holds it.
 */
function coloured(screen: object): void {
  const factory = (screen as { _core?: { _renderService?: { _renderer?: { value?: { _rowFactory?: { _addStyle?(element: HTMLElement, style: string): void } } } } } })
    ._core?._renderService?._renderer?.value?._rowFactory;
  if (factory?._addStyle) factory._addStyle = (element, style) => { element.style.cssText += `${style};`; };
}

/** What the line at the top of a terminal shows of its connection. */
interface Held { id: string; state: string; slow: boolean }

/** The colours of the live screen, from the palette. The dark ones leave a program's sixteen colours as the screen draws them. */
function terminalColours(colour: (name: string) => string): Record<string, string> {
  const colours: Record<string, string> = { background: colour("--terminal-background"), foreground: colour("--text"), selectionBackground: colour("--terminal-selection") };
  if (colour("--terminal-cursor")) Object.assign(colours, { cursor: colour("--terminal-cursor"), cursorAccent: colour("--terminal-cursor-ink") });
  for (const name of ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"]) {
    const bright = `bright${name[0]!.toUpperCase()}${name.slice(1)}`;
    if (colour(`--ansi-${name}`)) colours[name] = colour(`--ansi-${name}`);
    if (colour(`--ansi-bright-${name}`)) colours[bright] = colour(`--ansi-bright-${name}`);
  }
  return colours;
}

function Screen({ terminals, terminal, picked, typed, open, held, called, leaveCursor }: { terminals: Terminals; terminal: TerminalInfo; picked(text: string): void; typed(): void; open(url: string): void; held(now: Held): void
  called: number; leaveCursor: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const cursor = useRef<{ focus(): void } | null>(null), left = useRef(leaveCursor);
  left.current = leaveCursor;
  // Pressed for, one that is already up has the cursor as one just put up does.
  useEffect(() => { cursor.current?.focus(); }, [called]);
  const [state, setState] = useState<{ state: string; code?: number; reason?: string }>({ state: "connecting" });
  // How the command it was opened for ended, and what the network did to something typed.
  const [ran, setRan] = useState<number | null>(null);
  const [lost, setLost] = useState<{ maybe: boolean } | null>(null);
  // After something was lost, what is typed at once is thrown away too, until a pause; and the line the shell is on may hold part of it.
  const [shut, setShut] = useState(false);
  const [half, setHalf] = useState(false);
  const [slow, setSlow] = useState(false);
  const [failed, setFailed] = useState(false);
  const latest = useRef({ picked, typed, open });
  latest.current = { picked, typed, open };
  const { id } = terminal;
  useEffect(() => held({ id, state: state.state, slow }), [held, id, state.state, slow]);
  useEffect(() => {
    let gone = false, leave = () => {};
    void (async () => {
      const [{ Terminal }, { FitAddon }] = await Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit"), import("@xterm/xterm/css/xterm.css")]);
      const element = host.current;
      if (gone || !element) return;
      const colour = (name: string) => getComputedStyle(element).getPropertyValue(name).trim();
      const screen = new Terminal({ fontFamily: colour("--font-mono") || "monospace", fontSize: 12, scrollback: 50_000, cursorBlink: true,
        theme: terminalColours(colour) });
      // The screen paints its own colours: again when the appearance changes, and on white, whatever a program asks for is kept readable.
      const paint = () => { screen.options.theme = terminalColours(colour); screen.options.minimumContrastRatio = document.documentElement.dataset.theme === "light" ? 4.5 : 1; };
      paint();
      const painted = new MutationObserver(paint);
      painted.observe(document.documentElement, { attributeFilter: ["data-theme"] });
      const fit = new FitAddon();
      screen.loadAddon(fit);
      numbered(() => screen.open(element));
      coloured(screen);
      // A link whose address is not what is read is not one: left as plain words.
      screen.parser.registerOscHandler(8, () => true);
      screen.registerLinkProvider(linksOn(screen, url => latest.current.open(url)));
      fit.fit();
      // What was kept is sent again with the questions programs once asked in it. The screen answers them as it reads; those answers are not
      // the person's and are held back until it has read all of it. What the person types, pastes or composes meanwhile goes through: the
      // screen marks it so, just before it hands it over. Without the mark (another version of it) everything is held back, as the answers must be.
      let replaying = 0, byHand = false;
      (screen as unknown as { _core?: { coreService?: { onUserInput?(listener: () => void): void } } })._core?.coreService?.onUserInput?.(() => { byHand = true; });
      screen.onData(data => { const typed = byHand; byHand = false; if (!replaying || typed) terminals.input(id, data); });
      // The same second the main process waits for: every key within it starts it again.
      let closed: ReturnType<typeof setTimeout> | undefined;
      const close = () => { clearTimeout(closed); setShut(true); closed = setTimeout(() => { closed = undefined; setShut(false); }, quietMs); };
      const off = terminals.watch(id, event => {
        if (event.kind === "data" && event.replayed) { replaying += 1; screen.write(event.bytes, () => { replaying -= 1; }); }
        else if (event.kind === "data") screen.write(event.bytes);
        else if (event.kind === "reset") screen.reset();
        else if (event.kind === "command") setRan(event.code);
        // What is thrown away afterwards surely did not go; that does not settle what may have got there before it.
        else if (event.kind === "unsent") { setLost(before => ({ maybe: event.maybe || !!before?.maybe })); close(); }
        else if (event.kind === "halfLine") setHalf(true);
        else if (event.kind === "slow") setSlow(event.waiting);
        else setState(event);
      });
      terminals.resize(id, screen.cols, screen.rows);
      screen.onResize(size => terminals.resize(id, size.cols, size.rows));
      const released = () => { if (screen.hasSelection() && screen.getSelection().trim()) latest.current.picked(screen.getSelection()); };
      element.addEventListener("pointerup", released);
      // A key or a paste here is for the shell: the person has gone on. By the key itself, since the screen also sends things nobody typed.
      // While it takes nothing, a key only starts the second again. Enter and Ctrl-C leave the shell on a line of its own.
      const goneOn = () => { if (closed) return close(), false; setLost(null); return true; };
      const pressed = (event: KeyboardEvent) => {
        if (event.metaKey || ["Shift", "Control", "Alt", "Meta", "CapsLock"].includes(event.key)) return;
        if (goneOn() && (event.key === "Enter" && !event.isComposing || event.ctrlKey && event.key.toLowerCase() === "c")) setHalf(false);
        latest.current.typed();
      };
      // The screen would hand on the clipboard as it is: taken here, ahead of its own listeners, and cleaned first.
      const pasted = (event: ClipboardEvent) => {
        event.preventDefault(); event.stopPropagation();
        goneOn(); latest.current.typed();
        const text = pasteable(event.clipboardData?.getData("text/plain") ?? "");
        if (text) screen.paste(text);
      };
      element.addEventListener("keydown", pressed, true);
      element.addEventListener("paste", pasted, true);
      const observer = new ResizeObserver(() => { if (element.clientHeight) fit.fit(); });
      observer.observe(element);
      cursor.current = screen;
      if (!left.current) screen.focus();
      leave = () => {
        cursor.current = null;
        clearTimeout(closed);
        off(); observer.disconnect(); painted.disconnect(); screen.dispose();
        element.removeEventListener("pointerup", released); element.removeEventListener("keydown", pressed, true); element.removeEventListener("paste", pasted, true);
      };
    })().catch(() => { if (!gone) setFailed(true); });
    return () => { gone = true; leave(); };
  }, [terminals, id]);
  return (
    <>
      {state.state === "exited" ? <p role="status" className="flex-none px-4 py-1 text-small">已经结束{state.code === undefined ? "" : `（退出码 ${state.code}）`}{state.reason ? `：${state.reason}` : ""}</p>
        : state.reason ? <p role="status" className="flex-none px-4 py-1 text-small">{state.reason}</p>
        : ran !== null && <p role="status" className="flex-none px-4 py-1 text-small">要跑的那条命令结束了（退出码 {ran}）</p>}
      {lost && <p role="alert" className="flex-none px-4 py-1 text-small">{lost.maybe ? "刚才打的可能没送到" : "刚才打的没送到"}{shut && "，停一秒再打"}</p>}
      {half && <p role="alert" className="flex-none px-4 py-1 text-small">这一行可能不完整</p>}
      {failed && <NotDone className="px-4 py-2 text-small">终端画面打不开。</NotDone>}
      {/* Its keys are its own: Esc and the digits too. */}
      <div ref={host} data-takes-keys="" className="min-h-0 flex-1 overflow-hidden bg-(--terminal-background) py-1 pl-3" />
    </>
  );
}

function Mine({ on, name, ended, onClick }: { on: boolean; name: string; ended: boolean; onClick(): void }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} title={name} className={`flex h-8 w-full flex-none items-center gap-2 rounded-md px-2 text-left ${on ? "bg-selected" : "hover:bg-selected"}`}>
      <span aria-hidden="true" className="flex size-4 flex-none items-center justify-center"><span className={`size-2 rounded-full ${ended ? "border-[1.5px] border-idle" : "bg-done"}`} /></span>
      <span className="min-w-0 flex-1 truncate text-small">{name}</span>
      {ended && <span className="flex-none text-label text-muted-foreground">已经结束</span>}
    </button>
  );
}

export function TerminalTab({ props, port, called = 0, leaveCursor = false }: { props: SceneProps; port(port: number): void; called?: number; leaveCursor?: boolean }) {
  // The terminals of the list at the left, pressed, the same way as the tab.
  const [listed, setListed] = useState(0);
  const io = useIO(), { terminals } = io;
  const read = useSteadyRead("scene.processes", {});
  const [mine, setMine] = useState<TerminalInfo[]>([]);
  const [shown, setShown] = useState<{ command: string | null; run: string | null; until?: string | null; terminal: string | null }>({ command: null, run: null, terminal: null });
  const [trouble, setTrouble] = useState<string | null>(null);
  const [said, setSaid] = useState<ReturnType<typeof pointedFromTerminal> | null>(null);
  const shellBox = !!said && samePointed(said, props.pointed) && !props.away;
  useBoxed(props, shellBox);

  // Why none can be opened here. Not yet known until the list has been answered once, and nothing is offered before that.
  const [off, setOff] = useState<string | null | undefined>(undefined);
  const [unlisted, setUnlisted] = useState<string | null>(null);

  const list = useRef(terminals);
  list.current = terminals;
  const relist = useCallback(async () => {
    const result = await list.current?.list();
    if (!result) return;
    if (refused(result)) return setUnlisted(result.message);
    setUnlisted(null);
    setOff("off" in result ? result.off : null);
    setMine("off" in result ? [] : result);
  }, []);
  useEffect(() => { void relist(); }, [relist, read.data]);
  useEvery(unlisted !== null, () => void relist());
  useMoved(() => void relist());

  const zone = io.useZone();
  const groups = useMemo(() => grouped(read.data?.commands ?? []), [read.data]);
  const services = (read.data?.services ?? []).filter(service => service.by === "session");
  // Both stay: the latest command above, the person's terminal below.
  const group = groups.find(item => item.key === shown.command) ?? groups[0];
  // An earlier run stays the one looked at while it is listed; else the latest, also as more of them come.
  const check = read.data?.check ?? null;
  const told = (of: Group) => of.runs.findLast(run => oldTooOf(check, run));
  const command = group && (group.runs.find(run => run.entryId === shown.run && (!shown.until || shown.until === group.runs.at(-1)!.entryId)) ?? group.runs.at(-1)!);
  // A line the old code was tried against ends on that run, which says nothing of it: pressed, the line opens the one on the code. Only a press
  // does this, so that nothing turns under one who is reading; and a run that comes after takes over.
  const openLine = (key: string) => {
    const of = groups.find(item => item.key === key)!, last = of.runs.at(-1)!, run = last.check === false && last.state !== "running" ? told(of) : undefined;
    setShown(now => ({ ...now, command: key, run: run && run !== last ? run.entryId : null, until: last.entryId }));
  };
  const terminal = mine.find(item => item.id === shown.terminal) ?? mine[0];
  const [held, setHeld] = useState<Held | null>(null);
  // One taken elsewhere is watched afresh, as turning away from it and back would.
  const [again, setAgain] = useState(0);
  const of = held && held.id === terminal?.id ? held : null;
  const waiting = of?.state === "lost" ? "正在接回" : of?.slow ? "网络慢，正在等" : null;

  const opening = useRef(false);
  const open = async (run?: string) => {
    if (!terminals || opening.current) return;
    opening.current = true;
    setTrouble(null);
    const result = await terminals.open(run).finally(() => { opening.current = false; });
    if (refused(result)) return setTrouble(result.message);
    setShown(now => ({ ...now, terminal: result.id }));
    await relist();
  };
  // What closing would end with it is said before; with nothing inside it closes at once.
  const [closing, setClosing] = useState<{ id: string; said: string } | null>(null);
  const askToClose = async (id: string) => {
    const found = await terminals?.running(id);
    if (!found) return;
    if (refused(found)) return setClosing({ id, said: `读不到里面还有什么在跑（${found.message}）。关掉会一起停。` });
    if (!found.length) return close(id);
    setClosing({ id, said: `里面还在跑：${found.map(item => `${item.name}（进程 ${item.pid}）`).join("、")}。关掉会一起停。` });
  };
  const close = async (id: string) => {
    setClosing(null);
    const result = await terminals?.close(id);
    if (result) setTrouble(result.message);
    setShown(now => ({ ...now, terminal: null }));
    await relist();
  };
  const can = off === null ? terminals : null;
  const nothing = !groups.length && !services.length;

  return (
    <div className="@container flex min-h-0 flex-1">
      <nav aria-label="终端" className="flex w-[248px] flex-none flex-col border-r border-border @max-[560px]:w-[176px]">
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
          <CommandList groups={groups} services={services} chosen={group?.key} zone={zone} open={port} old={of => { const run = told(of); return run && oldTooOf(check, run)!.words; }}
            choose={openLine} />
          {nothing && (read.data || read.error ? <p className="px-2 pt-3 text-label">{read.data?.unavailable ?? read.error ?? "还没跑过命令"}</p> : <Reading className="px-2 pt-3" />)}
        </div>
        {/* The person's own stay at the foot, whatever the list above has scrolled to. */}
        {(off || can) && <div role="group" aria-label="你开的" className="flex max-h-[40%] flex-none flex-col border-t border-border px-2 pb-2">
          <div className="flex h-8 flex-none items-center gap-2 pl-2">
            <h3 className="min-w-0 flex-1 text-label text-text-secondary">你开的</h3>
            {can && <IconButton compact label="开一个" icon={<Plus aria-hidden="true" />} onClick={event => { if (event.detail < 2) void open(); }} />}
          </div>
          {off && <p className="px-2 text-label text-text-secondary">{off}</p>}
          {can && <div className="min-h-0 overflow-y-auto">{mine.map((item, index) => <Mine key={item.id} on={terminal?.id === item.id} name={item.title || `终端 ${index + 1}`} ended={item.state !== "open"}
            onClick={() => { setListed(count => count + 1); setShown(now => ({ ...now, terminal: item.id })); }} />)}</div>}
        </div>}
      </nav>
      <div className="relative flex min-w-0 flex-1 flex-col">
        {(trouble ?? unlisted) && <NotDone className="flex-none px-4 py-2 text-small">{trouble ?? unlisted}</NotDone>}
        {command && <Output props={props} command={command} group={group!} choose={run => setShown(now => ({ ...now, command: group!.key, run: run === group!.runs.at(-1)!.entryId ? null : run, until: null }))}
          again={can && rerunnable(command.command) ? () => void open(command.command) : null} old={oldTooOf(check, command)} />}
        {can && terminal ? (
          <section aria-label={terminal.title || "终端"} className={`flex flex-col ${command ? "h-[270px] flex-none border-t border-line-strong" : "min-h-0 flex-1"}`}>
            <div className="flex h-12 flex-none items-center gap-2 border-b border-border pl-4 pr-1.5">
              <h3 className="min-w-0 truncate text-label">{terminal.title || "终端"}</h3>
              {waiting && <span role="status" aria-label={waiting} title={waiting} className="flex flex-none text-text-secondary"><LoaderCircle size={16} aria-hidden="true" className="animate-spin" /></span>}
              <span className="min-w-0 flex-1 truncate font-mono text-label text-text-secondary">{props.own?.branch}</span>
              {of?.state === "elsewhere" && <Why words="这个终端在别处打开了"><Button variant="secondary" size="compact" className="flex-none" onClick={() => setAgain(count => count + 1)}>接回这里</Button></Why>}
              <IconButton compact label="关掉这个终端" icon={<X aria-hidden="true" />} onClick={() => void askToClose(terminal.id)} />
            </div>
            {closing?.id === terminal.id && <div role="group" aria-label="关掉终端前" className="flex flex-none flex-wrap items-center gap-2 border-b border-border px-4 py-2">
              <p className="min-w-0 flex-1 basis-60 text-small">{closing.said}</p>
              <Button variant="primary" size="compact" onClick={() => void close(terminal.id)}>关掉</Button>
              <Button variant="ghost" size="compact" onClick={() => setClosing(null)}>不关</Button>
            </div>}
            <Screen key={`${terminal.id}:${again}`} called={called + listed} leaveCursor={leaveCursor} held={setHeld} terminals={can} terminal={terminal} picked={text => { const pointed = pointedFromTerminal(terminal.title || "终端", text); setSaid(pointed); props.point(pointed); }}
              open={io.openExternal}
              typed={() => { if (props.pointed?.kind === "terminal") props.point(null); setSaid(null); }} />
          </section>
        ) : !command && services.length > 0 && <p className="px-4 py-3 text-small">还没有可看的输出。</p>}
        {shellBox && <div className="absolute bottom-3 right-3 z-10"><SayBox props={props} focus={false} /></div>}
      </div>
    </div>
  );
}
