import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { computerZone, shortDay } from "../../shared/day";
import { placeNames } from "../../shared/goal-map";
import { unreadReply } from "../../shared/replied";
import { searchKey, type SearchCache, type SearchTarget, type SearchTitles } from "../../shared/search";
import { sessionsWaitingForYou } from "../../shared/team";
import { ask, useLink, useListIf, useResource, useSpace, useZone } from "../data/hooks";
import { useStops } from "../pages/today/useStops";
import { useSide } from "./side";
import { memberNow, sessionStates, waitingForYou } from "./state";
import { useOwnState } from "./useOwnState";
import { LineIcon } from "./icons";
import { SearchText } from "./SearchText";
import { appendRows, cachedDocumentRow, cachedTaskRow, findRows, moreTitles, searchPattern, serverTitleRow, type SearchRow } from "./searchRows";

const labels = { session: "会话", task: "任务", document: "文档", agent: "团队", squad: "团队" } as const;

function useLocalRows(own: boolean, cache: SearchCache | null, offline: boolean): SearchRow[] {
  const sessions = useListIf("ownSessions", own).data, team = useResource("team").data, file = useResource("teamFile").data;
  const goalMap = useResource("goalMap"), work = useResource("openWork"), decisions = useResource("decisions").data;
  const zone = useZone() ?? computerZone(), { side: { seen } } = useSide(), { own: stopped } = useStops();
  const stateOf = useOwnState(sessions ?? []), waiting = sessionsWaitingForYou(decisions);
  const date = (at: string | null): string => at ? shortDay(at, zone) : "";
  const rows: SearchRow[] = [];
  for (const item of sessions ?? []) {
    const ended = item.state === "ended";
    const state = ended ? { dot: sessionStates.closed.dot, side: date(item.lastAt) } :
      stateOf(item, item.waitingYou || waiting.has(item.sessionId), offline, date(item.lastAt), !!seen && unreadReply(item.repliedAt, seen[item.id]));
    // The first utterance is already in the list. The conversation is never opened to search it.
    const first = (item.firstMessage?.text ?? item.firstWords)?.trim().replace(/\s+/g, " ");
    rows.push({ target: { kind: "session", id: item.id }, title: item.title, first, side: state.side, dot: state.dot });
  }
  const tasks = new Map<string, { row: SearchRow; readAt: string }>();
  const keepTask = (row: SearchRow, at: string | null, preferOnTie = false) => {
    if (typeof row.title !== "string" || !row.title.trim()) return;
    const id = row.target.id, readAt = at ?? "", saved = tasks.get(id);
    if (!saved || readAt > saved.readAt || (readAt === saved.readAt && preferOnTie)) tasks.set(id, { row, readAt });
  };
  for (const task of cache?.tasks ?? []) keepTask(cachedTaskRow(task), task.readAt);
  for (const task of work.data?.tasks ?? []) keepTask(cachedTaskRow(task), work.readAt, true);
  for (const task of goalMap.data?.tasks ?? []) {
    const side = task.forYou ? waitingForYou.word : task.place === "handed_over" && task.closed ? "已关闭" : placeNames[task.place];
    const taskState = task.place === "cancelled" ? "cancelled" : task.closed ? "done" :
      task.place === "not_started" ? "todo" : task.place === "doing" ? "in_progress" : "open";
    const moreSpecific = task.forYou || taskState === "open" || task.place === "used";
    keepTask({ target: { kind: "task", id: task.id }, title: task.title, side, taskState }, goalMap.readAt, moreSpecific);
  }
  for (const { row } of tasks.values()) rows.push(row);
  for (const document of cache?.documents ?? []) rows.push(cachedDocumentRow(document, date));
  for (const member of team?.members ?? []) {
    const state = memberNow(member, waiting, stopped, offline);
    rows.push({ target: { kind: "agent", id: member.id }, title: member.name, side: state.asks ? waitingForYou.word : state.word ?? undefined, dot: state.dot });
  }
  for (const squad of file?.squads ?? []) rows.push({ target: { kind: "squad", id: squad.name }, title: squad.title });
  return rows;
}

interface Answer { text: string; result: SearchTitles }

