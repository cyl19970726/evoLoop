/** The whole of a skill, read when it is asked for, at the version the service named. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { requestHandler } from "../src/main/requests";
import { client, seeLink, service, signedIn, tempDir } from "./fixture/setup";

const roleId = "00000000-0000-4000-8000-000000000101", commit = "a".repeat(40), hash = "b".repeat(64);

test("at that version, without what stands above it for the engine; what cannot be read is said to be so", async t => {
  const from = await service(t), app = client(t, tempDir(t)), request = requestHandler(app, async () => undefined), asked: string[] = [];
  let body = "---\nname: shop-refund\ndescription: 登记退款\n---\n\n# 登记退款\n\n先查。\n\n---\n\n再登记。\n";
  from.routes = (method, path, _body, query) => { if (method !== "GET" || !path.startsWith("/roles/")) return null; asked.push(`${path}?${query}`); return { status: 200, body: { path: "x", commit, contentHash: hash, body, references: [] } }; };
  const spaceId = await signedIn(app, from), read = () => request("skill.words", { spaceId, roleId, name: "shop-refund", commit, hash });
  await seeLink(app, spaceId).until(link => link.state === "online");
  assert.deepEqual(await read(), { ok: true, value: { words: "# 登记退款\n\n先查。\n\n---\n\n再登记。" } }, "a line across the text further down is the text's own");
  assert.deepEqual(asked, [`/roles/${roleId}/skills/shop-refund?commit=${commit}&hash=${hash}`]);
  body = "没有开头的一篇。"; assert.deepEqual(await read(), { ok: true, value: { words: body } });
  from.routes = method => method === "GET" ? { status: 409, body: { code: "FIXED_SOURCE_UNAVAILABLE", message: "x" } } : null;
  const reply = await read(); assert.equal(reply.ok, false); assert.equal(!reply.ok && reply.error.code, "FIXED_SOURCE_UNAVAILABLE");
});
