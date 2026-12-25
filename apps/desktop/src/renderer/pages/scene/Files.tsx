/** 文件: the changed ones or the whole tree at the left, one file's words at the right, with what changed marked and lines to point at. */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@evoloop/ui";
import { ChevronDown, ChevronRight, FileDiff } from "lucide-react";
import type { SceneChanges, SceneTree, SceneTreeEntry } from "@evoloop/contracts/scene";
import type { SceneProps } from "../session/slot";
import { columns, diffLines, type Placed } from "./diff";
import { foldersOf, openFirst } from "./entry";
import type { Read } from "./io";
import { highlight, type Span } from "./highlight";
import { useLines, within, type Range } from "./lines";
import { lineLimit, Rest, useWhole } from "./long";
import { pointedFromFile, samePointed } from "./pointed";
import { Rows } from "./Rows";
import { SayBox, useBoxed } from "./SayBox";
import "./scene.css";
import { useSteadyRead } from "./steady";

const marks = { modified: ["改", "text-warning"], added: ["新", "text-[var(--role-green)]"], deleted: ["删", "text-destructive"] } as const;
interface Node { path: string; name: string; depth: number; kind: "file" | "directory" | "note"; open: boolean; change: SceneTreeEntry["change"] }
const nodeHeight = () => 30, nodeKey = (node: Node) => node.path, nodePlace = (node: Node): Placed => ({ group: node.path, kind: node.kind, text: node.name, number: null });

/** Reads one open directory and hands it up; draws nothing. */
function Directory({ path, got }: { path: string; got(path: string, value: SceneTree | string | null): void }) {
  const read = useSteadyRead("scene.tree", { path });
  useEffect(() => { got(path, read.data ?? read.error); }, [path, read.data, read.error, got]);
  return null;
}

/** Which folders stand open, and the file the tree was last opened down to. Kept by the side, so another tab and back changes neither. */
export interface Folds { open: ReadonlySet<string>; to: string | null }
type Fold = (change: (now: Folds) => Folds) => void;

function Tree({ chosen, choose, folds, fold, changed, untold }: { chosen: string | null; choose(path: string): void; folds: Folds; fold: Fold; changed: Array<{ path: string; change: SceneTreeEntry["change"] }> | null; untold: string | null }) {
  const [only, setOnly] = useState(false);
  const { open, to } = folds;
  // Down to the one that is open, once for each file: a folder shut by hand stays shut until another file is.
  useEffect(() => { if (chosen && chosen !== to) fold(now => ({ open: new Set([...now.open, ...foldersOf(chosen)]), to: chosen })); }, [chosen, to, fold]);
  const [read, setRead] = useState<Record<string, SceneTree | string | null>>({});
  const got = useCallback((path: string, value: SceneTree | string | null) => setRead(now => now[path] === value ? now : { ...now, [path]: value }), []);

  const nodes = useMemo(() => {
    if (only) return (changed ?? []).map(({ path, change }): Node => ({ path, name: path, depth: 0, kind: "file", open: false, change }));
    const all: Node[] = [];
    const walk = (path: string, depth: number) => {
      const here = read[path];
      const note = (name: string) => all.push({ path: `${path}/…`, name, depth, kind: "note", open: false, change: null });
      if (typeof here === "string") return note(here);
      if (!here) return note("正在读…");
      for (const entry of here.items) {
        const full = path ? `${path}/${entry.name}` : entry.name, opened = entry.kind === "directory" && open.has(full);
        all.push({ path: full, name: entry.name, depth, kind: entry.kind, open: opened, change: entry.change });
        if (opened) walk(full, depth + 1);
      }
      if (here.truncated) note("太多了，只列了一部分");
    };
    walk("", 0);
    return all;
  }, [only, changed, read, open]);

  const render = useCallback((node: Node) => node.kind === "note" ? <p className="flex h-full items-center truncate text-label text-text-secondary" style={{ paddingLeft: 22 + node.depth * 14 }}>{node.name}</p> : (
    <button type="button" role="treeitem" aria-selected={node.path === chosen} aria-expanded={node.kind === "directory" ? node.open : undefined} title={node.path}
      onClick={() => node.kind === "file" ? choose(node.path) : fold(now => { const next = new Set(now.open); if (!next.delete(node.path)) next.add(node.path); return { ...now, open: next }; })}
      className={`flex h-full w-full items-center gap-1.5 rounded-[5px] pr-2 text-left text-small ${node.path === chosen ? "bg-selected" : "hover:bg-selected"}`} style={{ paddingLeft: 8 + node.depth * 14 }}>
      {node.kind === "directory" ? node.open ? <ChevronDown size={12} className="flex-none" aria-hidden="true" /> : <ChevronRight size={12} className="flex-none" aria-hidden="true" /> : <span className="w-3 flex-none" />}
      {/* In the flat list of changes the name comes first and its folder is cut. */}
      <span className="min-w-0 flex-1 truncate">{only ? <>{node.path.slice(node.path.lastIndexOf("/") + 1)} <span className="text-label text-text-secondary">{node.path.slice(0, Math.max(0, node.path.lastIndexOf("/")))}</span></> : node.name}</span>
      {node.change && <span className={`flex-none text-label ${marks[node.change][1]}`}>{marks[node.change][0]}</span>}
    </button>
  ), [chosen, choose, fold, only]);

  const tab = (name: string, on: boolean, value: boolean) => (
    <button type="button" aria-pressed={on} onClick={() => setOnly(value)} className={`h-7 flex-1 rounded-[5px] text-label ${on ? "bg-selected" : "text-text-secondary"}`}>{name}</button>
  );
  return (
    <nav aria-label="文件" className="flex w-[212px] flex-none flex-col border-r border-border p-2">
      <div className="mb-2 flex rounded-[7px] border border-border p-0.5">{tab(changed ? `改过的 ${changed.length}` : "改过的", only, true)}{tab("全部", !only, false)}</div>
      {!only && ["", ...open].map(path => <Directory key={path} path={path} got={got} />)}
      {only && (untold ?? (changed?.length === 0 ? "还没改过文件。" : null)) && <p role="status" className="px-2 py-1 text-small text-text-secondary">{untold ?? "还没改过文件。"}</p>}
      <Rows label="文件列表" items={nodes} keyOf={nodeKey} heightOf={nodeHeight} placeOf={nodePlace} render={render} />
    </nav>
  );
}

