/** The whole of a skill, read when it is asked for, at the version the service named. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { requestHandler } from "../src/main/requests";
import type { TeamSkillsView } from "@evoloop/contracts/role-skills";
import { client, see, seeLink, service, signedIn, tempDir } from "./fixture/setup";

const roleId = "00000000-0000-4000-8000-000000000101", commit = "a".repeat(40), hash = "b".repeat(64);
const given: TeamSkillsView = { commit, items: [{ roleId, skills: [{ name: "shop-refund", source: "evoloop", description: "登记退款", contentHash: hash }], missing: [] }] };

test("at that version, without what stands above it for the engine; what cannot be read is said to be so", async t => {
  const from = await service(t), app = client(t, tempDir(t)), request = requestHandler(app, async () => undefined), asked: string[] = [];
  let body = "---\nname: shop-refund\ndescription: 登记退款\n---\n\n# 登记退款\n\n先查。\n\n---\n\n再登记。\n";
  from.routes = (method, path, _body, query) => { if (method === "GET" && path === "/role-skills") return { status: 200, body: given }; if (method !== "GET" || !path.startsWith("/roles/")) return null; asked.push(`${path}?${query}`); return { status: 200, body: { path: "x", commit, contentHash: hash, body, references: [] } }; };
  const spaceId = await signedIn(app, from), read = () => request("skill.words", { spaceId, roleId, name: "shop-refund", commit, hash });
  await seeLink(app, spaceId).until(link => link.state === "online"); await see<TeamSkillsView>(app, spaceId, { name: "roleSkills" }).until(item => item.freshness === "current");
  assert.deepEqual(await read(), { ok: true, value: { words: "# 登记退款\n\n先查。\n\n---\n\n再登记。" } }, "a line across the text further down is the text's own");
  assert.deepEqual(asked, [`/roles/${roleId}/skills/shop-refund?commit=${commit}&hash=${hash}`]);
  body = "没有开头的一篇。"; assert.deepEqual(await read(), { ok: true, value: { words: body } });
  from.routes = method => method === "GET" ? { status: 409, body: { code: "FIXED_SOURCE_UNAVAILABLE", message: "x" } } : null;
  const reply = await read(); assert.equal(reply.ok, false); assert.equal(!reply.ok && reply.error.code, "FIXED_SOURCE_UNAVAILABLE");
  from.routes = method => method === "GET" ? { status: 403, body: { code: "FORBIDDEN", message: "x" } } : null;
  const refused = await read(); assert.equal(!refused.ok && refused.error.code, "FORBIDDEN");
});

test("only what the role has by the list in hand: no other role's, no other version, and nothing before there is a list", async t => {
  const from = await service(t), app = client(t, tempDir(t)), request = requestHandler(app, async () => undefined), asked: string[] = [], other = "00000000-0000-4000-8000-000000000102";
  from.routes = (method, path) => { if (method === "GET" && path === "/role-skills") return { status: 200, body: given }; if (method !== "GET" || !path.startsWith("/roles/")) return null; asked.push(path); return { status: 200, body: { body: "x" } }; };
  const spaceId = await signedIn(app, from), read = async (more: object = {}) => { const reply = await request("skill.words", { spaceId, roleId, name: "shop-refund", commit, hash, ...more }); return reply.ok ? "read" : reply.error.code; };
  await seeLink(app, spaceId).until(link => link.state === "online"); assert.equal(await read(), "SKILL_NOT_GIVEN");
  await see<TeamSkillsView>(app, spaceId, { name: "roleSkills" }).until(item => item.freshness === "current");
  for (const more of [{ roleId: other }, { name: "shop-lookup" }, { commit: "c".repeat(40) }, { hash: "d".repeat(64) }]) assert.equal(await read(more), "SKILL_NOT_GIVEN", JSON.stringify(more));
  assert.deepEqual(asked, []); assert.equal(await read(), "read");
  await from.close(); await seeLink(app, spaceId).until(link => link.state === "offline"); assert.equal(await read(), "OFFLINE");
});
