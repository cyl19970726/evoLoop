// The command schema is not in the first load: app/recoveryIntent.ts imports it when a command needs it. While it cannot be fetched no intent is kept,
// which App.tsx answers with "not attempted" and a form with "not sent" (use-command.test.ts). A file of its own: here the import fails.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import type { Command } from "@evoloop/contracts";

let away = true, asked = 0;
registerHooks({ resolve(specifier, context, next) {
  if (specifier === "@evoloop/contracts" && context.parentURL?.includes("recoveryIntent")) { asked += 1; if (away) throw new Error("the file is gone"); }
  return next(specifier, context);
} });
const { recoveryIntent, rememberRecoveryIntent } = await import("../src/app/recoveryIntent.ts");

const projectId = "11111111-1111-4111-8111-111111111111", operationId = "22222222-2222-4222-8222-222222222222", taskId = "33333333-3333-4333-8333-333333333333";
const command: Command = { type: "task.create", projectId, operationId, taskId, title: "一件事", content: "正文", acceptance: "能读到", owner: "Lead" };
const receipt = { actorId: "owner", projectId, operationId, taskId, commandType: "task.create", createdAt: "2026-10-26T00:00:00Z" };

test("while the command schema cannot be fetched no intent is kept, and the next command asks for it again", async () => {
  assert.equal(asked, 0, "opening the page does not ask for it");
  await assert.rejects(rememberRecoveryIntent("owner", command), "never answered as if it had been kept");
  await assert.rejects(rememberRecoveryIntent("owner", command));
  assert.equal(asked, 2);
  assert.equal(await recoveryIntent(receipt), null, "nothing of it stays behind");
  away = false;
  assert.match((await rememberRecoveryIntent("owner", command))!, /^[0-9a-f]{64}$/);
  assert.deepEqual(await recoveryIntent(receipt), command);
});
