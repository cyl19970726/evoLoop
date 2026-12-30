/**
 * 文档 (canvas board 44): every document that is not a Task's own words, under the tabs they are read by (手册: the ones that are rules), and a
 * title search over all of them.
 * One opens in place of the list, to be read and to be talked about (Reader.tsx). What is read and how the tabs are made: `shared/docs`, `main/docs.ts`.
 */
import { useEffect, useState } from "react";
import { Search, X } from "lucide-react";
import { docTabs, tabsShown, type DocRow, type DocShelf, type DocTab } from "../../../shared/docs";
import { useResource } from "../../data/hooks";
import { PageHead } from "../../shell/PageHead";
import { Age, NothingYet } from "../ReadState";
import { DayRow, DocCard } from "./Card";
import { Found, Rows } from "./Found";
import { Reader } from "./Reader";

export interface DocsAt { tab?: DocTab | undefined; doc?: string | undefined; find?: string | undefined; all?: boolean | undefined }

/** How many are drawn as cards before the rest go to rows: a card reads its document. */
const cards: Record<DocTab, number> = { daily: 6, spec: 12, review: 12, report: 12, talk: 12, manual: Infinity, other: 12 };
const earlier = 3;

/** The words typed, handed on a moment after the typing stops: each of them is a search of the service. */
function useSettled(value: string, ms: number): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    if (!value) { setSettled(value); return undefined; }
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

function TabBody({ shelf, tab, all, onAll, onOpen }: { shelf: DocShelf; tab: DocTab; all: boolean; onAll: (all: boolean) => void; onOpen: (id: string) => void }) {
  const rows = shelf.tabs[tab], top = rows.slice(0, cards[tab]), rest = rows.slice(cards[tab]);
  const shown: DocRow[] = all && tab !== "report" ? rest : rest.slice(0, earlier);
  if (tab === "report" && all) return <Found reports manual={shelf.tabs.manual} onOpen={onOpen} />;
  return (
    <>
      {tab === "other" && shelf.unkindedUnread && <p role="status">服务版本旧，没写种类的列不出来。</p>}
      {top.length > 0 && <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(300px,100%),1fr))] gap-3.5">
        {top.map(row => <li key={row.id} className="flex min-w-0 flex-col [&>article]:flex-1"><DocCard row={row} rule={tab === "manual"} onOpen={() => onOpen(row.id)} /></li>)}
      </ul>}
      {shown.length > 0 && <section aria-label="更早的" className="flex flex-col gap-2 pt-1.5">
        <h2 className="font-semibold">更早的</h2>
        {tab === "daily" ? <div className="flex flex-col divide-y divide-border rounded-lg border border-border">{shown.map(row => <DayRow key={row.id} row={row} onOpen={() => onOpen(row.id)} />)}</div>
          : <Rows rows={shown} onOpen={onOpen} kind={false} />}
      </section>}
      {(tab === "report" ? shelf.anyReport : rest.length > earlier) && <button type="button" aria-expanded={tab === "report" ? undefined : all} onClick={() => onAll(!all)}
        className="h-12 rounded-md border border-border bg-card text-text-secondary transition-colors duration-150 hover:bg-selected hover:text-foreground">{all ? "收起" : "看全部 ›"}</button>}
    </>
  );
}

export function DocsPage({ at, onGo, onOpenAgent }: { at: DocsAt; onGo: (to: DocsAt) => void; onOpenAgent: (id: string) => void }) {
  const read = useResource("docShelf"), shelf = read.data;
  const find = at.find ?? "", sought = find.trim(), words = useSettled(sought, 250);
  const onOpen = (id: string) => onGo({ doc: id });
  if (at.doc) return <Reader id={at.doc} back={() => onGo({ doc: undefined })} onOpen={onOpen} onOpenAgent={onOpenAgent} />;
  if (!shelf) return <><PageHead title="文档" /><NothingYet read={read} thing="文档" again={[{ name: "docShelf" }]} /></>;
  const tabs = tabsShown(shelf), tab = at.tab && tabs.includes(at.tab) ? at.tab : tabs[0];
  return (
    <>
      <PageHead title="文档"><Age read={read} /></PageHead>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="flex flex-col gap-3.5 px-7 py-5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <nav aria-label="哪一类" className="flex flex-wrap items-center gap-1">
              {docTabs.filter(([each]) => tabs.includes(each)).map(([each, name]) => {
                const chosen = !sought && each === tab, count = shelf.tabs[each].length;
                return <button key={each} type="button" aria-current={chosen ? "page" : undefined} onClick={() => onGo({ tab: each, find: undefined, all: false })}
                  className={`flex h-8 items-center gap-1.5 rounded-md border px-3 transition-colors duration-150 ${chosen ? "border-line-strong bg-selected font-semibold" : "border-transparent text-text-secondary hover:text-foreground"}`}>
                  {name}{count > 0 && <span className="text-label font-normal text-muted-foreground">{count}{shelf.more.includes(each) ? "+" : ""}</span>}
                </button>;
              })}
            </nav>
            <div className="ml-auto flex h-8 w-[260px] max-w-full items-center gap-2 rounded-md border border-line-strong bg-field px-2.5 text-muted-foreground focus-within:shadow-[var(--focus-ring)]">
              <Search size={16} aria-hidden="true" className="flex-none" />
              <input type="search" aria-label="找文档" placeholder="找文档" maxLength={200} value={find} onChange={event => onGo({ find: event.target.value })}
                onKeyDown={event => {
                  if (event.key !== "Escape" || !find) return;
                  // A search box clears itself on Esc: stopped also while a word is being composed, when the key only drops what is half typed.
                  event.preventDefault();
                  if (!event.nativeEvent.isComposing && event.keyCode !== 229) onGo({ find: "" });
                }}
                className="min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden" />
              {find && <button type="button" aria-label="不找了" onClick={() => onGo({ find: "" })} className="flex size-6 flex-none items-center justify-center rounded-md hover:bg-selected"><X size={16} aria-hidden="true" /></button>}
            </div>
          </div>
          {shelf.manualUnknown && <p role="status" className="text-text-secondary">手册没读到。</p>}
          {sought ? words && <Found search={words} manual={shelf.tabs.manual} onOpen={onOpen} />
            : tab ? <TabBody key={tab} shelf={shelf} tab={tab} all={!!at.all} onAll={all => onGo({ all })} onOpen={onOpen} />
              // Nothing under any tab is not nothing at all: a document that says no kind is on none of them.
              : <Found manual={shelf.tabs.manual} onOpen={onOpen} />}
        </div>
      </div>
    </>
  );
}
