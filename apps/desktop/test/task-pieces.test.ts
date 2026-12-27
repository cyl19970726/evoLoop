import assert from "node:assert/strict";
import { test } from "node:test";
import { headingOf, piecesOf, readOf } from "../src/renderer/pages/task/pieces";

const project = "00000000-0000-4000-8000-000000000001", url = "https://github.com/example/shop/pull/12";
const doc = (n: number) => ({ artifactRef: `document:00000000-0000-4000-8000-00000000070${n}@00000000-0000-4000-8000-00000000080${n}`,
  artifactRevision: `00000000-0000-4000-8000-00000000080${n}`, contentHash: "a".repeat(64) });
const hand = (artifactRef: string, parts?: unknown[], artifactRevision = "c".repeat(40)) =>
  ({ artifactRef, artifactRevision, projectId: project, ...(parts && { parts }) }) as never;
const read = (title: string, address = url) => [{ number: 12, snapshot: { number: 12, url: address, title, state: "open" } }] as never;
const said = (pieces: ReturnType<typeof piecesOf>) => pieces!.map(piece => [piece.label, piece.name, headingOf(piece)]);
const main = { number: 12, url };

test("a hand-in of one thing has no list of pieces", () => {
  assert.equal(piecesOf(hand(url), [{ kind: "pull_request", name: "PR" }], [], main), null);
  assert.equal(piecesOf(hand(url, []), undefined, [], main), null);
});

test("the pull request goes by its number and title, the others by what the Task called them", () => {
  const given = hand(url, [{ kind: "document", name: "装法说明", ...doc(1) }, { kind: "link", name: "链接", artifactRef: "https://example.com/trial", artifactRevision: "2026-12-26" }]);
  const pieces = piecesOf(given, [{ kind: "pull_request", name: "PR" }, { kind: "document", name: "装法说明" }, { kind: "link", name: "链接" }], read("订单按月导出"), main);
  // A piece named after its kind is not said twice.
  assert.deepEqual(said(pieces), [["PR", "#12 订单按月导出", "#12 订单按月导出"], ["文档", "装法说明", "文档「装法说明」"], ["链接", null, "链接"]]);
  assert.deepEqual(pieces![0]!.pull, { number: 12, url, state: "open" });
});

test("of a read that failed only what cannot change since is still said of how it stands; of another repository's number nothing", () => {
  const status = (state: string, stale: boolean) => [{ number: 12, stale, snapshot: { number: 12, url, title: "订单按月导出", state } }] as never;
  const of = (state: string, stale: boolean) => readOf(status(state, stale), main);
  assert.deepEqual(of("open", false), { title: "订单按月导出", state: "open" });
  // It may have been merged, or opened again, since it was last read.
  assert.deepEqual(of("open", true), { title: "订单按月导出", state: "unread" });
  assert.deepEqual(of("closed", true), { title: "订单按月导出", state: "unread" });
  assert.deepEqual(of("merged", true), { title: "订单按月导出", state: "merged" });
  assert.equal(readOf(status("merged", false), { number: 12, url: "https://github.com/example/other/pull/12" }), null);
  // Asked after and not had at all is said; not asked after yet is not.
  assert.deepEqual(readOf([{ number: 12, stale: true, snapshot: null }] as never, main), { title: null, state: "unread" });
  assert.equal(readOf([], main), null);
});

test("a title not read, or read of another repository's number, leaves the number", () => {
  const given = hand(url, [{ kind: "document", name: "装法说明", ...doc(1) }]);
  for (const pulls of [[] as never, read("别人的", "https://github.com/example/other/pull/12")]) {
    const [first] = piecesOf(given, undefined, pulls, main)!;
    assert.deepEqual([first!.label, first!.name, first!.pull], ["PR 12", null, { number: 12, url, state: null }]);
  }
});

test("the main piece is the wanted one of its kind that no name in the others claims", () => {
  const drawing = doc(2), wanted = [{ kind: "prototype" as const, name: "导出页画稿" }, { kind: "document" as const, name: "装法说明" }, { kind: "document" as const, name: "不要的", without: "不用" }];
  const pieces = piecesOf(hand(drawing.artifactRef, [{ kind: "document", name: "装法说明", ...doc(1) }], drawing.artifactRevision), wanted, [], null);
  assert.deepEqual(said(pieces), [["画稿", "导出页画稿", "画稿「导出页画稿」"], ["文档", "装法说明", "文档「装法说明」"]]);
  // Nothing wanted is left for it: it is what its address says.
  const bare = piecesOf(hand("https://example.com/page", [{ kind: "document", name: "装法说明", ...doc(1) }], "2026-12-26"), undefined, [], null);
  assert.deepEqual(said(bare)[0], ["链接", null, "链接"]);
  const other = piecesOf(hand("repo:docs/export.md", [{ kind: "document", name: "装法说明", ...doc(1) }], "1"), undefined, [], null);
  assert.deepEqual(said(other)[0], ["交来的东西", "repo:docs/export.md", "交来的东西「repo:docs/export.md」"]);
});
