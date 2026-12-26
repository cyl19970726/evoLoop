// Refuses a live or shared PostgreSQL server before this file opens TEST_DATABASE_URL (scripts/lib/database-target.mjs).
import "../../../scripts/test-database-guard.mjs";
// The real service with one section of its private configuration wrong: it starts and runs, the rest works, and /health names the section
// (src/configuration-sections.ts). Needs `npm run build:packages`.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { before, test } from "node:test";
import { at, mine, ok, origin, restart, service, serviceLog, until } from "./own-session-harness.js";

const right = () => JSON.parse(readFileSync(at("right.json"), "utf8"));
const put = (content: unknown) => writeFileSync(at("integrations.json"), JSON.stringify(content), { mode: 0o600 });
const configuration = async () => { const reply = await fetch(`${origin}/health`); assert.equal(reply.status, 200); return (await reply.json() as { configuration: unknown }).configuration; };
let words = 0;
/** One own Session from its first word to the end of its Turn. */
const own = async () => {
  const id = randomUUID();
  await ok("/own-sessions", { operationId: randomUUID(), id, messageId: randomUUID(), text: "听开关的", mode: "branch_new", repositoryId: "app", model: "gpt-6-sol" });
  const { sessionId } = await until("at work", () => ok(`/own-sessions/${id}`), view => view.state === "open" && view.activity === "working" && !!view.sessionId);
  writeFileSync(at("switch/turn"), `完 ${words += 1}`);
  await until("over", () => ok(`/own-sessions/${id}`), view => view.activity === "idle");
  return sessionId as string;
};
const wrong = () => ({ ...right(), repositories: "not this", runtime: { ...right().runtime, grants: "not this" } });
const closed = (state: string) => ({ state: "partly", sections: [{ section: "repositories", state }, { section: "runtime.grants", state }] });
before(() => writeFileSync(at("right.json"), readFileSync(at("integrations.json"))));

test("wrong while the service runs: an own Session is opened and goes on, and only what the two sections are for is refused", async () => {
  assert.deepEqual(await configuration(), { state: "ok", sections: [] });
  const { pid } = service(); put(wrong());
  assert.deepEqual(await configuration(), closed("closed"));
  await own(); assert.equal(service().pid, pid);
});

test("wrong at the start: the service starts all the same, own Sessions work, its state is told, and corrected it says what waits for a restart", async () => {
  await restart(); assert.deepEqual(await configuration(), closed("closed"));
  assert.match(serviceLog(), /Private configuration partly: repositories closed, runtime\.grants closed/); assert.doesNotMatch(serviceLog(), /not this/);
  await own();
  assert.equal((await ok("/runtime")).available, true);
  const models = await mine("/runtime/models"); assert.equal(models.status, 503); assert.equal(models.body.code, "CONFIGURATION_SECTION_CLOSED"); assert.match(models.body.message, /runtime\.grants/);
  put(right()); assert.deepEqual(await configuration(), closed("restart"));
  await restart(); assert.deepEqual(await configuration(), { state: "ok", sections: [] }); assert.equal((await mine("/runtime/models")).status, 200);
});

test("where a mistake cannot be kept to its section the file is refused as before, the service runs on, and /health says so", async () => {
  put({ ...right(), runtime: { ...right().runtime, materialCli: "not this" } });
  assert.deepEqual(await configuration(), { state: "refused", sections: [{ section: "runtime.materialCli", state: "wrong" }] });
  put(right()); assert.deepEqual(await configuration(), { state: "ok", sections: [] }); await own();
});