interface Line { at: number; text: string; spans: Span[] | null; changed: boolean }
const lineHeight = () => 24, lineKey = (line: Line) => String(line.at), linePlace = (line: Line): Placed => ({ group: "", kind: "line", text: line.text, number: line.at });

function View({ props, path, patch, showChanges }: { props: SceneProps; path: string; patch: { patch: string | null; change: "add" | "delete" | "update" | "rename" } | null; showChanges(path: string): void }) {
  const fresh = useSteadyRead("scene.file", { path });
  const [pick, setPick] = useState<{ range: Range; on: NonNullable<typeof fresh.data>; pointed: ReturnType<typeof pointedFromFile>; focus: boolean } | null>(null);
  const saying = !!pick && pick.range.group === path && samePointed(pick.pointed, props.pointed);
  const box = saying && !props.away;
  useBoxed(props, box);
  // The words do not move under a pick the person is writing about.
  const data = saying ? pick.on : fresh.data;
  const text = data && (data.kind === "text" || data.kind === "html") ? data.text : null;
  const [colours, setColours] = useState<{ of: string; lines: Span[][] | null } | null>(null);
  useEffect(() => {
    if (text === null) return;
    let here = true;
    // Plain words first; colour when it is ready, if it comes at all.
    highlight(path, text).then(lines => { if (here) setColours({ of: text, lines }); }, () => undefined);
    return () => { here = false; };
  }, [path, text]);

  const lines = useMemo(() => {
    if (text === null) return [];
    const changed = new Set(patch ? diffLines(patch).lines.flatMap(line => line.kind === "add" && line.now !== null ? [line.now] : []) : []);
    const coloured = colours?.of === text ? colours.lines : null;
    return text.replace(/\n$/, "").split("\n").map((words, index): Line => ({ at: index + 1, text: words, spans: coloured?.[index] ?? null, changed: changed.has(index + 1) }));
  }, [text, patch, colours]);
  const { isCut, show, whole } = useWhole<number>();
  const width = useMemo(() => lines.reduce((widest, line) => Math.max(widest, columns(whole.has(line.at) ? line.text : line.text.slice(0, lineLimit))), 0), [lines, whole]);

  const { dragging, handlers } = useLines((range, byNumber) => {
    if (!data) return;
    const pointed = pointedFromFile(path, range.from, lines.slice(range.from - 1, range.to).map(line => line.text));
    setPick({ range: { ...range, group: path }, on: data, pointed, focus: byNumber });
    props.point(pointed);
  });
  const chosen = dragging ?? (saying ? pick.range : null);
  const render = useCallback((line: Line) => (
    <div data-line={line.at} data-group={path} className={`flex h-full whitespace-pre text-small leading-6 ${within(chosen, path, line.at) ? "bg-[color-mix(in_srgb,var(--running)_26%,transparent)]" : ""}`}>
      <span aria-hidden="true" className={`w-[3px] flex-none ${line.changed ? "bg-[var(--role-green)]" : ""}`} />
      <span data-gutter="" className="w-12 flex-none cursor-pointer select-none pr-3 text-right text-text-secondary">{line.at}</span>
      <span className="select-text">{isCut(line.at, line.text) ? line.text.slice(0, lineLimit) : line.spans ? line.spans.map((span, index) => <span key={index} className={span.cls ?? undefined}>{span.text}</span>) : line.text}</span>
      {isCut(line.at, line.text) && <Rest length={line.text.length} show={() => show(line.at)} />}
    </div>
  ), [chosen, path, whole]); // eslint-disable-line react-hooks/exhaustive-deps
  const say = box && pick ? <div className="sticky left-0 pl-28"><SayBox props={props} focus={pick.focus} /></div> : null;

  const note = fresh.error && !data ? fresh.error : !data ? "正在读…" : data.kind === "binary" ? `二进制文件，不显示内容（${Math.ceil(data.byteSize / 1024)} KB）` : data.kind === "image" ? "图片，这里不显示内容。" : null;
  return (
    <section aria-label={path} className="flex min-w-0 flex-1 flex-col">
      <div className="flex h-11 flex-none items-center gap-2 border-b border-border pl-4 pr-2.5">
        <h3 className="min-w-0 truncate font-mono text-small" title={path}>{path}</h3>
        {saying && !!fresh.data && (fresh.data.kind === "text" || fresh.data.kind === "html") && fresh.data.text !== text && <Button variant="secondary" size="compact" onClick={() => setPick(null)}>有新改动</Button>}
        <span className="flex-1" />
        {patch && <Button variant="secondary" size="compact" onClick={() => showChanges(path)}><FileDiff aria-hidden="true" />看改动</Button>}
      </div>
      {note ? <p className="px-4 py-3 text-small text-text-secondary">{note}</p>
        : <div className="flex min-h-0 flex-1 flex-col pt-2" {...handlers}><Rows key={path} label="文件内容" items={lines} keyOf={lineKey} heightOf={lineHeight} placeOf={linePlace} render={render} width={width}
            under={say ? { key: String(pick!.range.to), node: say } : null} /></div>}
      {data && (data.kind === "text" || data.kind === "html") && data.truncated && <p className="flex-none border-t border-border px-4 py-1.5 text-label text-warning">文件太大，只显示了前面的部分。</p>}
    </section>
  );
}

