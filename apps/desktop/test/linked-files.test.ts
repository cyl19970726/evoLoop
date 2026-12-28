// A link of a reply to a full path: which of them are files of the directory the session works in (agent/files.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { fromRoot } from "../src/renderer/pages/agent/files";

test("a full path inside the directory is the path from there", () => {
  assert.equal(fromRoot("/work/shop/index.html", "/work/shop"), "index.html");
  assert.equal(fromRoot("/work/shop/docs/%E8%AF%B4%E6%98%8E.md:12", "/work/shop/"), "docs/说明.md");
  assert.equal(fromRoot("/work/shop/a/../b.md#L3", "/work/shop"), "b.md");
  assert.equal(fromRoot("/work/shop/./my%20page.html:3:7", "/work/shop"), "my page.html");
});

test("one outside it, leading out of it, or the directory itself is left as words", () => {
  for (const href of ["/work/shop-other/a.md", "/work/shop/../a.md", "/work/shop/%2e%2e/a.md", "/work/shop", "/work/shop/", "/work", "docs/a.md", "//host/work/shop/a.md", "https://example.com/work/shop/a.md"]) {
    assert.equal(fromRoot(href, "/work/shop"), null, href);
  }
  assert.equal(fromRoot("/work/shop/a.md", null), null, "the directory is not known");
});
