import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { keptLook } from "../src/main/look";

const page = readFileSync(join(import.meta.dirname, "../src/renderer/index.html"), "utf8");

test("dark until another is chosen, which is written into the page it is served as and kept for the next start", t => {
  const dir = mkdtempSync(join(tmpdir(), "look-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let computer = false;
  const look = keptLook(join(dir, "kept"), () => computer);
  assert.match(look.written(page), /data-theme="dark" data-look="dark"/);
  assert.equal(look.ground(), "#111214");
  look.keep("light");
  assert.match(look.written(page), /data-theme="light" data-look="light"/);
  assert.equal(keptLook(join(dir, "kept"), () => true).ground(), "#ffffff");
  look.keep("system");
  assert.match(look.written(page), /data-theme="light" data-look="system"/);
  computer = true;
  assert.match(look.written(page), /data-theme="dark" data-look="system"/);
});

test("every colour the dark block of the palette names, the light one names too: one left out would fall back to another client's", () => {
  const palette = readFileSync(join(import.meta.dirname, "../src/renderer/palette.css"), "utf8");
  const names = (theme: string) => {
    const block = new RegExp(`^:root\\[data-theme="${theme}"\\] \\{([\\s\\S]*?)^\\}`, "m").exec(palette);
    assert.ok(block, theme);
    return new Set([...block[1]!.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/(--[a-z0-9-]+):/g)].map(found => found[1]!));
  };
  const light = names("light");
  assert.deepEqual([...names("dark")].filter(name => !light.has(name)), []);
});