function useTitleSearch(spaceId: string, text: string, link: ReturnType<typeof useLink>["state"]) {
  const offline = link === "offline" || link === "stopped";
  const [reading, setReading] = useState<{ answer: Answer | null; missed: boolean }>({ answer: null, missed: false });
  useEffect(() => {
    setReading(previous => ({ answer: null, missed: offline || previous.missed }));
    const query = text.trim();
    if (!query || link !== "online") return;
    let gone = false;
    const timer = setTimeout(async () => {
      const reply = await ask("search.titles", { spaceId, query }).catch(() => null);
      if (gone) return;
      const result = reply?.ok ? reply.value : null;
      setReading(result ? { answer: { text, result }, missed: false } : { answer: null, missed: true });
    }, 180);
    return () => { gone = true; clearTimeout(timer); };
  }, [spaceId, text, link, offline]);
  return { result: link === "online" && reading.answer?.text === text ? reading.answer.result : null, missed: offline || reading.missed };
}

function Mark({ row }: { row: SearchRow }) {
  if (row.dot) return <span aria-hidden="true" className={`mx-1 size-2 shrink-0 rounded-full ${row.dot}`} />;
  const name = row.target.kind === "task" ? "task" : row.target.kind === "document" ? "doc" : "team";
  return <span className="flex shrink-0 text-text-secondary"><LineIcon name={name} /></span>;
}

