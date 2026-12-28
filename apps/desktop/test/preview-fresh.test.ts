// When the preview reads its page again by itself after a Turn changed files (session/edited.ts, scene/stale.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { changedBy, firstWatch, watch, type StepSeen, type TurnSeen } from "../src/renderer/pages/session/edited";
import { stale } from "../src/renderer/pages/scene/stale";
import { alreadyThere, byHand, noPreview } from "../src/shared/preview";

const turn = (id: string, running: boolean, more: Partial<TurnSeen> = {}): TurnSeen => ({ id, startedAt: `2026-01-0${id.slice(1)}`, running, changed: false, ...more });
const edit = (id: string, turnId: string): StepSeen => ({ id, turnId, edits: true, command: false, ended: true });
const command = (id: string, turnId: string, ended = true): StepSeen => ({ id, turnId, edits: false, command: true, ended });

test("a Turn that changed files is told of when it is over, with when the change was seen", () => {
  const kept = firstWatch([turn("t1", true)], [], 100);
  assert.deepEqual(watch(kept, [turn("t1", true)], [edit("s1", "t1")], 200), []);
  assert.equal(kept.edited, null, "not while it runs");
  assert.deepEqual(watch(kept, [turn("t1", false)], [edit("s1", "t1")], 300), []);
  assert.deepEqual(kept.edited, { at: 200, since: 100 });
  watch(kept, [turn("t1", false)], [edit("s1", "t1")], 400);
  assert.deepEqual(kept.edited, { at: 200, since: 100 }, "once");
});

test("what had ended before the session was opened, and older Turns read in later, are not changes", () => {
  const kept = firstWatch([turn("t2", false, { changed: true })], [edit("s2", "t2")], 100);
  watch(kept, [turn("t2", false, { changed: true }), turn("t1", false, { changed: true })], [edit("s2", "t2"), edit("s1", "t1")], 200);
  assert.equal(kept.edited, null);
});

test("a Turn that ran whole while nobody looked counts from when it is seen", () => {
  const kept = firstWatch([turn("t1", false)], [], 100);
  watch(kept, [turn("t1", false), turn("t2", false)], [edit("s2", "t2")], 500);
  assert.deepEqual(kept.edited, { at: 500, since: 500 });
});

test("a Turn's own record that it changed files is taken where no step says so", () => {
  const kept = firstWatch([turn("t1", true)], [], 100);
  assert.deepEqual(watch(kept, [turn("t1", false, { changed: true })], [], 300), []);
  assert.deepEqual(kept.edited, { at: 300, since: 100 });
});

test("where only commands ran, what changed is asked of the service", () => {
  const kept = firstWatch([turn("t1", true)], [command("s1", "t1")], 100);
  assert.deepEqual(watch(kept, [turn("t1", false)], [command("s1", "t1")], 300), ["t1"]);
  assert.equal(kept.edited, null);
  changedBy(kept, "t1");
  assert.deepEqual(kept.edited, { at: 100, since: 100 }, "when the command was seen");
  const quiet = firstWatch([turn("t1", true)], [], 100);
  assert.deepEqual(watch(quiet, [turn("t1", false)], [], 300), [], "nothing ran: nothing to ask");
});

test("a command after the last change seen is asked about too: what it wrote is later than the change", () => {
  const kept = firstWatch([turn("t1", true)], [], 100);
  watch(kept, [turn("t1", true)], [edit("s1", "t1")], 200);
  watch(kept, [turn("t1", true)], [edit("s1", "t1"), command("s2", "t1", false)], 300);
  watch(kept, [turn("t1", true)], [edit("s1", "t1"), command("s2", "t1")], 350);
  assert.deepEqual(watch(kept, [turn("t1", false)], [edit("s1", "t1"), command("s2", "t1")], 400), ["t1"]);
  assert.deepEqual(kept.edited, { at: 200, since: 100 }, "what is already known is not waited with");
  changedBy(kept, "t1");
  assert.deepEqual(kept.edited, { at: 350, since: 100 }, "when the command ended");
  const before = firstWatch([turn("t1", true)], [], 100);
  watch(before, [turn("t1", true)], [command("s1", "t1")], 200);
  watch(before, [turn("t1", true)], [command("s1", "t1"), edit("s2", "t1")], 300);
  assert.deepEqual(watch(before, [turn("t1", false)], [command("s1", "t1"), edit("s2", "t1")], 400), [], "nothing ran after the change");
});

const page = { state: "ready" as const, loadedAt: 100 as number | null, usedAt: null as number | null };
const edited = { at: 200, since: 150 };
const fresh = () => ({ reloaded: null as number | null, marked: null as number | null });

test("a page loaded before the change is read again, one loaded after it is left", () => {
  assert.equal(stale(edited, page, false, fresh()), "reload");
  assert.equal(stale(edited, { ...page, loadedAt: 250 }, false, fresh()), null);
  assert.equal(stale(null, page, false, fresh()), null);
  assert.equal(stale(edited, { ...page, loadedAt: null }, false, fresh()), null);
  assert.equal(stale(edited, { ...page, state: "failed" }, false, fresh()), null);
  assert.equal(stale(edited, page, false, { reloaded: 200, marked: null }), null, "asked once");
});

test("a page somebody is at is not read again: it is marked, and stays marked", () => {
  assert.equal(stale(edited, page, true, fresh()), "mark", "picking, or picked and not sent");
  assert.equal(stale(edited, { ...page, usedAt: 160 }, false, fresh()), "mark", "clicked or typed in during the Turn");
  assert.equal(stale(edited, { ...page, usedAt: 120 }, false, fresh()), "reload", "before the Turn");
  assert.equal(stale(edited, page, false, { reloaded: null, marked: 200 }), "mark", "let go of since: still theirs to read again");
  assert.equal(stale(edited, { ...page, loadedAt: 250 }, false, { reloaded: null, marked: 200 }), null, "read again by hand");
  const later = { at: 400, since: 300 }, marked = { reloaded: null, marked: 200 };
  assert.equal(stale(later, { ...page, usedAt: 160 }, false, marked), "mark", "what they filled in is still in it");
  assert.equal(stale(later, { ...page, usedAt: null }, false, marked), "reload", "marked for a pick alone: nothing in it to lose");
  assert.equal(stale(later, { ...page, usedAt: 90 }, false, marked), "reload", "used before this page was loaded");
  assert.equal(stale(later, { ...page, loadedAt: 250, usedAt: 260 }, false, marked), "reload", "read again since it was marked");
});

test("a click or typing in the view is the person's, the pointer going over it is not", () => {
  for (const type of ["mouseDown", "keyDown", "rawKeyDown", "touchStart", "gestureTap"]) assert.ok(byHand(type), type);
  for (const type of ["mouseMove", "mouseWheel", "mouseEnter", "gestureScrollUpdate", "mouseUp"]) assert.ok(!byHand(type), type);
});

test("the page asked for by the client itself is left where it is already there", () => {
  const shown = { ...noPreview, port: 3000, path: "/shop" };
  assert.ok(alreadyThere(shown, 3000, "/shop"));
  assert.ok(alreadyThere({ ...shown, state: "loading" }, 3000, "/shop"));
  assert.ok(!alreadyThere(shown, 3000, "/"));
  assert.ok(!alreadyThere(shown, 3001, "/shop"));
  assert.ok(!alreadyThere({ ...shown, state: "failed" }, 3000, "/shop"), "one that did not come is asked for again");
});
