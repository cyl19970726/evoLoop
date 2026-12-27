import assert from "node:assert/strict";
import { test } from "node:test";
import { readOwnerRoles } from "../src/features/workflow/journeyRead.ts";
import { ownerOptions } from "../src/features/workflow/TaskActionsTab.tsx";

// A duty whose revision waits, or was put aside, still takes work by the text approved last (the service's rule), so a task can be given to it.
const projectId = "20000001-0000-4000-8000-000000000001";
const duty = (n: number, title: string, state: string, trialStartedAtUtc: string | null = "2026-11-01T00:00:00Z") =>
  ({ id: `20000002-0000-4000-8000-00000000000${n}`, projectId, state, trialStartedAtUtc, proposal: { title } });
const roles = [duty(1, "试着的", "trial"), duty(2, "定下的", "active"), duty(3, "定下后又改的", "candidate"), duty(4, "试行中又放一放的", "deferred"),
  duty(5, "还没批过的", "candidate", null), duty(6, "在交接的", "retirement-pending"), duty(7, "撤掉的", "retired")];
const versions: Record<string, string[]> = { [roles[2]!.id]: ["candidate", "trial", "active", "candidate"], [roles[3]!.id]: ["candidate", "trial", "deferred"] };

test("the duty pickers offer a duty with a revision waiting over approved text, under the state approved last", async t => {
  const real = globalThis.fetch; t.after(() => { globalThis.fetch = real; });
  const asked: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => {
    const path = new URL(String(input), "http://fixture").pathname; asked.push(path);
    const history = /\/roles\/([^/]+)\/revisions$/.exec(path);
    const body = history ? versions[history[1]!]?.map((state, at) => ({ roleId: history[1], version: at + 1, state })) : { items: roles, nextCursor: null };
    return new Response(JSON.stringify(body), { status: body ? 200 : 404, headers: { "content-type": "application/json" } });
  }) as typeof fetch;

  const read = await readOwnerRoles(projectId);
  assert.deepEqual(ownerOptions(roles[0]!.id, { data: read }).map(item => item.label),
    ["试着的 · 试行", "定下的 · 使用中", "定下后又改的 · 使用中", "试行中又放一放的 · 试行"]);
  // Only the two waiting over approved text have their versions read.
  assert.deepEqual(asked.filter(path => path.endsWith("/revisions")).sort(), [roles[2]!, roles[3]!].map(role => `/api/projects/${projectId}/roles/${role.id}/revisions`));
});
