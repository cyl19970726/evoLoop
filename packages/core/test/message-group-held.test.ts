// What the roster records about where a held group came from (heldFrom), so that handing it back returns it there.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Principal } from "@evoloop/contracts";
import type { Transaction } from "@evoloop/contracts/ports";
import type { MessageGroup, MessageGroupCommand } from "@evoloop/contracts/message-groups";
import { applyMessageGroup } from "../src/message-groups/index.ts";

const owner = { actorId: "owner", identityKind: "human" } as Principal;

function roster() {
  let stored: MessageGroup | null = null;
  const tx = { getRuntimeSession: async () => ({}), messageGroups: {
    getMessageGroup: async () => stored, findMessageGroupBySource: async () => null, findMessageGroupBySession: async () => null,
    insertMessageGroup: async (value: MessageGroup) => { stored = value; }, updateMessageGroup: async (value: MessageGroup) => { stored = value; },
    setMessageGroupHealth: async () => {},
  } } as unknown as Transaction;
  const send = async (command: Record<string, unknown>) => {
    await applyMessageGroup(tx, owner, { projectId: "p", operationId: "o", groupId: "g", expectedVersion: stored?.version, note: "why", ...command } as MessageGroupCommand,
      "2026-12-13T00:00:00.000Z");
    return stored!.heldFrom;
  };
  const register = (state: "trial" | "active") => send({ type: "message.group.register", sessionId: "s", state, trialUntil: null, label: "群" });
  return { send, register, set: (state: string) => send({ type: "message.group.update", state }) };
}

async function held(from: "trial" | "active", as: "human" | "paused") {
  const group = roster();
  await group.register(from);
  await group.set(as);
  return group;
}

test("taking a group over records the state it left", async () => {
  for (const from of ["trial", "active"] as const) {
    const group = roster();
    assert.equal(await group.register(from), null);
    assert.equal(await group.set("human"), from);
  }
});

test("pausing a group records the state it left", async () => {
  for (const from of ["trial", "active"] as const) {
    const group = roster();
    await group.register(from);
    assert.equal(await group.set("paused"), from);
  }
});

test("between taken over and paused the record stays", async () => {
  assert.equal(await (await held("active", "human")).set("paused"), "active");
  assert.equal(await (await held("trial", "paused")).set("human"), "trial");
});

test("changing another setting of a held group leaves the record", async () => {
  assert.equal(await (await held("active", "human")).send({ type: "message.group.update", label: "改名" }), "active");
});

test("handing a group back clears the record, whichever of the two it is set to", async () => {
  assert.equal(await (await held("active", "human")).set("active"), null);
  assert.equal(await (await held("active", "paused")).set("trial"), null);
});

test("retiring a held group clears the record", async () => {
  assert.equal(await (await held("trial", "human")).set("retired"), null);
});

test("a group on trial with no date, taken over and handed back where it came from, is still on trial", async () => {
  const group = await held("trial", "human");
  assert.equal(await group.set("trial"), null);
  assert.equal(await group.set("paused"), "trial", "and taken again it is recorded as trial, not as on duty");
});
