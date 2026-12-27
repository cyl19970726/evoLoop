/** A list of rows asked of the service each time: what a title search finds, and 看全部 of the reports. */
import { useCallback, useEffect, useState } from "react";
import { ago, tabNameOf, type DocRow } from "../../../shared/docs";
import { ask, useSpace, useZone } from "../../data/hooks";
import { Mark } from "./Card";

export function Rows({ rows, onOpen, kind = true }: { rows: readonly DocRow[]; onOpen: (id: string) => void; /** Whether each says which tab it belongs to. */ kind?: boolean }) {
  const zone = useZone();
  return (
    <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
      {rows.map(row => (
        <li key={row.id} className="flex">
          <button type="button" onClick={() => onOpen(row.id)} className="flex min-w-0 flex-1 items-center gap-4 px-4 py-2.5 text-left hover:bg-selected">
            {kind && <span className="w-10 flex-none text-label text-muted-foreground">{tabNameOf(row)}</span>}
            <span className="min-w-0 flex-1 truncate">{row.title}</span>
            <Mark of={row} />
            {row.updatedAt && <span className="flex-none text-label text-muted-foreground">{ago(row.updatedAt, zone)}</span>}
            <span aria-hidden="true" className="flex-none text-muted-foreground">›</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

interface State { of: string; rows: DocRow[]; next: string | null; problem: string | null; reading: boolean }

export function Found({ search, reports, onOpen }: { /** What to look for by title; with neither this nor `reports`: every document. */ search?: string; reports?: boolean; onOpen: (id: string) => void }) {
  const { id: spaceId } = useSpace(), of = JSON.stringify([search ?? null, !!reports]);
  const [state, setState] = useState<State>({ of: "", rows: [], next: null, problem: null, reading: true });
  const read = useCallback(async (cursor: string | null) => {
    setState(before => ({ of, rows: before.of === of ? before.rows : [], next: before.of === of ? before.next : null, problem: null, reading: true }));
    const reply = await ask("documents.find", { spaceId, ...search && { search }, ...reports && { kind: "report" as const }, ...cursor && { cursor } });
    setState(before => before.of !== of ? before : reply.ok
      ? { of, rows: cursor ? [...before.rows, ...reply.value.items.filter(item => !before.rows.some(row => row.id === item.id))] : reply.value.items, next: reply.value.nextCursor, problem: null, reading: false }
      : { ...before, problem: reply.error.message, reading: false });
  }, [spaceId, of, search, reports]);
  useEffect(() => { void read(null); }, [read]);
  const here = state.of === of;
  if (!here || !state.rows.length && state.reading) return <p role="status" className="py-6 text-center text-text-secondary">正在读</p>;
  return (
    <div className="flex flex-col gap-3">
      {state.rows.length > 0 ? <Rows rows={state.rows} onOpen={onOpen} kind={!reports} />
        : !state.problem && !state.next && <p role="status" className="py-6 text-center text-text-secondary">{search ? "没有叫这个的文档。" : reports ? "一份报告也没有。" : "还没有文档。"}</p>}
      {state.problem && <p role="alert" className="flex items-center justify-center gap-3 py-2 text-warning">{state.problem}
        <button type="button" onClick={() => void read(state.rows.length ? state.next : null)} className="rounded-md border border-line-strong px-2.5 py-1 text-label text-foreground hover:bg-selected">重读</button></p>}
      {!state.problem && state.next && <button type="button" disabled={state.reading} onClick={() => void read(state.next)} className="h-10 rounded-lg border border-border text-text-secondary hover:bg-selected disabled:opacity-60">{state.reading ? "正在读" : "更多 ›"}</button>}
    </div>
  );
}
