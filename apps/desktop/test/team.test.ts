import assert from "node:assert/strict";
import test from "node:test";
import type { RoleRecord } from "@evoloop/contracts/roles";
import { teamOf } from "../src/main/team";

const role = (id: string, title: string, second: number, templateKey?: string) =>
  ({ id, state: "active", createdAtUtc: new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString(), proposal: { title, ...(templateKey ? { templateKey } : {}) } }) as unknown as RoleRecord;

test("the team keeps one order however the service lists the roles: the lead first, the rest as they were registered", () => {
  const roles = [role("a", "后来的", 9), role("b", "先来的", 1), role("c", "统筹", 5, "lead")];
  for (const listed of [roles, [...roles].reverse()]) assert.deepEqual(teamOf(listed, [], []).members.map(member => member.name), ["统筹", "先来的", "后来的"]);
});
