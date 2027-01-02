/** 改动: one of three spans, every file of it in one long list, lines to point at, and what can be done with them at the foot. */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@evoloop/ui";
import { Check, ChevronDown, ChevronRight, CircleHelp, Hourglass, Minus, Redo2, X, LoaderCircle } from "lucide-react";
import { TURN_DIFF_LIMITS, type TurnDiffFile } from "@evoloop/contracts/turn-diffs";
import type { SceneChanges, SceneRange, SceneUndo } from "@evoloop/contracts/scene";
import type { OwnSessionReviewFinding } from "@evoloop/contracts/own-session-review";
import type { SceneProps } from "../session/slot";
import { NotDone } from "../../shell/NotDone";
import { dimmed, Why } from "../../shell/Why";
import { columns, diffLines, type DiffLine, type Placed } from "./diff";
import { Counts, FileButton, FileColumn, type Listed } from "./FileList";
import { lastOf } from "./names";
import { refused, useIO, type Read } from "./io";
import { offersPr, prButton, requestAt, useAskedForPr } from "./asked";
import { oldToo } from "./old-too";
import { RequestLine } from "./RequestLine";
import { useLines, within, type Range } from "./lines";
import { lineLimit, Rest, useWhole } from "./long";
import { pointedFromDiff, rangeNames, samePointed } from "./pointed";
import { Rows } from "./Rows";
import { SayBox, useBoxed } from "./SayBox";
import { placed, stageOf, whereOf, type Reviewing } from "./reviewed";
import { Ask, AskTrouble, Finding, ReviewBar } from "./Review";
import { WatchedReview } from "./ReviewSteps";
import { doing } from "./review-steps";
import { useSteadyRead } from "./steady";
import { Reading } from "../../shell/Reading";

type Row =
  | { type: "file"; key: string; file: TurnDiffFile; open: boolean; unread: boolean }
  | { type: "line"; key: string; path: string; at: number; line: DiffLine }
  | { type: "note"; key: string; path: string; text: string }
  | { type: "say"; key: string; path: string }
  /** A place another AI named; path "" where the file it is about is not among these. */
  | { type: "finding"; key: string; path: string; finding: OwnSessionReviewFinding; /** Under the very line it is about. */ on: boolean }
  /** A file, or a folder, that could not be read: it stands with the rest, marked. */
  | { type: "unread"; key: string; path: string };
const heights: Record<Row["type"], number> = { file: 32, line: 24, note: 32, say: 62, unread: 32, finding: 112 };
const heightOf = (row: Row) => row.type === "line" && row.line.kind === "hunk" ? 12 : heights[row.type];
const keyOf = (row: Row) => row.key;
const pathOf = (row: Row): string => row.type === "file" ? row.file.path : row.path;
/** As wide as this the files stand beside the diff; narrower, they are in a button. */
const beside = 640;
function useWide(): [(element: HTMLElement | null) => void, boolean] {
  const [element, hold] = useState<HTMLElement | null>(null);
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    if (!element) return;
    const measure = () => setWide(element.clientWidth >= beside);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return [hold, wide];
}
const placeOf = (row: Row): Placed => row.type === "line" ? { group: row.path, kind: row.line.kind, text: row.line.text, number: row.line.now ?? row.line.old }
  : { group: row.type === "file" ? row.file.path : row.path, kind: row.type, text: "", number: null };
const tags = { add: "新", delete: "删", rename: "改名", update: null } as const;
/** As the scene service says it; not in the shared contract here yet. A folder ends with "/". */
const unreadOf = (data: SceneChanges | null): readonly string[] => (data as (SceneChanges & { unread?: string[] }) | null)?.unread ?? [];
const missed = (unread: readonly string[], path: string) => unread.some(entry => entry === path || entry.endsWith("/") && path.startsWith(entry));

/** `byLine`: the numbers on screen are those of the files as they are now, which a place's line is. */
function rows(files: readonly TurnDiffFile[], lines: ReadonlyMap<string, ReturnType<typeof diffLines>>, shut: ReadonlySet<string>, said: Range | null, unread: readonly string[], findings: readonly OwnSessionReviewFinding[], byLine: boolean): Row[] {
  const { loose, byFile } = placed(findings, files, byLine ? lines : new Map());
  const put = (path: string, these: readonly OwnSessionReviewFinding[] = [], on = false) => these.map((finding): Row => ({ type: "finding", key: `r:${finding.id}`, path, finding, on }));
  const all: Row[] = put("", loose);
  for (const file of files) {
    const { path } = file, open = !shut.has(path);
    all.push({ type: "file", key: `f:${path}`, file, open, unread: missed(unread, path) });
    if (!open) continue;
    const read = lines.get(path)!, its = byFile.get(path);
    all.push(...put(path, its?.top));
    // Between two hunks a gap; before the first nothing.
    for (const [at, line] of read.lines.entries()) {
      if (!(line.kind === "hunk" && at === 0)) all.push({ type: "line", key: `l:${path}:${at}`, path, at, line });
      if (said?.group === path && said.to === at) all.push({ type: "say", key: `s:${path}`, path });
      all.push(...put(path, its?.at.get(at), true));
    }
    const note = read.binary ? "二进制文件，不显示内容" : file.patch === null ? "这个文件的改动太大，没带内容" : file.patchTruncated ? "后面还有，太大没带全"
      : !read.lines.length ? file.change === "rename" ? "只改了名字" : "没有内容变化" : null;
    if (note) all.push({ type: "note", key: `n:${path}`, path, text: note });
  }
  for (const path of unread) if (!files.some(file => file.path === path)) all.push({ type: "unread", key: `u:${path}`, path });
  return all;
}

/** Where to go for the place after `last`, round again from the first: a few lines over it, so that its line is seen. Counted with every file open. */
/** The row to be at the top for the one at `at` to be seen with what it is about: a few lines over it, and its file's name. */
function seen(all: readonly Row[], at: number): string {
  let from = at;
  while (from > 0 && at - from < 4 && all[from - 1]!.type === "line") from--;
  if (from > 0 && all[from - 1]!.type === "file") from--;
  return all[from]!.key;
}

