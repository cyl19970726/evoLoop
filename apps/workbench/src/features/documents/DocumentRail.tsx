// The inner rail's object list on the document pages (docs/frontend/layout.md 内层上下文栏): a 文档 / 知识 switch,
// search and filters, the loaded documents with the open one highlighted, and what the list covers. A document opened
// here is remembered like one opened from the table, so the table puts focus back on that row on return.
import { useEffect, useRef } from "react";
import type { DocumentDetail } from "@evoloop/contracts";
import { Button, ListRow, RefreshingIndicator } from "@evoloop/ui";
import { href } from "../../shared/routes";
import { date } from "../../shared/ui/shared";
import { ContextRailContent } from "../../shared/ui/ContextRail";
import { DocumentFilters } from "./DocumentFilters";
import { coverageText, emptyListText, kindText, publishedEditionText, revisionPublication } from "./documentPresentation";
import { useDocumentListState } from "./documentListState";
import { useDocumentList } from "./useDocumentList";

type RailProps = { projectId: string; scope: string; selectedId: string; detail?: DocumentDetail | undefined };

export function DocumentRail(props: RailProps) {
  return <ContextRailContent><DocumentRailList {...props} /></ContextRailContent>;
}

function DocumentRailList({ projectId, scope, selectedId, detail }: RailProps) {
  const [state, update] = useDocumentListState(scope);
  const list = useDocumentList(projectId, state, update);
  const listRef = useRef<HTMLUListElement>(null);
  const shown = list.visible.length;
  // Coming back to the list keeps the open document in view.
  useEffect(() => {
    if (!selectedId) return;
    listRef.current?.querySelector<HTMLElement>(`[data-document-id="${CSS.escape(selectedId)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [selectedId, shown]);
  const empty = emptyListText({ filtered: list.filtered });
  return <section data-ui="" aria-label="文档列表" className="flex flex-col gap-2.5 pb-2">
    <DocumentFilters state={state} update={update} />
    {list.error && <p role="alert" className="mx-1 rounded-md bg-danger-soft px-3 py-2 text-caption text-text-secondary">
      列表本次没有读回：{list.error}。{list.stale ? "下面是上次读回的列表，当前待核对。" : ""}
      <Button variant="link" className="ml-1 underline" onClick={() => void list.reread()}>重试</Button></p>}
    {list.pageError && <p role="alert" className="mx-1 rounded-md bg-danger-soft px-3 py-2 text-caption text-text-secondary">
      后面一页没有读回：{list.pageError}。已载入的仍可查看。
      {list.more && <Button variant="link" className="ml-1 underline" onClick={list.loadMore}>重试这一页</Button>}</p>}
    {list.loading && !list.error && <p role="status" className="mx-1 text-caption text-muted-foreground">正在读取文档…</p>}
    {!list.loading && !shown && !list.error && <div className="mx-1 rounded-md bg-muted px-3 py-2.5 text-caption text-text-secondary">
      <p className="font-medium text-foreground">{empty.title}</p><p className="mt-0.5">{empty.reason}</p></div>}
    {shown > 0 && <ul ref={listRef} className="flex flex-col gap-0.5">
      {list.visible.map(row => {
        const selected = row.id === selectedId;
        const reading = selected ? detail : undefined;
        const document = reading?.document ?? row;
        const at = reading?.current.createdAt ?? row.updatedAt;
        const publication = revisionPublication(document);
        const adopted = reading?.adopted;
        return <li key={row.id} data-document-id={row.id}>
          <ListRow href={href(projectId, "document", row.id)} selected={selected}
            onSelect={() => update({ lastOpened: row.id })}
            title={<span title={document.title}>{document.title}</span>}
            meta={<>
              <span className={selected ? "block whitespace-normal" : undefined}>{kindText(document.kind)} · {publication.label}{at && <> · <time dateTime={at}>{date(at)}</time></>}</span>
              {adopted && adopted.id !== document.currentRevisionId && <span className="block whitespace-normal">
                {document.status === "archived" ? "归档前发布版" : "最近发布版"} · {publishedEditionText(adopted, date)}</span>}
            </>} />
        </li>;
      })}
    </ul>}
    <div className="mx-1 flex flex-col gap-1.5 text-caption text-muted-foreground">
      <span>{coverageText({ loaded: list.items.length, matched: shown, filtered: false, more: list.more, coverage: list.coverage })}</span>
      {(list.checking || list.searchPending) && <RefreshingIndicator label={state.query.trim() ? "正在按关键词搜索全部文档" : "正在核对列表"} />}
      {list.more && !list.pageError && <Button variant="secondary" size="compact" className="self-start" disabled={list.checking} onClick={list.loadMore}>载入更多</Button>}
    </div>
  </section>;
}
