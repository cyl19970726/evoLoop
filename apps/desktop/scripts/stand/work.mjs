// Tasks for a stand, made with the stand's own identities: what a page shows only once work was handed over cannot be made in the client.
// Prints what the service answered, never a token, and ends with 1 when anything is refused.
//   node work.mjs <stand> make <name> <title> <minutes until it is to be used, or - for "delivered is enough"> [seat, 开发甲]
//   node work.mjs <stand> accept|redeliver|handclose|close|peek <name>…       say <seat> <name> <words>
// `accept`: its owner says it is right. `redeliver`: another Delivery, as if somebody went on with it. `handclose` (after `accept`): the owner is the
// one to close it, so the Task page offers it. `close` (after `accept`): the leader does.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";

const [root, action, ...rest] = process.argv.slice(2);
const usage = "work.mjs <stand> make <name> <title> <minutes|-> [seat] | accept|redeliver|handclose|close|peek <name>… | say <seat> <name> <words>";
if (!root || !existsSync(join(root, "stand.json")) || !["make", "accept", "redeliver", "handclose", "close", "peek", "say"].includes(action) || !rest.length) { console.error(usage); process.exit(2); }
const read = name => JSON.parse(readFileSync(join(root, name), "utf8")), { origin, projects: [projectId] } = read("stand.json"), [owner, leader] = read("tokens.json");
const made = existsSync(join(root, "made.json")) ? read("made.json") : {}, taskOf = name => made[name] ?? name;

const call = async (path, by, body) => {
  const reply = await fetch(`${origin}${path}`, { headers: { authorization: `Bearer ${by.token}`, ...(body && { "content-type": "application/json" }) }, ...(body && { method: "POST", body: JSON.stringify(body) }) });
  const value = await reply.json();
  if (!reply.ok || value.status === "rejected") throw new Error(`${body?.type ?? path} 被拒：${JSON.stringify(value).slice(0, 500)}`);
  return value;
};
const send = async (by, command) => { await call("/api/commands", by, { projectId, operationId: randomUUID(), ...command }); console.log(command.type, "好了"); };
const detail = name => call(`/api/projects/${projectId}/tasks/${taskOf(name)}`, owner);
const seat = async name => { const seats = await call(`/api/projects/${projectId}/seats`, owner), found = (seats.items ?? seats.seats ?? seats).find(one => one.name === name); if (!found) throw new Error(`没有叫 ${name} 的席位`); return found; };
const deliver = (taskId, expectedVersion, revision, reason) => send(leader, { type: "delivery.record", taskId, expectedVersion, artifactRef: "fix/login-mobile", artifactRevision: revision, contentHash: revision[0].repeat(64),
  technicalResult: "passed", technicalEvidence: "npm test 过了", reason });

try {
  if (action === "make") {
    const [name, title, minutes, seatName = "开发甲"] = rest, taskId = randomUUID(), used = minutes !== "-";
    if (!title || !(used ? Number(minutes) > 0 : true)) { console.error(usage); process.exit(2); }
    const dueAt = used ? new Date(Date.now() + Number(minutes) * 60_000).toISOString() : null;
    await send(owner, { type: "task.create", taskId, title, content: `## 目标\n${title}。\n\n关闭后下一步：无`, acceptance: "1. 金额不换行\n2. 金额靠右对齐", owner: (await seat(seatName)).roleId, affectsInterface: false, noStageReason: "试场补的",
      completionBoundary: used ? "used" : "delivered", consumer: owner.actorId, acceptanceTarget: "human", acceptancePurpose: "acceptance", ...(used && { liveUsePlan: { by: owner.actorId, dueAt, where: "结算页右上角的订单金额那一栏" } }) });
    writeFileSync(join(root, "made.json"), JSON.stringify({ ...made, [name]: taskId }));
    await send(owner, { type: "task.start", taskId, expectedVersion: 1, reason: "开工" });
    await deliver(taskId, 2, "abc1234", "金额不换行、靠右");
    console.log(name, taskId, dueAt ? `约在 ${dueAt} 去用` : "交了就行");
  } else if (action === "say") {
    const [seatName, name, content] = rest, { task } = await detail(name), { id, seatId = id } = await seat(seatName);
    await call(`/api/projects/${projectId}/seats/${seatId}/messages`, owner, { operationId: randomUUID(), messageId: randomUUID(), content, context: { taskId: task.id, taskRevisionId: task.currentRevisionId } }); console.log("说了");
  } else for (const name of rest) {
    const { task, deliveries, completion } = await detail(name), taskId = task.id, deliveryId = deliveries.at(-1)?.id;
    if (action === "accept") await send(owner, { type: "observation.record", taskId, deliveryId, observer: owner.actorId, observerKind: "human", result: "used", evidence: "两处都看到了", reason: "验过了",
      conditionResults: [{ number: 1, result: "passed" }, { number: 2, result: "passed" }] });
    else if (action === "redeliver") await deliver(taskId, task.version, "def5678", "又交了一版：金额那一列调宽了");
    else if (action === "close") await send(leader, { type: "task.close", taskId, expectedVersion: task.version, deliveryId, acceptanceResult: "met", acceptanceEvidence: "本人看过两处", reason: "收尾" });
    else if (action === "handclose") await send(leader, { type: "task.attention.followUp.set", taskId, expectedTaskVersion: task.version, expectedTaskRevisionId: task.currentRevisionId, expectedVersion: 0,
      waitingOn: { kind: "user", id: owner.actorId }, decision: "waiting", actionTaken: "指定由所有者关闭", evidenceRef: null, nextCheckAt: null, releaseHandoff: null, reason: "试场补的" });
    else { const place = (await call(`/api/projects/${projectId}/goal-map`, owner)).tasks?.find(one => one.id === taskId); console.log(name, task.state, `在图上：${place?.place ?? "没有"}`, `等你：${place?.forYou ?? false}`, `真用：${JSON.stringify((completion?.liveUse?.records ?? []).map(one => one.result))}`); }
  }
} catch (error) { console.error(error.message); process.exit(1); }
