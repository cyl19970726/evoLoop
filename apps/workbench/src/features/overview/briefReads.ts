// The reads behind 今日简报, the inner rail of 今天 and one brief read in the center: a brief is a document of the kind `brief`. Kept free of components
// and of the Markdown reader, since the shell loads this with the rail (features/overview/TodayRail.tsx).
import * as React from "react";
import { api } from "../../shared/api";
import { currentPath, onAddressChange } from "../../shared/navigation";
import { useProjectQuery } from "../../shared/query";
import { href } from "../../shared/ui/shared";
import { briefShelf, dayKeyOf, type BriefShelf } from "./todayPresentation";

/** The address that shows one brief in the center of 今天. */
export const briefHref = (projectId: string, documentId: string): string => `${href(projectId, "overview")}?brief=${encodeURIComponent(documentId)}`;
/** Every brief, in 工作 › 文档 filtered to the type. */
export const allBriefsHref = (projectId: string): string => `${href(projectId, "documents")}?kind=brief`;

/** The brief the address asks for (`?brief=`), or null on the 今天 page itself. Follows the address as it changes. */
export function useBriefParam(): string | null {
  const path = React.useSyncExternalStore(onAddressChange, currentPath, currentPath);
  const [pathname = "", query = ""] = path.split("?");
  return /\/overview\/?$/.test(pathname) ? new URLSearchParams(query).get("brief") || null : null;
}

/** The reader's own day. Checked again each minute and when the window gets focus, so a page left open over midnight moves to the new day. */
export function useTodayKey(): string {
  const [key, setKey] = React.useState(() => dayKeyOf(new Date()));
  React.useEffect(() => {
    const check = () => setKey(dayKeyOf(new Date()));
    const timer = window.setInterval(check, 60_000);
    window.addEventListener("focus", check);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", check); };
  }, []);
  return key;
}

/** The first page of briefs (the service lists them newest revision first, 50 a page): the rail, the card and the reader share this one read. */
export function useBriefs(projectId: string, enabled = true) {
  return useProjectQuery(projectId, ["today", "briefs"], async signal => {
    const result = await api().documents(projectId, undefined, "brief", undefined, signal);
    if (!Array.isArray(result?.items) || result.items.some(item => item.projectId !== projectId || item.kind !== "brief")) throw new Error("简报列表返回了其他范围的文档");
    return { items: result.items, more: !!result.nextCursor };
  }, { enabled, retry: false });
}

export function useBriefShelf(projectId: string, enabled = true): { shelf: BriefShelf | null; more: boolean; read: ReturnType<typeof useBriefs>; todayKey: string } {
  const read = useBriefs(projectId, enabled);
  const todayKey = useTodayKey();
  const shelf = React.useMemo(() => read.data ? briefShelf(read.data.items, todayKey) : null, [read.data, todayKey]);
  return { shelf, more: read.data?.more ?? false, read, todayKey };
}

export function useBriefBody(projectId: string, documentId: string | null, enabled: boolean) {
  return useProjectQuery(projectId, ["today", "brief", documentId], async () => {
    const value = await api().document(projectId, documentId!);
    if (value.document.projectId !== projectId || value.document.id !== documentId) throw new Error("简报响应与所选文档不符");
    return value;
  }, { enabled: enabled && !!documentId, retry: false });
}
