import assert from "node:assert/strict";
import test from "node:test";
import { GIB, minimumFreeBytes } from "@evoloop/contracts";
import type { Reader, UnitOfWork } from "@evoloop/contracts/ports";
import { WorkflowService } from "@evoloop/core";
import { authConfigSchema } from "../src/auth.js";
import { buildServer } from "../src/server.js";

test("host disk space reports the same threshold as release and is readable only by project members", async t => {
  const projectId = "84000001-0000-4000-8000-000000000001";
  const otherId = "84000001-0000-4000-8000-000000000002";
  const token = "r".repeat(40);
  const stamp = "2026-12-08T00:00:00.000Z";
  const project = { id: projectId, title: "Test project", createdAt: stamp };
  const uow = { read: async <T>(scope: string, action: (reader: Reader) => Promise<T>) =>
    action({ getProject: async () => scope === projectId ? project : null } as Reader) } as UnitOfWork;
  const service = new WorkflowService({ uow, clock: { now: () => stamp }, ids: { next: () => projectId }, hasher: { hash: () => "" } });
  const credentials = authConfigSchema.parse([{ token, actorId: "reader", projectIds: [projectId], permissions: [] }]);
  const app = await buildServer({ credentials, service });
  t.after(() => app.close());
  const get = (id: string, authorized = true) => app.inject({ url: `/api/projects/${id}/runtime/disk-space`,
    headers: authorized ? { authorization: `Bearer ${token}` } : {} });

  assert.equal((await get(projectId, false)).statusCode, 401);
  assert.equal((await get(otherId)).statusCode, 403);
  const response = await get(projectId);
  assert.equal(response.statusCode, 200, response.body);
  const { availableBytes, minimumBytes, ...rest } = response.json();
  assert.ok(Number.isSafeInteger(availableBytes) && availableBytes >= 0, "reads the volume's available bytes");
  assert.equal(minimumBytes, minimumFreeBytes(process.env.EVOLOOP_MIN_FREE_GIB));
  assert.deepEqual(rest, {}, "paths and host details stay private");
  assert.equal(minimumFreeBytes(undefined), 5 * GIB);
  assert.equal(minimumFreeBytes("3.5"), 3.5 * GIB);
  assert.throws(() => minimumFreeBytes("invalid"), /EVOLOOP_MIN_FREE_GIB/);
});
