// What the dialog that ends an own Session reads of its working tree says "not read" rather than "nothing".
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import test from "node:test";
import { tools } from "../src/scene/processes.js";
import type { SceneProcesses } from "@evoloop/contracts/scene";
import { own, projectId, world } from "./scene-world.js";

test("services that cannot be found out, and a check that cannot be read, are thrown and not answered as none", async t => {
  const w = await world(t), { lsof } = tools; t.after(() => Object.assign(tools, { lsof }));
  w.state.scene.onCommand(projectId, own, "npm test", 0); await w.state.scene.uncommitted(w.wt);
  assert.equal((await w.state.scene.latestCheck(projectId, own))?.passed, true);
  tools.lsof = undefined;
  await assert.rejects(w.state.scene.services(projectId, own));
  assert.equal(await w.state.scene.servesPort(projectId, own, 3000), false);
  rmSync(w.wt, { recursive: true, force: true });
  await assert.rejects(w.state.scene.latestCheck(projectId, own));
  // The page about what runs still answers, with what it could not read left out.
  const { status, body } = await w.get<SceneProcesses>("processes");
  assert.equal(status, 200, JSON.stringify(body)); assert.equal(body.check, null);
});
