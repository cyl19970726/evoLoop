// 文档 with no document open (docs/frontend/pages/documents.md), as the canvas draws it: the title with how many documents
// there are and where they sit, then 每天读的, 按任务看 and 不属于任何任务的 (DocumentGroups.tsx). 按时间查看 — and any address
// that names a search or filter — shows the flat table with its search and filters above it. The inner rail lists no
// documents on this page; it keeps only the section links.
import { useEffect, useState } from "react";
import { hasPermission } from "@evoloop/contracts";
import { Button, cn } from "@evoloop/ui";
import { ActionForm, option, type MutationContext } from "../../shared/ActionForm";
import { useContextRailShown } from "../../shared/ui/ContextRail";
import { useMediaQuery } from "../../shared/ui/useMediaQuery";
import { DocumentFilters } from "./DocumentFilters";
import { readDocumentNarrowLayout, writeDocumentNarrowLayout, type DocumentNarrowLayout } from "./documentNarrowLayout";
import { ReadingSpaceSwitch } from "../../shared/ui/ReadingSpaceSwitch";
import { DocumentGroups, useDocumentOverview } from "./DocumentGroups";
import { countLine, documentCounts } from "./documentGroupModel";
import { pageMuted, pageStack, pageWidth } from "../../shared/ui/pageBlocks";
import { DocumentTable } from "./DocumentTable";
import { kindLabel, listConditionsFrom, listQuery } from "./documentPresentation";
import { currentPath, navigate, onBeforeNavigate, onNavigate, replaceAddressNow, replaceQuietly } from "../../shared/navigation";
import { searchRestMs, useDocumentListState } from "./documentListState";
import { useDocumentList } from "./useDocumentList";
import { useRereadOnReturn } from "../../shared/ui/rereadOnReturn";
import { UploadDocument } from "./UploadDocument";

