// Tasks written before the rule that nobody could sign for: the task list says what to copy, and that the owner is who puts it right.
import assert from "node:assert/strict";
import { test } from "node:test";
import { taskOpinionPrompt } from "@evoloop/contracts";
import type { LeaderWorkTask } from "@evoloop/contracts/work-index";
import { isProjectPerson, personsWhereReadable, type AuthConfig } from "../src/auth.ts";
import { mendAcceptance } from "../src/work-management/unsignable.ts";

const isPerson = (id: string) => id === "person";
const task = (consumer: string, acceptanceMode: string | null, change: Record<string, unknown> = {}) => ({
  kind: "task", taskId: "t", owner: "role", phase: "awaiting_acceptance", nextAction: "原来的话", reader: null, flowSteps: null,
  responsible: { kind: "consumer", id: consumer, label: `验收者 ${consumer}` },
  delivery: { deliveryId: "d", consumer, acceptanceMode }, ...change } as unknown as LeaderWorkTask);
const lines = `"acceptanceTarget": "human",\n"acceptancePurpose": "acceptance"`;

test("a person named where an agent signs: the owner reopens it and copies two lines", () => {
  const mended = mendAcceptance(task("person", "independent_agent"), isPerson);
  assert.match(mended.nextAction, /person 是真人/);
  assert.match(mended.nextAction, /task\.reopen.*task\.update/s);
  assert.ok(mended.nextAction.includes(lines), mended.nextAction);
  assert.deepEqual(mended.responsible, { kind: "role", id: "role", label: "负责职责" });
});

test("a person asked without saying for what: the same two lines", () => {
  const mended = mendAcceptance(task("person", "human_required", { reader: { kind: "purpose-unspecified", consumer: "person" }, responsible: { kind: "role", id: "role", label: "负责职责" } }), isPerson);
  assert.match(mended.nextAction, /没写请 person 做什么/);
  assert.ok(mended.nextAction.includes(lines), mended.nextAction);
  // Asking for an opinion only shows once the question heads the body: what it says to copy is a form the service reads.
  assert.ok(taskOpinionPrompt(/## 请你给意见\n[\s\S]*$/.exec(mended.nextAction)?.[0] ?? ""), mended.nextAction);
});

test("everything else is given as it was read", () => {
  for (const item of [task("check", "independent_agent"), task("person", null), task("person", "human_required", { reader: { kind: "acceptance", consumer: "person" } }),
    task("person", "independent_agent", { phase: "rework" }), task("person", "independent_agent", { phase: "awaiting_close" }), task("person", "independent_agent", { delivery: null }),
    // A Flow's own members sign, not the consumer.
    task("person", "independent_agent", { flowSteps: [{ actorId: "check", state: "waiting" }] })])
    assert.equal(mendAcceptance(item, isPerson), item);
});

test("an identity file that cannot be read makes nobody a person, says so once, and keeps nothing from being read", async () => {
  const identities = [{ actorId: "person", projectIds: ["p"], identityKind: "human" }] as unknown as AuthConfig, said: unknown[] = [];
  let broken = false; const personsOf = personsWhereReadable(async () => { if (broken) throw new SyntaxError("half written"); return identities; }, error => said.push(error));
  assert.equal((await personsOf("p"))("person"), true); assert.equal((await personsOf("p"))("person"), isProjectPerson(identities, "p", "person"));
  broken = true; assert.equal((await personsOf("p"))("person"), false); await personsOf("p"); assert.equal(said.length, 1, "not with every reading");
  broken = false; assert.equal((await personsOf("p"))("person"), true); broken = true; await personsOf("p"); assert.equal(said.length, 2, "broken once more");
});