const changeOf = { add: "added", delete: "deleted", update: "modified", rename: "modified" } as const;
export function Files({ props, read: { data: listed, error }, chosen, choose, folds, fold, showChanges }: { props: SceneProps; read: Read<SceneChanges>; chosen: string | null; choose(path: string): void; folds: Folds; fold: Fold; showChanges(path: string): void }) {
  const changed = useMemo(() => listed && !listed.unavailable ? listed.files.map(file => ({ path: file.path, change: changeOf[file.change] })) : null, [listed]);
  // Why the list cannot say what changed, when it cannot.
  const untold = listed ? listed.unavailable : error ?? "正在读…";
  const patch = listed?.files.find(file => file.path === chosen) ?? null;
  // Not left empty: while nothing is open, the first changed one is.
  const first = openFirst(changed);
  useEffect(() => { if (chosen === null && first !== null) choose(first); }, [chosen, first, choose]);
  return (
    <div className="flex min-h-0 flex-1">
      <Tree chosen={chosen} choose={choose} folds={folds} fold={fold} changed={changed} untold={untold} />
      {chosen === null ? <p className="px-4 py-3 text-small text-text-secondary">点一个文件来看。</p>
        : patch?.change === "delete" ? <div className="min-w-0 flex-1 px-4 py-3 text-small"><p className="pb-2 text-text-secondary">这个文件删掉了。</p><Button variant="secondary" size="compact" onClick={() => showChanges(chosen)}><FileDiff aria-hidden="true" />看改动</Button></div>
        : <View key={chosen} props={props} path={chosen} patch={patch} showChanges={showChanges} />}
    </div>
  );
}