export function DocumentIndex({ context }: { context: MutationContext }) {
  const { projectId } = context;
  const scope = `${context.principal.actorId}:${projectId}`;
  const [state, update] = useDocumentListState(scope);
  // The address carries the list conditions (`?kind=brief&status=draft&q=关键词`; 组织复盘 opens `?kind=organization_review`): an address
  // that names any wins when the page opens, a bare one keeps what this tab had and writes it back. After that each change is a
  // history entry, so a refresh, a shared link and back all give the same list.
  const listPath = `/p/${projectId}/documents`;
  const [synced, setSynced] = useState(false);
  useEffect(() => {
    const named = listConditionsFrom(currentPath().split("?")[1] ?? "");
    if (named.named) update({ kind: named.kind, status: named.status, query: named.query, byTime: named.byTime });
    else { const wanted = listQuery(state); if (wanted) replaceQuietly(`${listPath}?${wanted}`); }
    setSynced(true);
    return onNavigate(() => {
      const [path, query = ""] = currentPath().split("?");
      if (path !== listPath) return;
      const back = listConditionsFrom(query);
      update({ kind: back.kind, status: back.status, query: back.query, byTime: back.byTime });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!synced) return;
    const [path, query = ""] = currentPath().split("?");
    if (path !== listPath) return;
    const wanted = listQuery(state), shown = listConditionsFrom(query);
    if (wanted === listQuery(shown)) return;
    const address = `${listPath}${wanted ? `?${wanted}` : ""}`;
    // Typing rests before it becomes an address, so one word is one history entry rather than one per letter.
    const timer = window.setTimeout(() => {
      // The reader may have opened a document (this component stays mounted behind it) in the meantime; a sync
      // this late must not drag them back to the list by writing its address over whatever they navigated to.
      if (currentPath().split("?")[0] !== listPath) return;
      navigate(address);
    }, state.query.trim() === shown.query ? 0 : searchRestMs);
    // Leaving for some other page before the delay above settles must not just drop the sync — the list's own
    // history entry would then carry the words typed before whatever was last synced, not what the reader is
    // actually leaving behind, so Back, and a document opened from here reading its own way back
    // (shared/ui/shared.tsx's documentReturnHref, app/App.tsx's own onNavigate bookkeeping), both give a
    // different list than the one actually searched before clicking through. Fold the still-pending address into
    // the list's own entry first, with replaceAddressNow — not `navigate(address, {replace:true})`: that still
    // goes through the router's own microtask batching, and a replace immediately followed by the push this
    // listener is reacting to collapses into one real pushState (@tanstack/history's own throttling), so the
    // browser's own history — what Back reads — never actually saw the replace, only the router's in-memory
    // position did (which is why the document's own 返回文档列表, reading that position, got it right while Back
    // did not).
    const unBefore = onBeforeNavigate(target => {
      if (target.split("?")[0] === listPath) return; // navigate()'s own call above, or another rewrite of this page
      window.clearTimeout(timer);
      replaceAddressNow(address);
    });
    return () => { window.clearTimeout(timer); unBefore(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [synced, state.kind, state.status, state.query, state.byTime]);
  const list = useDocumentList(projectId, state, update);
  useRereadOnReturn(() => void list.reread());
  const railShown = useContextRailShown();
  // null until first opened. After that the two forms stay mounted and are only hidden, so closing and opening again keeps what was typed.
  const [create, setCreate] = useState<boolean | null>(null);
  const canWrite = hasPermission(context.principal, projectId, "document");
  // A phone — 760px, the same breakpoint 任务表格 itself uses for its own 列表/表格 choice, not railShown's 1100px
  // (that one decides when the rail collapses to a drawer on an ordinary desktop window, a different question) —
  // defaults to the compact list the task table also gives one; 表格 is the reader's own choice, kept for this
  // tab (documentNarrowLayout.ts).
  const phone = !useMediaQuery("(min-width: 760px)");
  const [layout, setLayoutState] = useState<DocumentNarrowLayout>(() => readDocumentNarrowLayout());
  const setLayout = (next: DocumentNarrowLayout) => { setLayoutState(next); writeDocumentNarrowLayout(next); };
  const showTable = state.byTime || list.filtered;
  const layoutSwitch = showTable && phone && <div role="tablist" aria-label="文档视图" className="inline-flex items-center gap-0.5 rounded-md">
    {(["list", "table"] as const).map(value => <Button key={value} role="tab" variant="tab" size="compact" aria-selected={layout === value}
      onClick={() => setLayout(value)}>
      {value === "list" ? "列表" : "表格"}
    </Button>)}
  </div>;
  const overview = useDocumentOverview(projectId);
  const counts = overview.groups.data ? documentCounts(overview.groups.data) : null;
  const toolbar = <div className="flex flex-col gap-2.5">
    {!railShown && <ReadingSpaceSwitch projectId={projectId} current="documents" className="w-40" />}
    <div className="flex flex-wrap items-center gap-2">
      <DocumentFilters state={state} update={update} layout="toolbar" />
      {layoutSwitch}
    </div>
  </div>;
  return <div data-ui="" className={cn(pageStack, pageWidth, "px-4 py-6 compact:px-6 compact:py-10")}>
    <header className="flex flex-wrap items-baseline gap-x-4 gap-y-2">
      <h1 tabIndex={-1} className="m-0 text-title font-semibold leading-(--leading-tight) text-foreground outline-none compact:text-display">文档</h1>
      {counts && <span className={cn(pageMuted, "text-small")} data-document-counts="">{countLine(counts)}</span>}
      <div className="ml-auto flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="compact" onClick={() => { void list.reread(); overview.reread(); }}>重新读取</Button>
        {!list.filtered && <Button variant="ghost" size="compact" onClick={() => update({ byTime: !state.byTime })}>{showTable ? "按任务查看" : "按时间查看"}</Button>}
        {canWrite && <Button variant="secondary" size="compact" aria-expanded={!!create} onClick={() => setCreate(value => !value)}>新建文档</Button>}
      </div>
    </header>
    {!railShown && !showTable && <ReadingSpaceSwitch projectId={projectId} current="documents" className="w-40" />}
    {create !== null && <div hidden={!create}><section aria-label="新建文档" className="flex flex-col gap-3 rounded-xl bg-raised p-4 border border-border compact:p-5">
      <h2 className="text-heading font-semibold text-foreground">新建文档</h2>
      {/* Both are the shared command form: a Markdown text written here, or an original uploaded as a file. */}
      <div className="flex min-w-0 flex-col gap-3">
        <ActionForm context={context} title="创建 Markdown 文档" requiredPermissions={["document"]} fields={[{ name: "title", label: "文档名称", maxLength: 240 },
          { name: "kind", label: "类型（可选）", kind: "select", optional: true, options: Object.entries(kindLabel)
            .filter(([key]) => key !== "task" && key !== "organization_review").map(([key, label]) => option(key, label)) },
          { name: "body", label: "完整 Markdown 正文", kind: "textarea", maxLength: 65536 }]}
          build={values => ({ type: "document.create", documentId: crypto.randomUUID(), title: values.title, body: values.body, kind: values.kind || null })} />
        <UploadDocument context={context} />
      </div>
    </section></div>}
    {showTable ? <DocumentTable projectId={projectId} list={list} state={state} update={update} toolbar={toolbar} actorId={context.principal.actorId} compact={phone && layout === "list"} />
      : <DocumentGroups projectId={projectId} actorId={context.principal.actorId} overview={overview} />}
  </div>;
}
