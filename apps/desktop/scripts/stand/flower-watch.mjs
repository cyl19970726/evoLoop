/**
 * Says each new line of the shop's 来信.txt to the helper seat, once, through the message interface a client uses. A line counts when it is ended.
 * One that cannot be said is tried again; it ends by itself when the stand is gone.
 */
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { note } from "./pids.mjs";

const [, , root, helper] = process.argv, at = name => join(root, name), read = name => JSON.parse(readFileSync(at(name), "utf8"));
let said = 0, pending = null;
// So that `down` can end it with the rest.
note(root, process.pid, "花店的来信");

async function tick() {
  if (!existsSync(at("stand.json"))) process.exit(0);
  const lines = readFileSync(at("group/来信.txt"), "utf8").split("\n").slice(0, -1).filter(line => line.trim());
  if (said >= lines.length) return;
  const { origin, projects: [projectId] } = read("stand.json"), token = read("tokens.json").find(entry => entry.actorId === "系统通知").token;
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const list = await (await fetch(`${origin}/api/projects/${projectId}/seats`, { headers })).json(), seat = (list.items ?? list.seats ?? list).find(one => one.name === helper);
  // The same ids while the same line is being tried, so that an answer lost on the way does not say it twice.
  pending ??= { operationId: randomUUID(), messageId: randomUUID(), content: `群里来信：\n${lines[said]}` };
  const reply = await fetch(`${origin}/api/projects/${projectId}/seats/${seat.seatId ?? seat.id}/messages`, { method: "POST", headers, body: JSON.stringify(pending) });
  if (!reply.ok) throw new Error(`${reply.status} ${(await reply.text()).slice(0, 300)}`);
  console.log(`递给 ${helper}：${lines[said]}`);
  said += 1;
  pending = null;
}

for (;;) {
  try { await tick(); } catch (error) { console.log(`没递到，再试：${error.message}`); }
  await new Promise(done => setTimeout(done, 1000));
}
