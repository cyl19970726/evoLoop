// 团队页 · 谁能给谁发消息: the rows built from an applied team.yml. Pure.
import assert from "node:assert/strict";
import test from "node:test";
import type { Team } from "@evoloop/contracts/team-spec";
import { reachRows } from "../src/features/team/reachModel.ts";

const id = (n: number) => `${n}0000000-0000-4000-8000-000000000000`;
const team: Team = {
  members: [
    { name: "leader", actorId: "leader", roleId: id(1), sessionId: id(2) },
    { name: "group-a", actorId: "group-assistant", roleId: id(3), sessionId: id(4) },
    { name: "group-b", actorId: "group-assistant", roleId: id(3), sessionId: id(5) },
    { name: "dev", actorId: "dev", roleId: id(6) },
  ],
  routes: [],
  channels: [
    { from: ["owner"], to: "leader", steer: true, start: true },
    { from: ["group-assistant", "dev"], to: "leader", steer: false, start: false },
    { from: ["leader"], to: "group-a", steer: false, start: false },
    { from: ["leader"], to: "group-b", steer: false, start: false },
    { between: ["leader", "dev"], within: "task" },
  ],
  notices: { to: "leader", sender: "doorbell", level: "immediate" },
};
const rows = reachRows(team, {
  session: sessionId => sessionId === id(4) ? "群助手 · A" : sessionId === id(2) ? "统筹" : null,
  duty: roleId => roleId === id(3) ? "群助手" : roleId === id(6) ? "开发" : null,
  actor: actorId => actorId === "owner" ? "我" : actorId,
});
const said = rows.map(row => [row.from.map(party => party.label), row.to.map(party => party.label), row.tags]);

test("who can message whom: receivers with the same senders and rights share a row", () => {
  assert.deepEqual(said, [
    [["我"], ["统筹"], ["可插话", "可开一轮"]],
    [["群助手 ×2", "开发"], ["统筹"], []],
    [["统筹"], ["群助手 · A", "群助手"], []],
    [["统筹", "开发"], [], ["互相", "只在同一任务里"]],
    [["doorbell"], ["统筹"], ["结果通知", "只发紧急的"]],
  ]);
});

test("a party with a Session can be opened; an identity or a seat without one cannot", () => {
  assert.deepEqual(rows[2]!.to.map(party => party.sessionId), [id(4), id(5)]);
  assert.equal(rows[0]!.from[0]!.sessionId, null);
  assert.equal(rows[3]!.from[1]!.sessionId, null);
});
