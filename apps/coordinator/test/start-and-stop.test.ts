// What the service starts it also stops. A loop left out of the stop is not seen when the service runs: its timer keeps no process alive, so it ends all the same,
// with that loop writing until the last moment (tests/integration/coordinator-start.test.ts starts the service for real).
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const at = (path: string) => fileURLToPath(new URL(`../src/${path}`, import.meta.url));
const text = ["main.ts", ...(existsSync(at("parts")) ? readdirSync(at("parts")).map(name => `parts/${name}`) : [])].map(name => readFileSync(at(name), "utf8")).join("\n");
const named = (call: RegExp) => new Set([...text.matchAll(call)].map(match => match[1]!));

test("every loop that main.ts and its parts start is stopped by them as well", () => {
  const started = named(/\b(\w+)\??\.start\(\)/g), stopped = named(/\b(\w+)\??\.stop(?:All)?\(\)/g);
  for (const name of ["groupHarnessPump", "groupNoticePump", "messagePump", "runner"]) assert.ok(started.has(name), `${name} is not started, or no longer found this way`);
  assert.deepEqual([...started].filter(name => !stopped.has(name)), []);
});
