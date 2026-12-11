import assert from "node:assert/strict";
import { test } from "node:test";
import { readerName } from "../src/shared/readerNames.ts";
import { legacyTeamAddress } from "../src/shared/routes.ts";
import { amountText, changedParts, conclusionSentence, dutyChanges, firstSentence, taskTail, peopleLine, personState, shortQuestion, spanText, suggestionOf, teamDecisions, trialText, yiFigure } from "../src/features/team/teamModel.ts";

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

// The opening of 统筹's response of 2026-12-11 (document b6b717bb, current revision), word for word.
const leaderResponse = `# 每日排程对账 · 2026 年 12 月 11 日（北京时间）

## 对《每日复盘》第七版的排程回应

08:20 左右读回复盘第七版固定原件，正文 SHA-256 为 \`4a63a43e0befecb1e9390de9e724d2777a88a64420b01b9a59ced56186b28689\`。报告观察截止北京时间 08:18:58。以下决定在截止后登记。 [复盘第七版](/p/f7ebb738-2025-4609-b9a7-2b4120627c9f/documents/e22b4fa7-b167-4d6a-8d4b-3b0840cfc6f5?revision=414b8388-f390-41a2-b43d-334fe0fcf126)

1. **采纳由需求复核恢复条件，发布暂缓。** 需求 08:04 通报可用约 4.0 GB。我在 08:19 用同一工作卷读回 4.7 GiB，保留两个时点和单位。`;

test("团队页: 统筹怎么回 and 复盘怎么说 take the first sentence that says a decision, passing over times, cutoffs, checksums and versions", () => {
  assert.equal(conclusionSentence(leaderResponse), "采纳由需求复核恢复条件，发布暂缓。");
  assert.equal(conclusionSentence("今早从首页能看清谁正在做事，但点开接手记录，仍可能催错人。"), "今早从首页能看清谁正在做事，但点开接手记录，仍可能催错人。");
  // Nothing but bookkeeping: no sentence at all, so the page shows only that it was written and the link.
  assert.equal(conclusionSentence("# 回应\n\n报告观察截止北京时间 08:18:58。08:35:16 读回第八版原件。[复盘第八版](/p/x/documents/y)"), "");
  assert.equal(conclusionSentence("12-11 09:00。"), "", "a time alone says nothing");
});

test("团队页: a task being done says how long it has been done; the others how long they have waited", () => {
  const task = (elapsedMs: number) => ({ timing: { current: { elapsedMs } } }) as never;
  assert.equal(taskTail(task(15 * 60_000), "doing"), "已做 15 分钟");
  assert.equal(taskTail(task(15 * 60_000), "take"), "已等 15 分钟");
  assert.equal(taskTail(task(3_600_000), "you"), "等你定，已等 1 小时");
});

test("团队页: a duty change says what changed first, then why", () => {
  const proposal = { title: "复盘", goal: "看清一天", triggers: ["每天 08:00"], workflow: "读记录", evidence: [{ kind: "effect" }] };
  assert.deepEqual(changedParts(proposal, { ...proposal, triggers: ["每天 07:30"] }), ["开工时机"]);
  assert.deepEqual(changedParts(proposal, { ...proposal, triggers: ["每天 07:30"], workflow: "先读走查" }), ["开工时机", "做法"]);
  assert.deepEqual(changedParts(proposal, { ...proposal }), []);
  const role = { id: "r1", proposal: { title: "复盘" } } as never;
  const revision = (version: number, at: string, fields: object, reason = "") => ({ version, state: "trial", createdAtUtc: at, reviewAtUtc: "2026-12-10T12:00:00Z", reason, proposal: { ...proposal, ...fields } });
  // As the service records it: a candidate proposes the new text, the next revision puts it in force with the same text; a session bound is a
  // revision with the same text and a reason of the service's own.
  const changes = dutyChanges([{ role, bindings: [], revisions: [
    revision(1, "2026-12-05T00:00:00Z", {}),
    revision(2, "2026-12-05T01:00:00Z", {}, "runtime session binding"),
    { ...revision(3, "2026-12-08T00:00:00Z", { triggers: ["每天 07:30"] }, "提议改开工时间。"), state: "candidate" },
    revision(4, "2026-12-08T00:01:00Z", { triggers: ["每天 07:30"] }, "使用者要求每天自己复盘。后面一句。"),
  ] as never }], () => null, Date.parse("2026-12-11T00:00:00Z"));
  assert.deepEqual(changes.map(change => change.text), ["复盘改了开工时机。理由：使用者要求每天自己复盘。", "加了复盘这项职责，试行到 12-10。"]);
});
