// A phone's own 列表/表格 choice for 过程文档 (documentListState.ts's own "nothing here is written to storage"
// does not cover this: it is this tab's reading preference, not a list condition). Kept in sessionStorage, not
// localStorage — this is the only page that reads it, and it only needs to survive opening a document and coming
// back, not a new tab.
export type DocumentNarrowLayout = "list" | "table";
const key = "evoloop.documents.narrow-layout.v1";

const store = (): Storage | null => { try { return typeof window === "undefined" ? null : window.sessionStorage; } catch { return null; } };

export function readDocumentNarrowLayout(): DocumentNarrowLayout {
  try { return store()?.getItem(key) === "table" ? "table" : "list"; } catch { return "list"; }
}

export function writeDocumentNarrowLayout(value: DocumentNarrowLayout): void {
  try { store()?.setItem(key, value); } catch { /* kept for this tab only */ }
}
