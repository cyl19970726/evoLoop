// Unit regression (no browser needed, runs in every CI pass) for DocumentTable.tsx's coverage line: it used to call
// coverageText() with `filtered: false` written in, no matter what list.filtered actually was, so "匹配 N 项" never
// showed once a kind, status or search filter narrowed the list — a reader filtering the table could not tell it
// had been filtered at all. DocumentTable now passes list.filtered through.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as ReactModule from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DocumentTable } from "../src/features/documents/DocumentTable.tsx";
import { initialListState } from "../src/features/documents/documentListState.ts";

// Shared parts written for the automatic JSX runtime expect React in scope under this test loader.
Object.assign(globalThis, { React: ReactModule });

const projectId = "11111111-1111-4111-8111-111111111111";

/** A list read that found nothing matching — `visible` empty keeps the render on the EmptyState branch, so no
 * Document fixtures are needed and useDocumentUsage's own query (enabled only once there is something to look up)
 * never fires. */
function list(patch: { items: number; visible: number; filtered: boolean }) {
  return {
    items: Array(patch.items).fill(null), visible: Array(patch.visible).fill(null),
    more: false, loading: false, checking: false, error: "", stale: false, coverage: "current" as const,
    pageError: "", errorDetail: null, observedAt: null, filtered: patch.filtered, searchPending: false,
    loadMore: () => undefined, reread: () => Promise.resolve(),
  };
}

function render(patch: { items: number; visible: number; filtered: boolean }): string {
  const client = new QueryClient();
  return renderToStaticMarkup(createElement(QueryClientProvider, { client },
    createElement(DocumentTable, {
      projectId, list: list(patch) as never, state: { ...initialListState, kind: patch.filtered ? "spec" : "all" },
      update: () => undefined, toolbar: null,
    })));
}

test("the coverage line says how many of the loaded documents matched once the list is filtered, and leaves that out when it is not", () => {
  const filtered = render({ items: 5, visible: 0, filtered: true });
  assert.match(filtered, /已载入 5 项.*匹配 0 项/, `filtered list must show how many matched: ${filtered}`);
  const unfiltered = render({ items: 0, visible: 0, filtered: false });
  assert.doesNotMatch(unfiltered, /匹配/, `an unfiltered list has nothing to call "matched": ${unfiltered}`);
});
