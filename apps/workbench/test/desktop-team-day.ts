// A made-up day of twenty agents, for the tests of 团队 and for the pictures of it.
import type { DayTurn, TeamDay } from "../../desktop/src/shared/team-day";
import type { TeamMember } from "../../desktop/src/shared/team";
import { read, uuid } from "./desktop-pages-harness";

/** `9:05` on the day of the tests, by the clock of the project. */
export const at = (time: string, day = 1): string => { const [hour, minute, second = "0"] = time.split(":"); return new Date(Date.UTC(2026, 0, day, Number(hour) - 8, Number(minute), Number(second))).toISOString(); };
export const member = (name: string, n: number, more: Partial<TeamMember> = {}): TeamMember =>
  ({ id: uuid(100 + n), name, roleId: uuid(100 + n), chat: { sessionKey: `owned:${uuid(200 + n)}` }, sessionId: uuid(200 + n), state: "idle", sessionIds: [uuid(200 + n)], ...more });
export const turnOf = (id: string, sessionId: string, from: string, to: string | null, task: number | null = null, title: string | null = null, last = to ?? from): DayTurn =>
  ({ id, sessionId, from: at(from), to: to && at(to), last: at(last), taskId: task && uuid(task), title });
const runs = { gpt: { provider: "codex", model: "gpt-5.6" }, claude: { provider: "claude", model: "claude-opus-5-6" }, kimi: { provider: "claude", model: "kimi-k2" }, deepseek: { provider: "claude", model: "deepseek-v4" } } as const;

/** Where the Tasks stand that 开发甲 was at. */
const stands = (n: number, title: string, place: string, more: object = {}) => ({ id: uuid(n), title, goalId: null, stageId: null, place, since: at("11:52"), waitingOn: null, waitingTaskId: null, owner: uuid(105), forYou: false, closed: false, useDueAt: null, sessionId: null, pullRequest: null, ...more });
const tried = (capability: string, outcome: string, day: number, reason = "") => ({ capability, outcome, code: "", reason, at: at("10:00", day) });