function nextPlace(all: readonly Row[], last: string | null): { id: string; key: string; path: string; nth: number; of: number } | null {
  // `last` is looked for among the ones set aside too: the one gone to last may have been set aside since.
  const found = all.flatMap((row, at) => row.type === "finding" ? [{ row, at }] : []), places = found.filter(one => !one.row.finding.skipped);
  if (!places.length) return null;
  const next = found.slice(found.findIndex(one => one.row.finding.id === last) + 1).find(one => !one.row.finding.skipped) ?? places[0]!, { row, at } = next;
  return { id: row.finding.id, key: seen(all, at), path: row.path, nth: places.indexOf(next) + 1, of: places.length };
}

export function Changes({ props, range, picked, bare, choose, read: fresh, focus, review, watch }: { props: SceneProps; range: SceneRange; /** What the person picked; null: the page chooses. */ picked: SceneRange | null;
  /** No branch to look in. */ bare: boolean; choose(range: SceneRange | null): void; read: Read<SceneChanges>; focus: { path: string } | null;
  /** Asks for how the review is gone about; a new one each time. */ watch?: object | null; /** Null: nobody can be asked about this Session here. */ review: Reviewing | null }) {
  const [shut, setShut] = useState<ReadonlySet<string>>(new Set());
  // How a review was gone about, looked at in place of the files and lines. `pass` null: the last one, also when another begins.
  const [watching, setWatching] = useState<{ pass: string | null; jump: { finding: string } | null } | null>(null);
  const [askedToWatch, setAskedToWatch] = useState<object | null>(null);
  if ((watch ?? null) !== askedToWatch) { setAskedToWatch(watch ?? null); if (watch) setWatching({ pass: null, jump: null }); }
  // A file asked for is opened before anything is drawn, so that it is gone to as it will stand.
  const [opened, setOpened] = useState<{ path: string } | null>(null);
  // The file gone to, from the list of them or from elsewhere, stays lit until the person moves the diff by hand. And the one now at the top.
  const [went, setWent] = useState<{ key: string; path: string; glide: true } | null>(null);
  const [atTop, setAtTop] = useState<string | null>(null), [held, setHeld] = useState(false);
  if (focus !== opened) { if (focus) setWatching(null); setOpened(focus); setWent(null); setHeld(!!focus); if (focus && shut.has(focus.path)) setShut(new Set([...shut].filter(path => path !== focus.path))); }
  // What was picked, on the changes as they were then: they do not move while the person writes about them.
  const [pick, setPick] = useState<{ range: Range; on: SceneChanges; of: SceneRange; pointed: ReturnType<typeof pointedFromDiff>; findings: readonly OwnSessionReviewFinding[]; focus: boolean; review: string | undefined } | null>(null);
  const saying = !!pick && samePointed(pick.pointed, props.pointed);
  const data = saying ? pick.on : fresh.data;
  // The span of what is on screen: it may have moved on by itself under a pick.
  const showing = saying ? pick.of : range;
  // All of the branch holds what is not committed too: how much of it that is, where the service has a count of it.
  const loose = showing === "branch" && data && !data.unavailable ? props.own?.changes?.files : 0;
  // The same work tree read again is nothing new; another span of it is, as after a commit.
  const newer = saying && !!fresh.data && (range !== pick.of || (fresh.data.tree === null ? fresh.data !== pick.on : fresh.data.tree !== pick.on.tree));

  const unread = unreadOf(data);
  const notRead = (path: string) => missed(unread, path);

  // It is looked for in the span on screen, then in what is not committed, then in the branch.
  const search = useRef<{ of: { path: string }; from: SceneRange | null; seen: Set<SceneRange>; untold: SceneRange | null; over: boolean } | null>(null);
  // Given up on: nothing goes there later by itself, and `say`: whether it is said that the changes do not have it.
  const [lost, setLost] = useState<{ of: { path: string }; say: boolean } | null>(null);
  useEffect(() => {
    if (!focus || !data) return;
    // Asked for again, or another one, before the search is over: the person was where that one started from.
    if (search.current?.of !== focus) search.current = { of: focus, from: search.current && !search.current.over ? search.current.from : picked, seen: new Set(), untold: null, over: false };
    const now = search.current;
    if (now.over) return;
    if (!data.unavailable && data.files.some(file => file.path === focus.path)) { now.over = true; return; }
    // What is held still under a pick is put down: what was picked stays, on the chat's box.
    if (saying) return setPick(null);
    now.seen.add(showing);
    // One that cannot be read, was cut short, or did not read this file may hold it: then nothing is said of what it has. A turn's changes are looked in again below.
    if (showing !== "turn" && (data.unavailable || data.truncated || notRead(focus.path))) now.untold ??= showing;
    const next = (bare ? ["uncommitted"] as const : ["uncommitted", "branch"] as const).find(span => !now.seen.has(span));
    if (next) return choose(next);
    now.over = true;
    // Stand where it says why it could not be told; otherwise where the person was.
    choose(now.untold ?? now.from);
    setLost({ of: focus, say: !now.untold });
  }, [focus, data, saying, showing]); // eslint-disable-line react-hooks/exhaustive-deps

  const lines = useMemo(() => new Map((data?.files ?? []).map(file => [file.path, diffLines(file)])), [data]);
  const under = saying && !props.away ? pick.range : null;
  useBoxed(props, !!under && !shut.has(under.group));
  // Beside lines that are held still the places are where they were too; which are set aside is as it is now.
  const named = review?.done?.findings, same = saying && pick.review === review?.done?.id, at = same ? pick.findings : named;
  const findings = useMemo(() => (at ?? []).map(one => { const now = named?.find(other => other.id === one.id); return now ? { ...one, skipped: now.skipped, ...now.sent === undefined ? {} : { sent: now.sent } } : one; }), [at, named]);
  // A turn's numbers are of when it ended; and one finished since the lines were held still counts them in files that have moved on.
  const byLine = showing !== "turn" && !(newer && !same);
  const list = useMemo(() => rows(data?.files ?? [], lines, shut, under, unreadOf(data), findings, byLine), [data, lines, shut, under, findings, byLine]);
  const [talls, setTalls] = useState<ReadonlyMap<string, number>>(new Map());
  const roomOf = useCallback((row: Row) => row.type === "finding" ? talls.get(row.key) ?? heights.finding : heightOf(row), [talls]);
  const { isCut, show, whole } = useWhole<string>();
  const width = useMemo(() => {
    let widest = 0;
    for (const [path, read] of lines) read.lines.forEach((line, at) => { if (line.kind !== "hunk") widest = Math.max(widest, columns(whole.has(`${path}:${at}`) ? line.text : line.text.slice(0, lineLimit))); });
    return widest;
  }, [lines, whole]);

  const { dragging, handlers } = useLines((picked, byNumber) => {
    const file = lines.get(picked.group);
    if (!file || !data) return;
    const chosen = file.lines.slice(picked.from, picked.to + 1).filter(line => line.kind === "add" || line.kind === "del" || line.kind === "same");
    if (!chosen.length) return;
    const pointed = pointedFromDiff(picked.group, chosen, showing);
    setPick({ range: picked, on: data, of: showing, pointed, focus: byNumber, findings, review: review?.done?.id });
    props.point(pointed);
  });
  const chosen = dragging ?? (saying ? pick.range : null);

  // The service says only that the list is short of something. Files left out are counted where the number of what is not committed is known;
  // a patch left out is said on its own file.
  const known = showing === "uncommitted" ? props.own?.changes?.files : undefined;
  const beyond = data && known !== undefined && known > data.files.length ? known - data.files.length : 0;
  const more = !data?.truncated ? null : beyond ? `还有 ${beyond} 个文件` : data.files.length >= TURN_DIFF_LIMITS.files ? "还有" : null;

  // The place last gone to by a press on how many were found, and the one that is lit for a moment.
  const [gone, setGone] = useState<{ review: string | undefined; id: string; nth: number; of: number } | null>(null), [shown, setShown] = useState<{ id: string } | null>(null);
  // 600 ms from when it is there: the list takes 300 ms to glide to it, unless less motion is asked for.
  useEffect(() => { if (!shown) return; const later = setTimeout(() => setShown(null), window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 600 : 900); return () => clearTimeout(later); }, [shown]);
  const toPlace = () => {
    // The places are on the lines: what lies over them goes.
    setWatching(null);
    const next = nextPlace(rows(data?.files ?? [], lines, new Set(), null, unreadOf(data), findings, byLine), gone?.id ?? null);
    if (!next) return;
    setGone({ review: review?.done?.id, id: next.id, nth: next.nth, of: next.of });
    if (shut.has(next.path)) setShut(new Set([...shut].filter(path => path !== next.path)));
    byHand.current = false;
    setHeld(true);
    setWent({ key: next.key, path: next.path, glide: true });
    setShown({ id: next.id });
  };

  const still = stageOf(review?.brief) === "under_way" ? "正在审，审完再说。" : null;
  const latest = review?.last, counted = review?.done;
  const kept = (id: string) => !!review?.data?.rounds?.some(one => one.id === id && one.kept);
  const pass = !watching ? null : watching.pass ?? (latest && kept(latest.id) ? latest.id : null);
  // The one at work is read also while it is not looked at, for what it is doing; and the same reading goes on once it is done and still looked at.
  const io = useIO(), underWay = latest?.state === "waiting" || latest?.state === "looking";
  const now = io.useReviewSteps(latest && (underWay && kept(latest.id) || pass === latest.id) ? latest.id : null);
  const earlier = io.useReviewSteps(pass && pass !== latest?.id ? pass : null);
  // What was pressed goes with what it opened or shut (收起, 看代码, 试过 on a card): the keyboard goes to what does the opposite.
  const over = useRef<HTMLDivElement>(null), wasOver = useRef(false);
  useLayoutEffect(() => {
    if (!!pass === wasOver.current) return;
    wasOver.current = !!pass;
    const at = document.activeElement;
    // Standing somewhere that stays, it is left there.
    if (at && at !== document.body && !at.closest("[inert]")) return;
    over.current!.parentElement!.querySelector<HTMLElement>(pass ? "[data-shut]" : "[data-watch]")?.focus({ preventScroll: true });
  }, [pass]);
  const toCode = (finding: OwnSessionReviewFinding) => {
    setWatching(null);
    const all = rows(data?.files ?? [], lines, new Set(), null, unreadOf(data), findings, byLine);
    const at = all.findIndex(row => row.type === "finding" && row.finding.id === finding.id), row = all[at];
    // One of an earlier pass that is not on the lines now: its file is gone to.
    if (!row || row.type !== "finding") { if (finding.file) go(finding.file); return; }
    if (shut.has(row.path)) setShut(new Set([...shut].filter(path => path !== row.path)));
    byHand.current = false;
    setHeld(true);
    setWent({ key: seen(all, at), path: row.path, glide: true });
    setShown({ id: finding.id });
  };
  const render = useCallback((row: Row) => {
    if (row.type === "finding") return <Finding finding={row.finding} where={row.on ? "" : whereOf(row.finding, !!row.path)} still={still} busy={!!review?.busy} lit={shown?.id === row.finding.id} skip={skip => review?.skip([row.finding.id], skip)}
      fix={review?.done?.fixing === undefined || props.own?.state !== "open" ? null : () => review.fix([row.finding.id])} fixing={!!review?.brief?.fixing}
      watch={counted && kept(counted.id) && typeof row.finding.step === "number" ? () => setWatching({ pass: counted.id, jump: { finding: row.finding.id } }) : null}
      tall={height => setTalls(now => now.get(row.key) === height ? now : new Map(now).set(row.key, height))} />;
    if (row.type === "unread") return (
      <Why words="没读到">
        <div role="note" tabIndex={0} aria-label={`${row.path}，没读到`} className="sticky left-0 flex h-full w-[100cqw] items-center gap-2 border-y border-border bg-raised px-3 outline-none focus-visible:shadow-[var(--focus-ring)]">
          <CircleHelp size={16} aria-hidden="true" className="flex-none text-text-secondary" />
          <span className="min-w-0 truncate font-mono text-small">{row.path}</span>
        </div>
      </Why>
    );
    if (row.type === "say") return <div className="sticky left-0 w-[min(100%,720px)]"><SayBox props={props} focus={!!pick?.focus} inline /></div>;
    if (row.type === "note") return <p className="sticky left-0 flex h-full w-fit items-center px-4 font-sans text-label text-text-secondary">{row.text}</p>;
    if (row.type === "file") {
      const { file, open } = row;
      return (
        <button type="button" aria-expanded={open} onClick={() => setShut(now => { const next = new Set(now); if (!next.delete(file.path)) next.add(file.path); return next; })}
          className="sticky left-0 flex h-full w-[100cqw] items-center gap-2 border-y border-border bg-raised px-3 text-left">
          {open ? <ChevronDown size={16} aria-hidden="true" /> : <ChevronRight size={16} aria-hidden="true" />}
          <span className="flex min-w-0 items-baseline gap-2" title={file.path}>
            {/* The folder gives way first, then the name: neither runs over what follows. */}
            <b className="min-w-0 truncate font-mono text-small font-semibold">{lastOf(file.path)}</b>
            <span className="min-w-0 shrink-[10000] truncate text-label text-text-secondary">{file.path.slice(0, -lastOf(file.path).length - 1)}</span>
          </span>
          {row.unread && <span className="flex flex-none" title="没读到"><CircleHelp size={16} aria-label="没读到" className="text-text-secondary" /></span>}
          {tags[file.change] && <span className="flex-none text-label text-text-secondary">{tags[file.change]}</span>}
          <Counts added={file.added} removed={file.removed} className="ml-auto" />
        </button>
      );
    }
    const { line, path, at } = row;
    if (line.kind === "hunk") return <div className="mx-4 h-1/2 border-b border-dashed border-border" />;
    const sign = line.kind === "add" ? "+" : line.kind === "del" ? "−" : "";
    return (
      <div data-line={at} data-group={path} className={`flex h-full whitespace-pre text-caption leading-6 ${within(chosen, path, at) ? "bg-[color-mix(in_srgb,var(--running)_26%,transparent)]" : line.kind === "add" ? "bg-(--diff-add)" : line.kind === "del" ? "bg-(--diff-del)" : ""}`}>
        <span data-gutter="" className="w-14 flex-none cursor-pointer select-none pr-3 text-right text-text-secondary">{line.now ?? line.old ?? ""}</span>
        <span aria-hidden={!sign} className="w-6 flex-none select-none">{sign}</span>
        <span className={`select-text ${line.kind === "meta" ? "text-text-secondary" : ""}`}>{isCut(`${path}:${at}`, line.text) ? line.text.slice(0, lineLimit) : line.text}</span>
        {isCut(`${path}:${at}`, line.text) && <Rest length={line.text.length} show={() => show(`${path}:${at}`)} />}
      </div>
    );
  }, [props, chosen, whole, review, still, shown]); // eslint-disable-line react-hooks/exhaustive-deps

  const top = useMemo(() => focus && lost?.of !== focus ? { key: `f:${focus.path}` } : null, [focus, lost]);
  const files = useMemo(() => list.flatMap((row): Listed[] => row.type === "file" ? [{ path: row.file.path, added: row.file.added, removed: row.file.removed, unread: row.unread, wrong: findings.some(one => one.file === row.file.path && !one.skipped) }]
    : row.type === "unread" ? [{ path: row.path, added: 0, removed: 0, unread: true }] : []), [list, findings]);
  const many = !!data && !data.unavailable && files.length > 1;
  const pinned = held ? went?.path ?? focus?.path : undefined;
  const lit = many ? (files.some(file => file.path === pinned) ? pinned! : atTop) ?? files[0]!.path : null;
  useEffect(() => { byHand.current = false; }, [focus]);
  // Gone to once: another span, or the list taken away and put back, does not go there again.
  const sought = useRef<object | null>(null), byHand = useRef(false);
  const go = (path: string) => {
    // A file asked for is its code.
    setWatching(null);
    if (shut.has(path)) setShut(new Set([...shut].filter(other => other !== path)));
    byHand.current = false;
    setHeld(true);
    setWent({ key: data?.files.some(file => file.path === path) ? `f:${path}` : `u:${path}`, path, glide: true });
  };
  // A press that moves nothing leaves the lit file as it is.
  const hand = () => { byHand.current = true; };
  const [measured, wide] = useWide();
  const total = data && !data.unavailable && !data.truncated && !unread.length ? data.files.reduce((sum, file) => ({ added: sum.added + file.added, removed: sum.removed + file.removed }), { added: 0, removed: 0 }) : null;
  // Whether there is anything to look at: listed here, counted by the service, or in a pull request.
  const something = !!data && !data.unavailable && (!!data.files.length || !!unread.length) || !!props.own?.changes?.files || props.own?.pullRequest?.state === "open";
  return (
    <section ref={measured} aria-label="改动" className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-12 flex-none flex-wrap content-center items-center gap-x-3 border-b border-border px-3.5 py-1">
        {many && !wide && <FileButton files={files} at={lit} go={go} />}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" aria-label={`看哪些改动：${rangeNames[showing]}`} className="flex h-8 items-center gap-1.5 rounded-md px-1.5 text-small hover:bg-selected">
              {rangeNames[showing]}<ChevronDown size={16} aria-hidden="true" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-[180px]">
            {(Object.keys(rangeNames) as SceneRange[]).map(key => (
              <DropdownMenuItem key={key} onSelect={() => { if (search.current) search.current.over = true; setLost(focus && { of: focus, say: false }); setHeld(false); choose(key); if (saying) props.point(null); setWatching(null); }}>
                <span className="min-w-0 flex-1">{rangeNames[key]}</span>
                {key === showing && <Check size={16} aria-label="已选" />}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        {!!loose && <span className="flex-none text-small">其中 {loose} 个还没提交</span>}
        {newer && <Button variant="secondary" size="compact" onClick={() => setPick(null)}>有新改动</Button>}
        {total && <Counts added={total.added} removed={total.removed} className="ml-auto" />}
      </div>
      {review && props.own && <ReviewBar review={review} own={props.own} something={something} go={list.length ? toPlace : null} at={gone && gone.review === review.done?.id ? gone : null}
        doing={underWay && now.data ? doing(now.data.steps) : null}
        watch={latest && kept(latest.id) ? { open: !!pass, press: () => setWatching(pass ? null : { pass: null, jump: null }) } : null} />}
      <div ref={over} className="relative flex min-h-0 flex-1 flex-col">
      {/* Kept as it is under what is laid over it, so that closing that comes back to the same line. */}
      <div inert={!!pass} className={`flex min-h-0 flex-1 flex-col ${pass ? "invisible" : ""}`}>
      {fresh.error && <NotDone className="flex-none px-4 py-2 text-small">{fresh.error}</NotDone>}
      {!!focus && lost?.of === focus && lost.say && !data?.files.some(file => file.path === focus.path) && !notRead(focus.path) && <p role="status" className="flex-none px-4 py-2 text-small">现在的改动里没有 {focus.path.slice(focus.path.lastIndexOf("/") + 1)}</p>}
      {!data ? <div className="px-4 py-3">{!fresh.error && <Reading what="正在读改动" />}</div>
        : data.unavailable && !list.length ? <p className="px-4 py-3 text-small text-text-secondary">{data.unavailable}</p>
        : !list.length ? <p className="min-h-0 flex-1 px-4 py-3 text-small">没有改动</p>
        : <div className="flex min-h-0 flex-1">
          {many && wide && <FileColumn files={files} at={lit} go={go} />}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col" {...handlers} onWheelCapture={hand} onPointerDownCapture={hand} onKeyDownCapture={hand}>
            {/* What another AI named of files that are not among these is there all the same. */}
            {data.unavailable ? <p className="px-4 py-3 text-small text-text-secondary">{data.unavailable}</p> : !data.files.length && !unread.length && <p className="px-4 py-3 text-small">没有改动</p>}
            <Rows label="改了哪些行" items={list} keyOf={keyOf} heightOf={roomOf} placeOf={placeOf} render={render} width={width} to={went ?? top} sought={sought} className="[container-type:inline-size]" onTop={row => setAtTop(pathOf(row) || null)} onMoved={() => { if (byHand.current) setHeld(false); }} />
          </div>
        </div>}
      {more && <p className="flex-none border-t border-border px-4 py-1.5 text-label text-text-secondary">{more}</p>}
      </div>
      {pass && review && <div className="absolute inset-0 flex flex-col">
        <WatchedReview review={review} pass={pass} steps={pass === latest?.id ? now : earlier} jump={watching!.jump} choose={next => setWatching({ pass: next === latest?.id ? null : next, jump: null })} close={() => setWatching(null)} toCode={toCode} />
      </div>}
      </div>
      <Foot props={props} data={fresh.data ?? data} again={fresh.again} review={something ? review : null} />
    </section>
  );
}

const why = { mixed: "分不清是它改的还是你改的", later: "这一轮结束后又被改过", unsaved: "没有原样可退" } as const;
/** As the scene service says it; the shared contract here does not have the last three fields yet. */
type Offered = Extract<SceneUndo, { available: true }> & { paths?: string[]; running?: { pid: number; name: string; port: number | null }[]; moved?: { from: string; to: string }[]; unlisted?: string };
type Withheld = Extract<SceneUndo, { available: false }> & { restore?: { undoId: string; files: number } | null };
/** The reasons that pass by themselves and need not be pushed when they do: while one is on screen and the session is not at work it is asked
 * again, soon at first (the push of a Turn's end comes a moment before the state has settled), then this often. Each asking takes a picture of the
 * whole directory, so no other reason is asked about. */
const passing = /还在跑|还在干|停没停|还没收完|还没核清/, soonMs = 1_500, askAgainMs = 10_000;
/** Said of a Turn that cannot be undone any more, not by waiting either. */
const over = /已经提交过|换了分支|已经撤销了|退不回去|没有改文件|没有能退的|还没有跑过一轮/;
const mayBeWorking = (activity: string | undefined): boolean => activity === "working" || activity === "unknown" || activity === "starting";
/** What goes back, a line each: the two names of a file that was only renamed are one line, left or taken together. */
function goingBack({ paths = [], moved = [] }: Offered): { label: string; names: string[] }[] {
  const to = new Map(moved.map(move => [move.from, move.to])), second = new Set(to.values());
  return paths.flatMap(path => { const other = to.get(path); return second.has(path) ? [] : [other ? { label: `${path} → ${other}`, names: [path, other] } : { label: path, names: [path] }]; });
}

/** The check, 撤销本轮 or 恢复, and 提交并创建 PR. */
function Foot({ props, data, again, review }: { props: SceneProps; data: SceneChanges | null; again(): void; review: Reviewing | null }) {
  const io = useIO();
  const processes = useSteadyRead("scene.processes", {}).data, check = processes?.check ?? null;
  // The command that was run, once asked for.
  const [shown, setShown] = useState<string | null>(null);
  const [asked, setAsked] = useState<Offered & { tree: string } | null>(null);
  const [include, setInclude] = useState<ReadonlySet<string>>(new Set());
  // The files unticked, by name, and whether the service turned out not to know how to leave one out.
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const [alone, setAlone] = useState(false);
  const [trouble, setTrouble] = useState<string | null>(null), [unheard, setUnheard] = useState(false);
  const [busy, setBusy] = useState(false);
  // Refused because the files moved on: the list is exchanged for the one read now.
  const [stale, setStale] = useState(false);
  // What the open box says has changed under it, until that is looked at, and the files that were not in it before. A press meant for the box as
  // it was, the second of two quick ones, must not count as a yes to the new one.
  const [unseen, setUnseen] = useState<string | null>(null);
  const [arrived, setArrived] = useState<ReadonlySet<string>>(new Set());
  const [sent, askedForPr, pressed] = useAskedForPr(props.sessionId, props.own);
  const own = props.own, undo: Offered | null = own && data?.tree && data.undo.available ? data.undo : null;
  const pr = own ? prButton(own, sent, pressed) : null;
  const canCommit = !!own && offersPr(own, sent, pressed !== undefined, !!pr?.again);
  // While the press is on its way the button turns already, and does not go grey.
  const [sending, setSending] = useState(false);
  const request = !own || own.state === "ending" || own.state === "ended" ? null : sending ? { at: "opening" as const } : requestAt(own, sent, !!pr?.again);
  const openPr = own?.pullRequest?.state === "open" ? own.pullRequest : null;
  const commit = () => { setSending(true); void run(() => io.pullRequest()).then(result => { if (!result) askedForPr(own!); setSending(false); }); };
  const withheld: Withheld | null = own && data && !data.unavailable && !data.undo.available ? data.undo : null;
  // The service keeps what can be put back, over restarts of either side and over Turns that change no file: nothing is remembered here.
  const restorable = withheld?.restore && data?.tree && own?.activity !== "working" && !own?.helpersAtWork ? { ...withheld.restore, tree: data.tree } : null;
  const reason = restorable ? null : withheld?.reason || null;
  const passes = !!reason && own?.activity !== "working" && !own?.helpersAtWork && passing.test(reason);
  useEffect(() => {
    if (!passes) return;
    const ask = () => { if (!document.hidden) again(); };
    const soon = setTimeout(ask, soonMs), timer = setInterval(ask, askAgainMs);
    return () => { clearTimeout(soon); clearInterval(timer); };
  }, [passes, again]);

  const run = async <T,>(work: () => Promise<T>) => { setBusy(true); setTrouble(null); setUnheard(false); const result = await work(); setBusy(false); if (refused(result)) { setTrouble(result.message); setUnheard(!!result.unanswered); } return result; };
  // Pressed while it cannot be undone: why is written over the button, and the box opens by itself once it can. Nothing is undone by that, which
  // takes the press in the box. `busyThen`: a Turn was going on already at the press, so that only one begun since puts the wish away.
  const [wanted, setWanted] = useState(false), busyThen = useRef(false);
  // Why the box, or a press that waited, was put away: true of the Turn it was said of, and gone with it (`of`).
  const [closed, setClosed] = useState<{ words: string; unknown: boolean; of: string } | null>(null);
  // What the undo's own press was told, and whether it got no answer: the other buttons at the foot have theirs, which stay.
  const refusal = useRef<string | null>(null), noAnswer = useRef(false);
  // Opened by itself it leaves what another press at the foot was told: only a press of one's own takes that away.
  const openBox = (of: Offered, tree: string) => { noAnswer.current = false; waited.current = false; looked.current = of.paths ?? []; setWanted(false); setStale(false); setInclude(new Set()); setLeft(new Set()); setUnseen(null); setArrived(new Set()); setAsked({ ...of, tree }); };
  const press = () => {
    if (undo && data?.tree) { setTrouble(null); setUnheard(false); setClosed(null); openBox(undo, data.tree); }
    else if (withheld) { busyThen.current = mayBeWorking(own?.activity); setTrouble(null); setUnheard(false); setClosed(null); setWanted(true); again(); }
  };
  const doUndo = async () => {
    if (!asked) return;
    const result = await run(() => io.undo({ turnId: asked.turnId, expectedTree: asked.tree, include: [...include], ...out.length ? { exclude: out } : {} }));
    refusal.current = refused(result) ? result.message : null; noAnswer.current = refused(result) && !!result.unanswered;
    if (refused(result) && result.noExclude) { refusal.current = "这个服务还不能单独留下文件，什么都没退。"; setAlone(true); setLeft(new Set()); setUnseen("勾选都不算了：下面这几个会整份退回。"); return setTrouble(refusal.current); }
    if (refused(result)) setStale(true); else setAsked(null);
    again();
  };
  // The box that is open is not put away because the service, read again, offers nothing for the moment: it says why and cannot be pressed until
  // it can again. It is put away, with a line, only when the Turn it lists cannot be undone any more. What the service says of the undo counts
  // also where the range on screen cannot be read.
  const no = data && !data.undo.available ? data.undo.reason : null;
  const held = (asked || wanted) && !undo ? no || data?.unavailable || "现在读不到能退哪些" : null;
  const saidOf = undo?.turnId ?? no ?? "";
  // That it is not known whether anything was undone stays until another Turn can be undone, whatever the service says in between.
  useEffect(() => { if (data && closed && closed.of !== saidOf && (!closed.unknown || undo)) setClosed(null); }, [saidOf]); // eslint-disable-line react-hooks/exhaustive-deps
  const putAway = (words: string | null, unknown = false) => { setTrouble(was => was === refusal.current ? null : was); setClosed(words === null ? null : { words, unknown, of: saidOf }); };
  // The list as the person last looked at it, and whether the box has waited since.
  const looked = useRef<readonly string[]>([]), waited = useRef(false);
  useEffect(() => {
    if (!wanted) return;
    const working = own?.activity === "working", begun = working && !busyThen.current;
    // Only seen at rest is it over: a state that could not be told is no Turn's end.
    if (working || !mayBeWorking(own?.activity)) busyThen.current = working;
    // Another Turn since: the press was about the one before.
    if (begun) return setWanted(false);
    if (undo && data?.tree) return openBox(undo, data.tree);
    // Not by waiting either: said once, and no longer waited for.
    if (no && over.test(no)) { setWanted(false); putAway(restorable ? null : no); }
  }, [wanted, undo, data?.tree, own?.activity, no]); // eslint-disable-line react-hooks/exhaustive-deps
  // Before the paint: the button that can be pressed again is never on screen beside what was said of the press that came too early.
  useLayoutEffect(() => {
    if (!asked || busy) return;
    // The list of Sessions can be behind what is read here: a new Turn is taken for one only where the service says so too.
    const gone = undo && undo.turnId !== asked.turnId ? "后来又跑过一轮"
      : own?.activity === "working" && /这一轮还在跑/.test(no ?? "") ? "又开始了新的一轮" : no && over.test(no) ? no : null;
    if (gone) {
      setAsked(null); setStale(false);
      // Undone from elsewhere, the foot says so by itself where it can. After a press nobody answered, what became of it is not known.
      if (/已经撤销了/.test(gone)) return putAway(restorable ? null : gone);
      return putAway(`${noAnswer.current ? "没收到回话，不知道撤没撤" : "没有撤销"}：${gone}`, noAnswer.current);
    }
    if (!undo || !data?.tree) { waited.current = true; return; }
    const back = waited.current; waited.current = false;
    // What was said of a press that came too early is over with the wait.
    if (back && trouble && passing.test(trouble)) setTrouble(null);
    const listOf = (of: Offered) => JSON.stringify([of.paths, of.kept, of.moved]), same = listOf(asked) === listOf(undo);
    if (data.tree === asked.tree) { if (same) return; }
    // A press on an older picture of the files is turned down by the service; on the same picture with another list it is not.
    else if (!stale && !back) return;
    // Back after a wait with the same names in it: nothing to look at again.
    else if (!stale && same) return setAsked({ ...undo, tree: data.tree });
    // What was unticked stays unticked; a file not seen before is ticked and marked, against the list as it was last looked at.
    const before = new Set(looked.current), after = new Set(undo.paths), gonePaths = [...before].filter(path => !after.has(path));
    setArrived(new Set([...after].filter(path => !before.has(path))));
    setUnseen(`名单变了，看过再撤。${gonePaths.length ? `少了：${gonePaths.join("、")}。` : ""}`);
    setStale(false); setInclude(new Set()); setAsked({ ...undo, tree: data.tree });
  }, [asked, undo, busy, stale, data?.tree, own?.activity, no]); // eslint-disable-line react-hooks/exhaustive-deps
  const restore = async () => { if (restorable) { await run(() => io.restore({ undoId: restorable.undoId, expectedTree: restorable.tree })); again(); } };
  const lines = asked ? goingBack(asked) : [];
  const unticked = (line: { names: string[] }) => line.names.some(name => left.has(name));
  const mark = (line: { names: string[] }) => line.names.some(name => arrived.has(name)) && <span className="flex-none text-text-secondary">新</span>;
  const out = lines.filter(unticked).flatMap(line => line.names);
  const back = asked ? (asked.paths?.length ?? asked.files) - out.length + include.size : 0;

  // In few words. What ran before the files last changed did run, and is said as that. With none kept nothing is said: the service does not hear
  // of every command, so that none was run is not known.
  const ran = check && !check.staleSinceChange ? check : null;
  const verdict = !check ? null : !ran ? "改过以后还没重跑检查" : ran.passed === true ? "检查通过" : ran.passed === false ? "检查没过" : "看不出过没过";
  const said = restorable && !ran ? null : verdict;
  const before = oldToo(check);
  const Sign = ran?.passed === true ? Check : ran?.passed === false ? X : Minus;
  // Not run since the files changed is a ring with nothing in it: a dash is for one that ran and does not tell.
  const sign = !ran ? <span aria-hidden="true" data-not-run="" className="size-4 flex-none rounded-full border-[1.5px] border-idle" />
    : <Sign size={16} aria-hidden="true" className={`flex-none ${ran.passed === true ? "text-[var(--role-green)]" : ran.passed === false ? "text-destructive" : "text-text-secondary"}`} />;
  // Asked for here until somebody looked; from then on it stands over the files. Where only its own maker can be asked and that is no GPT, that is said and asked there.
  const stage = stageOf(review?.brief), askable = stage === "none" && !!review?.data && !review.onlyOwn && (!!review.data.reviewers.length || !!review.blocked);
  // One white button: to have it looked at, before that is done; else to send it off. With nobody else to ask, sending it off stays white.
  const asks = askable && !!review.data!.reviewers.length && !request;
  const sends = !review || stage === "clear" || !asks && stage === "none" || stage !== "found" && !!review.data && (review.onlyOwn || !review.data.reviewers.length);
  const white = sends ? "primary" as const : "secondary" as const;
  if (!asked && !wanted && !said && !undo && !canCommit && !restorable && !reason && !trouble && !closed && !request && !askable) return null;
  const waiting = held && <p role="status" className="flex items-start gap-2 pt-2 text-small"><Hourglass size={16} aria-hidden="true" className="mt-[3px] flex-none text-text-secondary" /><span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{held}</span></p>;
  return (
    <div className="flex-none border-t border-border">
      {!asked && waiting && <div className="px-4">{waiting}</div>}
      {closed && <NotDone unknown={closed.unknown} className="px-4 pt-2 text-small">{closed.words}</NotDone>}
      {review?.trouble?.at === "foot" && <AskTrouble trouble={review.trouble} className="px-4 pt-2 text-small" />}
      {trouble && trouble !== held && <NotDone unknown={unheard} className="px-4 pt-2 text-small">{trouble}</NotDone>}
      {asked && (
        <div role="group" aria-label="撤销本轮前" className="border-b border-border px-4 py-2.5">
          <p className="pb-1.5 text-small">{asked.unlisted ? "只退下面这些，不是全部，可能有你自己改的" : "会退回这些，可能有你自己改的"}</p>
          {/* Why new and changed files stay, in the service's words: without it the names below read as all there was. */}
          {asked.unlisted && <NotDone className="pb-1.5 text-small">{asked.unlisted}</NotDone>}
          <div className="max-h-48 overflow-y-auto">
            <ul aria-label="会退回的文件">{lines.map(line => (
              <li key={line.label} className="py-0.5 text-small" title={line.label}>
                {alone ? <span className="flex min-w-0 items-center gap-2 pl-5"><span className="min-w-0 truncate font-mono">{line.label}</span>{mark(line)}</span>
                  : <label className="flex min-w-0 items-center gap-2"><input type="checkbox" checked={!unticked(line)} onChange={event => setLeft(now => { const next = new Set(now); for (const name of line.names) if (event.target.checked) next.delete(name); else next.add(name); return next; })} />
                    <span className="min-w-0 truncate font-mono">{line.label}</span>{mark(line)}</label>}
              </li>
            ))}</ul>
            {!!asked.kept.length && <>
              <p className="pb-1 pt-2 text-small">这几个不退：</p>
              <ul aria-label="不会跟着退的文件">
                {asked.kept.map(item => (
                  <li key={item.path} className="flex items-center gap-2 py-0.5 text-small">
                    {item.why === "mixed" ? <label className="flex min-w-0 flex-1 items-center gap-2"><input type="checkbox" checked={include.has(item.path)} onChange={event => setInclude(now => { const next = new Set(now); if (event.target.checked) next.add(item.path); else next.delete(item.path); return next; })} />
                      <span className="min-w-0 truncate font-mono">{item.path}</span><span className="flex-none text-text-secondary">也退掉</span></label>
                      : <span className="min-w-0 flex-1 truncate pl-5 font-mono">{item.path}</span>}
                    <span className="flex-none text-text-secondary">{why[item.why]}</span>
                  </li>
                ))}
              </ul>
            </>}
          </div>
          {!!asked.running?.length && <p className="pt-2 text-small">它的服务还开着（{asked.running.map(item => item.port ? `${item.name} :${item.port}` : item.name).join("、")}），撤完可能又写文件</p>}
          {unseen && <div role="alert" className="flex items-center gap-2 pt-2 text-small"><X size={16} aria-hidden="true" className="flex-none text-destructive" /><span className="min-w-0 flex-1">{unseen}</span><Button variant="secondary" size="compact" className="flex-none" onClick={() => { looked.current = asked.paths ?? []; setUnseen(null); }}>看过了</Button></div>}
          {waiting}
          <div className="flex gap-2 pt-2">
            <Button variant="primary" size="compact" disabled={busy || !back || !!unseen || !!held} onClick={() => void doUndo()}>撤销这 {back} 个</Button>
            <Button variant="ghost" size="compact" onClick={() => setAsked(null)}>不撤</Button>
          </div>
        </div>
      )}
      {!request && said && check && shown === check.command && <p className="max-h-24 overflow-y-auto px-4 pt-2 font-mono text-label text-text-secondary [overflow-wrap:anywhere]">{check.command}</p>}
      <div className="flex min-h-12 flex-wrap items-center gap-2 px-4 py-2">
        {restorable && <span role="status" className="flex-none text-small">已撤销 {restorable.files} 个文件</span>}
        {request ? <RequestLine request={request} own={own!} /> : said && check && <button type="button" aria-expanded={shown === check.command} onClick={() => setShown(now => now === check.command ? null : check.command)} className={`flex items-center gap-2 whitespace-nowrap rounded-sm text-small hover:underline ${before ? "min-w-48 grow basis-0" : "flex-none"}`}>
            {sign}{said}{before && <span title={before} className="min-w-0 truncate text-text-secondary">{before}</span>}{shown === check.command ? <ChevronDown size={16} aria-hidden="true" className="flex-none text-text-secondary" /> : <ChevronRight size={16} aria-hidden="true" className="flex-none text-text-secondary" />}
          </button>}
        {/* Where there is no room beside the check, or for both of them beside each other, they go under: none is cut off. */}
        <span className="ml-auto flex flex-wrap items-center justify-end gap-2">
          {restorable ? <Button variant="secondary" size="compact" disabled={busy} onClick={() => void restore()}><Redo2 aria-hidden="true" />恢复</Button>
            : !asked && (undo || withheld && request?.at !== "in" && request?.at !== "unpushed" && request?.at !== "opening") && <Why words={undo || wanted ? null : reason}><Button variant="secondary" size="compact" className={dimmed} disabled={busy} aria-disabled={!undo || undefined} onClick={press}>撤销本轮</Button></Why>}
          {request && request.at !== "opening" && openPr && <Button variant="secondary" size="compact" onClick={() => props.onTab("pr")}>看 PR #{openPr.number}<ChevronRight aria-hidden="true" /></Button>}
          {request ? request.at === "opening" ? <Button variant="secondary" size="compact" aria-disabled="true"><LoaderCircle aria-hidden="true" className="animate-spin motion-reduce:animate-none" />正在开 PR</Button>
            : request.at !== "in" && <Button variant={white} size="compact" disabled={busy} onClick={commit}>{request.at === "changed" ? "提交并更新 PR" : request.at === "unpushed" ? "更新 PR" : openPr ? "再推一次" : "再开一次 PR"}</Button>
            : canCommit && pr && <Button variant={white} size="compact" disabled={busy || pr.off} onClick={commit}>{pr.words}</Button>}
          {askable && <Ask review={review} who={review.pick} words={review.pick ? `请 ${review.pick.name} 审一遍` : "请别的 AI 审一遍"} white={asks} at="foot" />}
        </span>
      </div>
    </div>
  );
}
