import assert from "node:assert/strict";
import { test } from "node:test";
import { readerName } from "../src/shared/readerNames.ts";
import { legacyTeamAddress } from "../src/shared/routes.ts";
import { amountText, firstSentence, peopleLine, personState, shortQuestion, spanText, suggestionOf, teamDecisions, trialText, yiFigure } from "../src/features/team/teamModel.ts";

test("团队页: one plain name per identity and duty, exact names only", () => {
  assert.equal(readerName("Leader"), "统筹");
  assert.equal(readerName("Evocation · 专项组织复盘"), "复盘");
  assert.equal(readerName("User · 独立体验"), "独立体验");
  assert.equal(readerName("功能开发 · 实现 · 难任务"), "功能开发 · 疑难");
  assert.equal(readerName(" 独立验收会话 "), "功能开发 · 验收");
  assert.equal(readerName("Leader 每日排程对账"), "Leader 每日排程对账", "running text is not rewritten");
});

test("团队页: old addresses open 团队, 复盘 opens in 文档, a duty's trial detail stays reachable", () => {
  assert.equal(legacyTeamAddress("/p/a/arrangement"), "/p/a/team");
  assert.equal(legacyTeamAddress("/p/a/sessions"), "/p/a/team");
  assert.equal(legacyTeamAddress("/p/a/roles"), "/p/a/team");
  assert.equal(legacyTeamAddress("/p/a/reviews"), "/p/a/documents?kind=organization_review");
  assert.equal(legacyTeamAddress("/p/a/roles?role=r1"), null);
  assert.equal(legacyTeamAddress("/p/a/sessions?session=s1"), null);
});

test("团队页: spans, amounts in 万 and 亿, never the unit's own name", () => {
  assert.equal(spanText(30_000), "不到 1 分钟");
  assert.equal(spanText(12 * 60_000), "12 分钟");
  assert.equal(spanText(5 * 3_600_000 + 60_000), "5 小时");
  assert.equal(spanText((3 * 24 + 9) * 3_600_000), "3 天 9 小时");
  assert.equal(amountText(91_390_000), "9139 万");
  assert.equal(amountText(2_890_000_000), "28.9 亿");
  assert.equal(amountText(123_000), "12 万");
  assert.equal(yiFigure(990_000_000), "9.9");
  assert.equal(yiFigure(91_000_000), "0.91");
  assert.equal(yiFigure(2_000_000_000), "20");
  for (const n of [0, 5e3, 3e7, 9e9]) assert.doesNotMatch(amountText(n), /token/iu);
});

test("团队页: a person's state and a duty's people line", () => {
  assert.equal(personState("working"), "doing");
  assert.equal(personState("held"), "stopped");
  assert.equal(personState("unread"), "unknown");
  assert.equal(peopleLine([]), "还没有人");
  assert.equal(peopleLine([{ state: "idle" }, { state: "idle" }]), "2 人 · 都闲着");
  assert.equal(peopleLine([{ state: "doing" }]), "1 人 · 正在做");
  assert.equal(peopleLine([{ state: "idle" }, { state: "doing" }, { state: "stopped" }]), "3 人 · 1 个正在做，1 个停住了，1 个闲着");
});

test("团队页: a trial says when it is due and how late", () => {
  const now = new Date(2026, 11, 12, 10).getTime();
  const role = (state: string, reviewAtUtc: string) => ({ state, reviewAtUtc }) as never;
  assert.deepEqual(trialText(role("trial", new Date(2026, 11, 10, 9).toISOString()), now), { text: "试行到 12-10 · 已过 2 天", late: true });
  assert.deepEqual(trialText(role("trial", new Date(2026, 11, 12, 20).toISOString()), now), { text: "试行到今天 · 该回看了", late: true });
  assert.deepEqual(trialText(role("trial", new Date(2026, 11, 18, 9).toISOString()), now), { text: "试行到 12-18", late: false });
  assert.deepEqual(trialText(role("active", ""), now), { text: "正式", late: false });
  assert.equal(trialText(null, now), null);
});

test("团队页: only decisions about the team come up, with the question's first clause and the agent's own suggestion", () => {
  const ask = (title: string, detail = "") => ({ kind: "decision_request", title, detail }) as never;
  const items = [ask("五个试行中的职责都已到回看时间，怎么处理？", "已经看过用量。建议先留下三个。其余撤掉。"), ask("里程碑编制要不要改"), { kind: "role_proposal", title: "加一个职责" } as never];
  const team = teamDecisions(items);
  assert.equal(team.length, 2);
  assert.equal(shortQuestion((team[0] as { title: string }).title), "五个试行中的职责都已到回看时间");
  assert.equal(suggestionOf(team[0]!), "建议先留下三个。");
  assert.equal(suggestionOf(team[1]!), null);
});

test("团队页: a record's first readable sentence skips headings, list marks and raw identifiers", () => {
  assert.equal(firstSentence("# 复盘\n- **提交 3f9a2c1d4e5b6f70 已合并。** 分工改成两人一组。"), "分工改成两人一组。");
  assert.equal(firstSentence("报告观察截止北京时间 08:18:58。后面还有。"), "报告观察截止北京时间 08:18:58。");
  assert.equal(firstSentence(""), "");
  assert.ok(firstSentence("字".repeat(200)).length <= 119);
});
