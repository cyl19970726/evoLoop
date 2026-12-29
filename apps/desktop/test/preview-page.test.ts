/** What a preview view does with its page: when showing loads one, and what is told of typing. */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { toLoad, watchLoading, watchStart, watchTyping } from "../src/main/preview-page";

test("showing a port loads nothing over the page asked for, nor over one that moved itself to that port", () => {
  assert.equal(toLoad(3000, { port: 3000, path: "/a" }, 3000), null);
  // Asked for 3000, the page went on to 3001 and was typed into: showing 3001 is showing what is there.
  assert.equal(toLoad(3000, { port: 3001, path: "/form" }, 3001), null);
  assert.equal(toLoad(3000, { port: 3000, path: "/a" }, 5173), "/");
  assert.equal(toLoad(null, { port: 3001, path: "/form" }, 3001), "/form");
  assert.equal(toLoad(null, { port: null, path: "/" }, 3000), "/");
});

test("typing is told of keys alone, and goes with the page it was typed into", () => {
  const contents = new EventEmitter(), said: Array<number | null> = [];
  watchTyping(contents, more => said.push(more.typedAt));
  const told = (event: string, ...args: unknown[]) => { said.length = 0; contents.emit(event, {}, ...args); return said.map(at => at === null ? "gone" : "typed"); };
  for (const type of ["mouseDown", "mouseUp", "mouseWheel", "mouseMove", "gestureTap", "gestureScrollBegin"]) assert.deepEqual(told("input-event", { type }), [], type);
  assert.deepEqual(told("input-event", { type: "keyDown" }), ["typed"]);
  assert.deepEqual(told("input-event", { type: "rawKeyDown" }), ["typed"]);
  // A move within the page, and a load given up for another or of a frame inside, leave it.
  assert.deepEqual(told("did-navigate-in-page", "http://localhost:3000/#a", true), []);
  assert.deepEqual(told("did-fail-load", -3, "aborted", "http://localhost:3000/", true), []);
  assert.deepEqual(told("did-fail-load", -105, "no name", "http://localhost:3000/in", false), []);
  assert.deepEqual(told("did-navigate", "http://localhost:3000/next", 200), ["gone"]);
  assert.deepEqual(told("did-fail-load", -105, "no name", "http://localhost:3000/", true), ["gone"]);
  assert.deepEqual(told("render-process-gone", { reason: "crashed" }), ["gone"]);
});

test("a load counts from when it began, so that what changed while it ran is not taken as seen", () => {
  const contents = new EventEmitter();
  let now = 100;
  const began = watchLoading(contents, () => now);
  const start = (more: object) => contents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false, ...more });
  start({}); now = 200;
  assert.equal(began(), 100);
  // A move within the page and a load of a frame inside leave the page as it was loaded.
  start({ isSameDocument: true }); start({ isMainFrame: false });
  assert.equal(began(), 100);
  start({});
  assert.equal(began(), 200);
});

test("a load that begins is said at once with the time it keeps when done", () => {
  const contents = new EventEmitter(), said: unknown[] = [];
  let now = 1_000;
  const began = watchLoading(contents, () => now);
  watchStart(contents, began, url => url.startsWith("http://localhost:") || url.startsWith("http://page.localhost/") ? new URL(url) : null, more => said.push(more));
  const start = (more: object) => contents.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false, url: "http://localhost:5173/", ...more });
  now = 2_000;
  start({});
  assert.deepEqual(said, [{ state: "loading", loadedAt: 2_000, message: null, external: null, going: null }]);
  assert.equal(began(), 2_000);
  // A move within the page, a frame's own, and an address outside, which is not followed: nothing is said.
  now = 3_000;
  start({ isSameDocument: true });
  start({ isMainFrame: false });
  start({ url: "https://example.com/" });
  assert.equal(said.length, 1);
  // A page of the files says which one it is on its way to, before the view stands there.
  start({ url: "http://page.localhost/demo/b.html?x=1" });
  assert.equal(said.at(-1)?.going, "/demo/b.html?x=1");
});
