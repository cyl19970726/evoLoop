/** The skills given to the team, as the client reads them of the service. That one was put there or taken away is told by no event. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { TeamSkillsView } from "@evoloop/contracts/role-skills";
import { client, see, service, signedIn, tempDir } from "./fixture/setup";

const ref = { name: "roleSkills" } as const, roleId = "00000000-0000-4000-8000-000000000101";
const has = (...names: string[]): TeamSkillsView => ({ commit: "a".repeat(40), items: [{ roleId, skills: names.map(name => ({ name, source: "evoloop", description: null, contentHash: "b".repeat(64) })), missing: [] }] });
const names = (item: { data?: TeamSkillsView | null }) => item.data?.items[0]?.skills.map(skill => skill.name).join(",");

test("all of them in one reading, and again each time the page is opened, though nothing said that they changed", async t => {
  const from = await service(t), app = client(t, tempDir(t)); let now = has("evoloop-workflow");
  from.routes = (method, path) => method === "GET" && path === "/role-skills" ? { status: 200, body: now } : null;
  const spaceId = await signedIn(app, from), first = see<TeamSkillsView>(app, spaceId, ref);
  await first.until(item => names(item) === "evoloop-workflow" && item.freshness === "current"); first.leave(); now = has("evoloop-workflow", "shop-lookup");
  await see<TeamSkillsView>(app, spaceId, ref).until(item => names(item) === "evoloop-workflow,shop-lookup" && item.freshness === "current");
});

test("an answer that is no such list is not taken for one, and a service without it says so", async t => {
  const from = await service(t), app = client(t, tempDir(t)); from.routes = (method, path) => method === "GET" && path === "/role-skills" ? { status: 200, body: { commit: null } } : null;
  const spaceId = await signedIn(app, from), read = see<TeamSkillsView>(app, spaceId, ref);
  assert.equal((await read.until(item => item.freshness === "failed")).data, null); read.leave(); from.routes = null;
  assert.equal((await see<TeamSkillsView>(app, spaceId, ref).until(item => item.error?.code === "HTTP_404")).data, null);
});
