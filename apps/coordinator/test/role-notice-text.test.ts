import assert from "node:assert/strict";
import test from "node:test";
import { roleNoticeText } from "../src/session-preparation/role-notices.js";

const proposal = {
  title: "发布值守", goal: "守住发布", independentResponsibility: "独立判断能不能发", ownerScope: "本项目的发布",
  inputs: ["发布计划"], writableAssets: [] as string[], deliverables: ["发布结论"], triggers: ["有候选版本时"],
  workflow: "检查、测试、给结论", handoffBoundary: "结论交给产品负责人",
};
const notice = (writableAssets: string[]) => roleNoticeText({
  project_id: "project", role_id: "role", revision_id: "revision", version: 3, initial: true,
  proposal: { ...proposal, writableAssets } as never, reason: "接受试行", revision_reason: null, review_at_utc: new Date("2026-10-27T09:00:00.000Z"),
});

test("the Role notice always says what may be changed: an empty list is said as 无, not left out", () => {
  const lines = notice([]).split("\n");
  assert.ok(lines.includes("可以改的：无"), lines.join("\n"));
  assert.equal(lines.indexOf("可以改的：无"), lines.indexOf("用到的输入：发布计划") + 1, "in its place between the inputs and the method");
  assert.ok(notice(["发布说明", "检查清单"]).split("\n").includes("可以改的：发布说明；检查清单"));
  assert.equal(lines.at(-1), "本版完整原文：evoloop get /api/projects/project/roles/role/revisions/revision", "the read entry stays fixed to this version");
});
