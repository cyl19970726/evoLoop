import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { WorkflowService } from "@evoloop/core";
import { LiveUseReminder } from "../src/completion/live-use-reminder.js";

const now = "2026-11-20T01:00:00.000Z";
/** A project with one use whose day has come. Its team is as `team` answers. */
function project(team: () => Promise<unknown>) {
  const waiting = [{ taskId: randomUUID(), title: "报数先写日期", deliveryId: randomUUID(), handedOverAt: now, plan: { by: "reader-actor", dueAt: "2026-11-19T01:00:00.000Z", where: "交接记录" }, planVersion: 1 }];
  const reader = { liveUse: { waiting: async () => waiting, improvements: async () => ({ open: [], freed: [], moved: [] }) }, team: { current: team } };
  const service = new WorkflowService({ clock: { now: () => now }, improvementTasks: async () => ({ sender: "herald", owner: "person", timeZone: "Asia/Shanghai", leaderRoleId: null }),
    uow: { read: async (_id: string, action: (from: unknown) => unknown) => action(reader) } } as unknown as ConstructorParameters<typeof WorkflowService>[0]);
  const posted: string[] = [], logged: string[] = [];
  const reminder = new LiveUseReminder({ waiting: (id, unread) => service.liveUseReminders(id, unread), session: async () => "session", log: line => { logged.push(line); },
    post: async (_project, _session, content) => { posted.push(content); return { ok: true } as never; } });
  return { posted, logged, round: () => reminder.remind("project-1") };
}

test("the team cannot be read: every reminder goes out all the same, and the log says so once until it can be read again", async () => {
  let broken = true;
  const { posted, logged, round } = project(async () => { if (broken) throw Object.assign(new Error("第 3 版读不懂"), { code: "TEAM_UNREADABLE" }); return null; });
  await round(); assert.equal(posted.length, 1); assert.match(posted[0]!, /^【到日子该真用了】任务「报数先写日期」/);
  await round(); assert.deepEqual(logged, ["Live use reminders: the improvement tasks of project project-1 could not be read (TEAM_UNREADABLE); every reminder is sent"], "not at every round");
  broken = false; await round(); broken = true; await round(); assert.equal(logged.length, 2); assert.equal(posted.length, 1);
});

test("the team can be read: nothing is logged", async () => {
  const { posted, logged, round } = project(async () => null);
  await round(); assert.equal(posted.length, 1); assert.deepEqual(logged, []);
});