/** One stands still, one waits for the person, one had another Session in the morning; `night`: one has been at it since yesterday. */
export function aDay({ night = false } = {}): { decisions: unknown[]; resources: Record<string, unknown> } {
  const members = [
    member("统筹", 0, { state: "working", runtime: runs.claude, lead: true }), member("复盘", 1, { runtime: runs.deepseek }), member("A 群助手", 2, { state: "working", runtime: runs.kimi }),
    member("B 群助手", 3, { runtime: runs.kimi }), member("C 群助手", 4, { runtime: runs.kimi }), member("开发甲", 5, { state: "working", runtime: runs.gpt }), member("开发乙", 6, { state: "blocked", runtime: runs.gpt }),
    member("独立体验", 7, { state: "working", runtime: runs.claude }), ...Array.from({ length: 12 }, (_, n) => member(`内容 ${n + 1}`, 8 + n, { runtime: runs.kimi, ...night && !n ? { state: "working" } : {} })),
  ], of = (n: number) => uuid(200 + n);
  const turns = [
    turnOf("a1", of(0), "9:06", "9:36"), turnOf("a2", of(0), "10:06", "11:18", 402, "排今天的活"), turnOf("a3", of(0), "13:00", "13:42"), turnOf("a4", of(0), "14:12", null, 403, "登录页移动端修复"),
    turnOf("b1", of(2), "9:00", "9:42"), turnOf("b2", of(2), "10:54", "12:12", 404, "补库存单"), turnOf("b3", of(2), "13:48", null),
    turnOf("c1", of(3), "9:54", "10:30"), turnOf("c2", of(3), "12:54", "13:49", 405, "办退款"),
    turnOf("e1", of(5), "9:24", "11:49", 401, "成员计数修复"), turnOf("e2", of(5), "12:06", "13:54", 406, "登录页修复"), turnOf("e3", of(5), "14:30", null, 407, "设置页加搜索"),
    turnOf("f1", of(6), "9:36", "12:36", 408, "导出改版"), turnOf("g1", uuid(290), "12:30", "13:15", 409, "导出"), turnOf("g2", of(7), "13:57", null, 403, "登录页移动端修复"), turnOf("x", uuid(291), "11:00", "12:00", 410, "没人认得的活"),
    // Many short words, a second to a few minutes each.
    ...Array.from({ length: 40 }, (_, n) => turnOf(`d${n}`, of(4), `${9 + Math.floor(n / 8)}:${String(n % 8 * 7 + 2).padStart(2, "0")}`, `${9 + Math.floor(n / 8)}:${String(n % 8 * 7 + 2 + n % 3).padStart(2, "0")}:01`)),
    ...Array.from({ length: 12 }, (_, one) => Array.from({ length: 22 }, (_, n) => { const from = 9 * 60 + n * 15 + one, to = Math.min(from + 3 + (n * 7 + one) % 9, 14 * 60 + 41), clock = (minutes: number) => `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
      return turnOf(`h${one}-${n}`, of(8 + one), clock(from), clock(to), n % 4 ? 420 + one * 3 + n % 3 : null, n % 4 ? ["剪一条短视频", "写今天的文案", "核对选题"][n % 3]! : null); })).flat().filter(turn => !night || turn.sessionId !== of(8)),
    ...night ? [{ ...turnOf("n", of(8), "0:00", null, 440, "跨零点的活"), from: at("23:10", 0) }] : [],
  ];
  const day: TeamDay = { day: "2026-01-01", zone: "Asia/Shanghai", turns, owners: { [uuid(290)]: uuid(107), [uuid(291)]: null }, after: { task: 900, message: 900 }, whole: true };
  return { decisions: [{ kind: "decision_request", id: uuid(500), title: "退款几天到账", detail: "", proposedBy: "B 群助手", at: at("13:50"), taskId: null, options: ["1 天", "3 天"], version: 1, sessionId: of(3) }],
    resources: { "resource:team": read({ members }), "resource:teamDay": { ...read(day), readAt: at("14:41") },
      "resource:health": read({ disk: { freeBytes: 9.97 * 1024 ** 3, minimumBytes: 10 * 1024 ** 3 }, backup: { state: "ok", lastGoodAt: at("5:30") } }),
      "resource:goalMap": read({ asOf: at("14:41"), today: "2026-01-01", timeZone: "Asia/Shanghai", goals: [], stages: [], truncated: false,
        tasks: [stands(401, "成员计数修复", "used"), stands(406, "登录页修复", "waiting_other", { waitingOn: "独立体验" }), stands(407, "设置页加搜索", "doing")] }),
      [`resource:role:${uuid(105)}`]: read({ id: uuid(105), createdAtUtc: at("9:00", -8), proposal: { title: "开发甲", goal: "改代码：先看懂问题，再动手，自己跑过再交。", ownerScope: "不验收自己写的，不发布，不碰生产数据。" } }),
      [`resource:roleTrials:${uuid(105)}`]: read({ items: [
        { provider: "codex", model: "gpt-5.6", results: [tried("run-commands", "has", 0), tried("open-pages", "lacks", 0, "职责没有配浏览器")] },
        { provider: "codex", model: "gpt-5.6", results: [tried("edit-code", "has", -8), tried("see-images", "unsure", -8)] },
        { provider: "claude", model: "claude-opus-5-6", results: [tried("ask-in-turn", "has", 0)] }] }),
      [`resource:taskFollowUp:${uuid(408)}`]: read({ followUp: { actionTaken: "已让它先清旧的测试库。", nextCheckAt: at("15:00"), publication: null, actorId: uuid(100), updatedAt: at("12:41") } }),
      [`resource:recovery:${of(6)}`]: read({ causeTaskId: uuid(408), gate: { phase: "blocked", causeId: uuid(600), causeState: "failed", blockedSince: at("12:36"), failureCategory: null }, hold: { code: "RECOVERY_BLOCKED", reason: "磁盘只剩 9 GB，测试库起不来。", canRelease: true } }) } };
}
