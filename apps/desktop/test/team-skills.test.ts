/** The skills given to the team, as the client reads them of the service. That one was put there or taken away is told by no event. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { TeamSkillsView } from "@evoloop/contracts/role-skills";
import type { RoleStanding } from "../src/shared/abilities";
import { client, see, service, signedIn, tempDir, testCipher } from "./fixture/setup";

const ref = { name: "roleSkills" } as const, roleId = "00000000-0000-4000-8000-000000000101";
const has = (...names: string[]): TeamSkillsView => ({ commit: "a".repeat(40), items: [{ roleId, skills: names.map(name => ({ name, source: "evoloop", description: null, contentHash: "b".repeat(64) })), missing: [] }] });
/** With the usual tuning the silence of the stand-in is taken for a broken connection after a while, and everything is read again by that. */
const patient = { tuning: { gatherMs: 5, spacingMs: 0, frameMs: 5, saveMs: 5, lookupMs: 20, againMs: 20, calmMs: 0, untoldMs: 3_600_000, link: { firstWaitMs: 20, silenceMs: 60_000 } } };
const names = (item: { data?: TeamSkillsView | null }) => item.data?.items[0]?.skills.map(skill => skill.name).join(",");

test("all of them in one reading, and again each time the page is opened, though nothing said that they changed", async t => {
  const from = await service(t), app = client(t, tempDir(t), testCipher, patient); let now = has("evoloop-workflow");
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

test("while the page stays open: read again when the window is seen again, and when the connection was gone", async t => {
  const from = await service(t), app = client(t, tempDir(t), testCipher, patient); let now = has("evoloop-workflow");
  from.routes = (method, path) => method === "GET" && path === "/role-skills" ? { status: 200, body: now } : null;
  const read = see<TeamSkillsView>(app, await signedIn(app, from), ref); await read.until(item => names(item) === "evoloop-workflow" && item.freshness === "current");
  now = has("shop-lookup"); app.setVisible(false); app.setVisible(true); await read.until(item => names(item) === "shop-lookup" && item.freshness === "current");
  now = has("shop-refund"); from.drop(); await read.until(item => names(item) === "shop-refund" && item.freshness === "current");
});

test("what the service still holds that a role cannot do, and what it runs it on; read again as the skills are", async t => {
  const from = await service(t), app = client(t, tempDir(t), testCipher, patient), standing = { name: "roleStanding", id: roleId } as const;
  const view = (state: string, countsUntil: string | null, outcome = state) => ({ target: { roleId, provider: "codex", model: null, setupHash: "h" }, items: [{ capability: "open-pages", state, result: { outcome, reason: "x", countsUntil } }, { capability: "see-images", state: "has", result: null }], others: [], note: "" });
  let now = view("lacks", "2026-01-01T03:00:00.000Z"); from.routes = (method, path, _body, query) => method === "GET" && path === "/capability-check" && query?.get("roleId") === roleId ? { status: 200, body: now } : null;
  const read = see<RoleStanding>(app, await signedIn(app, from), standing);
  assert.deepEqual((await read.until(item => !!item.data && item.freshness === "current")).data, { provider: "codex", model: null, lacks: [{ capability: "open-pages", until: "2026-01-01T03:00:00.000Z" }] });
  // It is tried again: until that is over the service gives it no work that needs this, by what came out the last time.
  now = view("trying", null, "lacks"); app.setVisible(false); app.setVisible(true);
  assert.deepEqual((await read.until(item => item.data?.lacks[0]?.until !== "2026-01-01T03:00:00.000Z" && item.freshness === "current")).data!.lacks, [{ capability: "open-pages", until: null }]);
  now = view("trying", null, "has"); app.setVisible(false); app.setVisible(true); await read.until(item => item.data?.lacks.length === 0);
  now = view("lacks", null); app.setVisible(false); app.setVisible(true); await read.until(item => item.data?.lacks.length === 1);
  now = view("untried", null); app.setVisible(false); app.setVisible(true); await read.until(item => item.data?.lacks.length === 0);
  now = view("lacks", null); from.drop(); await read.until(item => item.data?.lacks.length === 1 && item.freshness === "current");
});