export function ProjectSearch({ own, returnFocus, returnPreviewFocus, close, go, fill }: {
  own: boolean; returnFocus: HTMLElement | null; returnPreviewFocus: number | undefined;
  close: () => void; go: (target: SearchTarget) => void; fill: (words: string) => void;
}) {
  const { id: spaceId } = useSpace(), link = useLink().state;
  const offline = link === "offline" || link === "stopped";
  const dialog = useRef<HTMLDialogElement>(null), input = useRef<HTMLInputElement>(null), list = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLParagraphElement>(null);
  const composing = useRef(false);
  const [text, setText] = useState(""), [picked, setPicked] = useState<string | null>(null);
  const [cache, setCache] = useState<SearchCache | null>(null);
  const query = text.trim(), pattern = useMemo(() => query ? searchPattern(query) : null, [query]);
  const local = useLocalRows(own, cache, offline), { result, missed } = useTitleSearch(spaceId, text, link);
  const byKey = new Map(local.map(row => [searchKey(row.target), row]));
  const remote = (result?.matches ?? []).map(hit => serverTitleRow(hit, byKey.get(searchKey(hit))));
  const rows = pattern ? appendRows(findRows(local, pattern), findRows(remote, pattern)) :
    (cache?.recent ?? []).flatMap(target => { const row = byKey.get(searchKey(target)); return row ? [row] : []; });
  const serviceNotice = "任务和文档没读到";
  const hint = result ? moreTitles(result, rows) : query && missed && rows.length > 0 ? serviceNotice : null;
  const selected = rows.find(row => searchKey(row.target) === picked) ?? rows[0];
  const selectedKey = selected && searchKey(selected.target);
  const listId = useId(), optionId = (row: SearchRow) => `${listId}-${encodeURIComponent(searchKey(row.target))}`;

  useEffect(() => {
    let gone = false;
    void ask("search.cached", { spaceId }).then(reply => { if (reply.ok && !gone) setCache(reply.value); });
    return () => { gone = true; };
  }, [spaceId]);
  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    input.current?.focus();
    return () => modal.close();
  }, []);
  useLayoutEffect(() => {
    if (selectedKey !== undefined) list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [selectedKey]);

  const dismiss = () => {
    dialog.current?.close();
    close();
    // The browser finishes the outside click and its own dialog focus restoration first.
    requestAnimationFrame(() => {
      if (document.querySelector("[role=dialog],[role=alertdialog]")) return;
      if (returnPreviewFocus !== undefined) void ask("search.restore", { focus: returnPreviewFocus });
      else if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    });
  };
  const open = (row: SearchRow) => { close(); go(row.target); };
  const fillDraft = () => { close(); fill(query); };
  const looking = !!query && !missed && !result;
  const keys = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      const row = selected && rows[Math.max(0, Math.min(rows.length - 1, rows.indexOf(selected) + step))];
      if (row) {
        setPicked(searchKey(row.target));
        if (step > 0 && row === rows.at(-1)) more.current?.scrollIntoView({ block: "nearest" });
      }
    }
    if (event.key === "Enter") {
      event.preventDefault();
      if (selected) open(selected);
      else if (query && !looking && !hint && own) fillDraft();
    }
  };

  return (
    <dialog ref={dialog} role="dialog" aria-label="搜索项目" data-held
      onCancel={event => { event.preventDefault(); if (!composing.current) dismiss(); }}
      onMouseDown={event => { if (event.target === event.currentTarget) event.preventDefault(); }}
      onClick={event => {
        // The chat behind the modal listens for page clicks to take focus back.
        event.stopPropagation();
        if (event.target === event.currentTarget) dismiss();
      }}
      className="fixed inset-0 z-50 m-0 size-full max-h-none max-w-none border-0 bg-transparent p-0 text-foreground backdrop:bg-[var(--scrim)]">
      <div className="absolute left-1/2 top-[min(120px,25dvh)] flex max-h-[calc(100%-min(120px,25dvh)-16px)] w-[min(640px,calc(100%-32px))] -translate-x-1/2 flex-col overflow-hidden rounded-lg bg-popover shadow-[var(--shadow-overlay)]">
        <div className="flex h-14 shrink-0 items-center gap-3 border-b border-border px-5 text-muted-foreground">
          <LineIcon name="search" />
          <input ref={input} autoFocus role="combobox" aria-label="搜会话、任务、文档、团队" aria-autocomplete="list" aria-expanded={rows.length > 0}
            aria-controls={rows.length ? listId : undefined} aria-activedescendant={selected && optionId(selected)}
            placeholder="搜会话、任务、文档、团队" maxLength={200} value={text}
            onChange={event => { setText(event.target.value); setPicked(null); if (list.current) list.current.scrollTop = 0; }}
            onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
            onKeyDown={keys} className="min-w-0 flex-1 bg-transparent text-label text-foreground outline-none placeholder:text-muted-foreground" />
          <button type="button" aria-label="关闭搜索" onClick={dismiss}
            className="rounded-sm px-0.5 text-caption hover:text-foreground">{query ? "Esc" : "⌘K"}</button>
        </div>
        {rows.length > 0 || hint ? (
          <div className="flex min-h-0 flex-col p-2">
            <div ref={list} className="max-h-[284px] min-h-0 overflow-y-auto overscroll-contain">
              {rows.length > 0 && (
                <div id={listId} role="listbox" aria-label={query ? "搜索结果" : "最近看过的"} className="flex flex-col gap-1">
                  {rows.map(row => {
                    const key = searchKey(row.target), active = selectedKey === key;
                    const first = row.first && pattern && !pattern.test(row.title) ? row.first : null;
                    return (
                      <div key={key} id={optionId(row)} role="option" aria-selected={active}
                        onMouseMove={() => setPicked(key)} onMouseDown={event => event.preventDefault()} onClick={() => open(row)}
                        className={`flex shrink-0 cursor-pointer items-center gap-3 rounded-md px-3 text-label ${first ? "h-12" : "h-8"} ${active ? "bg-selected" : ""}`}>
                        <Mark row={row} />
                        <div className="flex min-w-0 flex-1 flex-col justify-center">
                          <SearchText text={row.title} pattern={pattern} className="leading-5" />
                          {first && <SearchText text={first} pattern={pattern} className="text-caption leading-4 text-text-secondary" />}
                        </div>
                        <span className="shrink-0 text-caption text-muted-foreground">{labels[row.target.kind]}</span>
                        {(row.side || row.target.kind === "document") &&
                          <span className={`min-w-6 shrink-0 text-caption ${row.side === waitingForYou.word ? "text-warning" : "text-muted-foreground"}`}>{row.side}</span>}
                      </div>
                    );
                  })}
                </div>
              )}
              {hint && <p ref={more} role="status" onMouseDown={event => event.preventDefault()}
                className="mt-1 flex h-8 items-center pr-3 pl-10 text-label font-normal text-foreground">{hint}</p>}
            </div>
          </div>
        ) : query && (
          <div className="flex min-h-[72px] items-center gap-3 px-5 py-3 text-label">
            <p role="status" className="min-w-0 flex-1 wrap-anywhere">
              {looking ? "正在找…" : missed ? `会话和团队里没找到，${serviceNotice}` : `没找到“${query}”`}
            </p>
            {!looking && own && <button type="button" onClick={fillDraft}
              className="h-8 shrink-0 rounded-md border border-line-strong px-3 font-semibold hover:bg-selected">填进新会话</button>}
          </div>
        )}
      </div>
    </dialog>
  );
}
