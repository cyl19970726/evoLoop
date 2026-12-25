/** The right half of an agent's page: what it has, and which addresses pressed in a chat are shown in it. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { localAddress } from "../src/renderer/pages/scene/address";
import { tabsOf } from "../src/renderer/pages/scene/entry";

test("a team agent's session is looked at: its preview, changes and files, and nothing that writes", () => {
  assert.deepEqual(tabsOf(null), ["preview", "changes", "files"]);
});

test("an address of this machine pressed in a chat names a port and a path; any other is left to the browser", () => {
  assert.deepEqual(localAddress("http://127.0.0.1:5173"), { port: 5173, path: "/" });
  assert.deepEqual(localAddress("http://localhost:3000/a?b=1#c"), { port: 3000, path: "/a?b=1#c" });
  assert.deepEqual(localAddress("http://[::1]:8080/x"), { port: 8080, path: "/x" });
  assert.deepEqual(localAddress("http://0.0.0.0:4000/"), { port: 4000, path: "/" });
  for (const other of ["https://localhost:3000/", "http://example.com:3000/", "http://127.0.0.1.example.com/", "mailto:a@b", "src/a.ts", "http://localhost:0/"]) {
    assert.equal(localAddress(other), null, other);
  }
});
