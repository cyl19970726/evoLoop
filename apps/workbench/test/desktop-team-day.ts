// A made-up day of twenty agents, for the tests of 团队 and for the pictures of it.
import { squadDecides, squadUp, teamChannels, type Channel, type Squad } from "@evoloop/contracts/team-spec";
import { read, uuid } from "./desktop-pages-harness";

/** `9:05` on the day of the tests, by the clock of the project. */
export const at = (time: string, day = 1): string => { const [hour, minute, second = "0"] = time.split(":"); return new Date(Date.UTC(2026, 0, day, Number(hour) - 8, Number(minute), Number(second))).toISOString(); };
export const member = (name: string, n: number, more: Record<string, unknown> = {}) =>
  ({ id: uuid(100 + n), name, roleId: uuid(100 + n), chat: { sessionKey: `owned:${uuid(200 + n)}` }, sessionId: uuid(200 + n), state: "idle", sessionIds: [uuid(200 + n)], ...more });
export const turnOf = (id: string, sessionId: string, from: string, to: string | null, task: number | null = null, title: string | null = null, last = to ?? from) =>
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
  const day = { day: "2026-01-01", zone: "Asia/Shanghai", turns, owners: { [uuid(290)]: uuid(107), [uuid(291)]: null }, after: { task: 900, message: 900 }, whole: true };
  return { decisions: [{ kind: "decision_request", id: uuid(500), title: "退款几天到账", detail: "", proposedBy: "B 群助手", at: at("13:50"), taskId: null, options: ["1 天", "3 天"], version: 1, sessionId: of(3) }],
    // What one signs with is a word of its own in the team file: neither the Role nor the Session.
    resources: { "resource:team": read({ members }), "resource:teamFile": read({ sender: null, members: members.map(({ name, roleId, sessionId }, n) => ({ name, roleId, sessionId, actorId: `as-${n}` })), squads: [], lines: null, leadersHear: null }), "resource:teamDay": { ...read(day), readAt: at("14:41") },
      "resource:health": read({ disk: { freeBytes: 9.97 * 1024 ** 3, minimumBytes: 10 * 1024 ** 3 }, backup: { state: "ok", lastGoodAt: at("5:30") } }),
      "resource:goalMap": read({ asOf: at("14:41"), today: "2026-01-01", timeZone: "Asia/Shanghai", goals: [], stages: [], truncated: false,
        tasks: [stands(401, "成员计数修复", "used"), stands(406, "登录页修复", "waiting_other", { waitingOn: "独立体验" }), stands(407, "设置页加搜索", "doing")] }),
      [`resource:role:${uuid(105)}`]: read({ id: uuid(105), createdAtUtc: at("9:00", -8), proposal: { title: "开发甲", goal: "改代码：先看懂问题，再动手，自己跑过再交。", ownerScope: "不验收自己写的，不发布，不碰生产数据。" } }),
      [`resource:roleTrials:${uuid(105)}`]: read({ items: [
        { provider: "codex", model: "gpt-5.6", results: [tried("run-commands", "has", 0), tried("open-pages", "lacks", 0, "职责没有配浏览器")] },
        { provider: "codex", model: "gpt-5.6", results: [tried("edit-code", "has", -8), tried("see-images", "unsure", -8)] },
        { provider: "claude", model: "claude-opus-5-6", results: [tried("ask-in-turn", "has", 0)] }] }),
      [`resource:roleStanding:${uuid(105)}`]: read({ provider: "codex", model: "gpt-5.6", lacks: [{ capability: "open-pages", until: null }] }),
      [`resource:taskFollowUp:${uuid(408)}`]: read({ followUp: { actionTaken: "已让它先看布局那条测试。", nextCheckAt: at("15:00"), publication: null, actorId: "as-0", updatedAt: at("12:41") } }),
      [`resource:taskTold:${uuid(408)}`]: read({ told: [{ sessionId: of(0), at: at("12:36") }] }),
      [`resource:recovery:${of(6)}`]: read({ causeTaskId: uuid(408), gate: { phase: "blocked", version: 3, causeId: uuid(600), causeState: "failed", resumeMessageId: null, blockedSince: at("12:36"), failureCategory: "connection_lost" }, hold: { code: "RECOVERY_BLOCKED", reason: "会话停住了，要放行。", canRelease: true } }) } };
}

/** One open Task of the list, with where it stands among the five steps. */
export const work = (n: number, title: string, step: string, waits: string, since: string | null, more: object = {}) =>
  ({ id: uuid(n), title, owner: null, state: step === "写清" ? "todo" : "in_progress", at: { step, waits, since: since && at(since), by: null, from: null, back: false, ...more } });
/** The open work of the same day, for 协作 (board 55): one waits too long to be tried, one waits for the person, the rest is in time: also who stands still, for the lead looks at it again at three. */
export function itsWork(): ReturnType<typeof aDay> {
  const day = aDay(), session = (n: number) => uuid(200 + n), tester = uuid(107), map = day.resources["resource:goalMap"] as { data: { tasks: Array<{ id: string }> } };
  const tasks = [
    work(410, "团队交接报错修复", "试", "try", "11:54", { by: tester, from: session(5) }), work(408, "导出改版", "做", "unsure", "12:36", { by: session(6) }), work(405, "退款几天到账，怎么答", "做", "turn", "12:54", { by: session(3) }),
    work(403, "登录页移动端修复", "试", "try", "13:57", { by: "agent-tester", from: session(0) }), work(411, "导出文件名乱码", "做", "again", "14:30", { by: session(5), from: tester, back: true }), work(407, "设置页加搜索", "做", "work", "14:30", { by: session(5) }),
    work(412, "要不要补发服务费单", "写清", "take", "14:36", { by: session(0) }), work(413, "以后再说的想法", "写清", "assign", "9:00", { by: "leader" }), work(414, "订单页加备注", "上线", "close", "14:20", { by: "leader", from: tester }),
    work(415, "发货单换格式", "真用过", "use", "10:00", { by: "小林", dueAt: at("18:00", 3) }),
  ];
  return { ...day, resources: { ...day.resources, "resource:openWork": { ...read({ tasks, more: false }), readAt: at("14:41") }, "resource:closings": read({ day: "2026-01-01", zone: "Asia/Shanghai", tasks: [], came: 15, more: false }),
    [`resource:taskFollowUp:${uuid(410)}`]: read({ followUp: { actionTaken: "叫过一次，试完登录页就接。", nextCheckAt: null, publication: null, actorId: "as-0", updatedAt: at("13:20") } }),
    "resource:goalMap": { ...map, data: { ...map.data, tasks: [...map.data.tasks, stands(405, "退款几天到账，怎么答", "waiting_you", { since: at("13:50"), forYou: true }), stands(403, "登录页移动端修复", "waiting_other", { waitingOn: "独立体验" })] } } } };
}
/** And all there is of the one that waits longest, for the column beside the list (board 56). */
export const longSaid = ["交接报错修好了。照这样试：", "", "1. 在“团队”里把一件活换给独立体验；", "2. 不该再出红字；", "3. 退回来再换一次，也一样。", "", "旧的那条提示一起去掉了，`handoff.ts` 里只剩一处写它。"].join("\n");
export function itsTask(): ReturnType<typeof itsWork> {
  const day = itsWork(), id = uuid(410), sha = "a".repeat(40), url = "https://github.com/acme/shop/pull/12";
  const task = { task: { id, title: "团队交接报错修复", state: "in_progress", owner: uuid(105), content: "换人时出红字", currentRevisionId: "rev", version: 2 }, revision: { id: "rev", state: "in_progress", actorId: uuid(100), reason: "", content: "换人时出红字", acceptance: "1. 不出红字", createdAt: at("9:00"), basisSetId: null }, basis: null,
    proposal: { consumer: uuid(107), acceptanceMode: "independent_agent", acceptanceItems: [{ how: "换一次", expect: "不出红字" }] }, observations: [], closures: [], links: [], impacts: [], decisions: [], judgements: [],
    deliveries: [{ id: "d1", projectId: uuid(1), taskId: id, taskRevisionId: "rev", actorId: "agent-lead", submittedByActorId: "agent-dev", runId: uuid(710), createdAt: at("11:54"), technicalResult: "passed", technicalEvidence: longSaid, reason: "", artifactRef: url, artifactRevision: sha, contentHash: "" }] };
  // It signs with an identity the team does not list, and so does whoever writes that down.
  const given = (n: number, session: number, recipientActorId: string, taken: string) => ({ projectId: uuid(1), taskId: uuid(n), version: 3, taskRevisionId: "rev", target: { kind: "owned", sessionId: uuid(200 + session) }, recipientActorId, state: "accepted",
    ack: { method: "direct", actorId: recipientActorId, observerActorId: recipientActorId, evidence: "", sourceRef: null, at: at(taken) }, actorId: recipientActorId, reason: "", updatedAt: at(taken) });
  const pull = { number: 12, stale: false, error: null, fetchedAt: at("14:41"), snapshot: { number: 12, title: "修交接报错", url, state: "open", headBranch: "a", baseBranch: "main", headSha: sha, commitCount: 1, checks: [{ name: "单测", status: "success", detailsUrl: null }, { name: "页面", status: "pending", detailsUrl: null }] } };
  return { ...day, resources: { ...day.resources, [`resource:task:${id}`]: read(task), [`resource:taskAssignment:${id}`]: read({ assignment: given(410, 5, "agent-dev", "9:20") }), [`resource:taskAssignment:${uuid(405)}`]: read({ assignment: given(405, 3, "agent-group-b", "12:50") }), [`resource:taskPullRequests:${id}`]: { ...read({ projectId: uuid(1), items: [pull], note: null }), readAt: at("14:41") } } };
}

/** What eight of them can do (board 64): most were tried, two need what they have not, one names a skill that is not there, and one skill is had by two. */
export function itsAbilities(): ReturnType<typeof aDay> {
  const day = aDay(), { members } = (day.resources["resource:team"] as { data: { members: Array<{ roleId: string; runtime: { provider: string; model: string } }> } }).data, eight = members.slice(0, 8), role = (n: number) => uuid(100 + n);
  const has: Record<number, string[]> = { 0: ["see-images", "run-commands", "ask-in-turn"], 2: ["see-images"], 3: ["see-images"], 4: ["see-images"], 5: ["edit-code", "run-commands", "see-images"], 6: ["edit-code", "run-commands", "see-images"], 7: ["see-images", "open-pages", "run-commands"] };
  const lacks: Record<number, string[]> = { 5: ["open-pages"], 6: ["open-pages"], 1: ["see-images"] };
  const carries: Record<number, string[]> = { 0: ["evoloop-workflow"], 1: ["evoloop-workflow"], 2: ["evoloop-workflow", "shop-lookup"], 3: ["evoloop-workflow", "shop-lookup", "shop-refund"], 4: ["evoloop-workflow", "shop-lookup"], 5: ["evoloop-workflow"], 6: ["evoloop-workflow"], 7: ["evoloop-workflow", "seat-browser"] };
  const said: Record<string, string> = { "evoloop-workflow": "Use the business CLI to take an assignment through its delivery and the next step.", "shop-lookup": "给一个单号，说出这一单现在的状态。用于客人来问的时候。", "shop-refund": "登记一笔退款", "seat-browser": "打开自己在做的页面，亲眼看" };
  const settings = [{ roleId: role(5), spec: { needs: ["edit-code", "run-commands", "open-pages"] } }, { roleId: role(6), spec: { needs: ["edit-code", "run-commands", "open-pages"] } }, { roleId: role(7), spec: { needs: ["see-images", "open-pages"] } },
    { roleId: role(4), spec: { skills: ["evoloop-workflow", "shop-lookup", "shop-refund"], needs: ["ask-in-turn"] } }, { roleId: role(1), spec: null }];
  const skills = eight.map((_, n) => ({ roleId: role(n), skills: (carries[n] ?? []).map(name => ({ name, source: "evoloop", description: said[name], contentHash: "b".repeat(64) })), missing: n === 4 ? ["shop-refund"] : [] }));
  const each = Object.fromEntries(eight.flatMap(({ runtime }, n) => [
    [`resource:roleTrials:${role(n)}`, read({ items: [{ ...runtime, results: [...(has[n] ?? []).map(name => tried(name, "has", -7)), ...(lacks[n] ?? []).map(name => tried(name, "lacks", -7, "没有配浏览器"))] }] })],
    ...lacks[n] ? [[`resource:roleStanding:${role(n)}`, read({ ...runtime, lacks: lacks[n]!.map(capability => ({ capability, until: null })) })] as const] : [],
  ]));
  return { ...day, resources: { ...day.resources, "resource:team": read({ members: eight }), "resource:roleSettings": read({ items: settings }), "resource:roleSkills": read({ commit: "a".repeat(40), items: skills }), ...each } };
}

type Written = Array<{ name: string; title: string; lead: string | null; members: string[] }>;
/** What the client keeps of the squads and of who may write to whom, by the rules of the contract. */
const filed = (into: Written, channels: Channel[] = []) => {
  const squads = into.map(({ lead, ...one }): Squad => ({ ...one, ...lead !== null && { lead } }));
  return { leadersHear: into.some(one => one.lead !== null) ? true : null, squads: into.map((one, n) => ({ ...one, decides: squadDecides(squads[n]!), up: squadUp(squads[n]!) })),
    lines: teamChannels({ squads, channels, notices: { to: "统筹", sender: "as-service", level: "all" } }).map(line => "between" in line ? { between: line.between, always: line.within === "project" } : { from: line.from, to: line.to }) };
};
/** What eight of them said to each other today (board 83), and what they asked the person. `squads`: whether it is written who belongs together. */
export function itsTalk({ squads = true } = {}): ReturnType<typeof aDay> {
  const day = aDay(), { data: all } = day.resources["resource:team"] as { data: { members: Array<{ id: string; name: string; roleId: string; sessionId: string }> } }, members = all.members.slice(0, 8), signs = (n: number) => `as-${n}`, of = (n: number) => uuid(200 + n);
  let count = 0;
  const said = (from: string, to: number, time: string) => ({ id: uuid(3000 + ++count), at: at(time), from, sessionId: of(to) }), many = (n: number, from: number, to: number) => Array.from({ length: n }, (_, k) => said(signs(from), to, `9:${String(k % 60).padStart(2, "0")}`));
  const early = [...many(22, 2, 3), ...many(8, 4, 2), ...many(11, 2, 0), ...many(17, 5, 6), ...many(3, 5, 0), ...many(1, 6, 2), ...many(5, 0, 2), ...many(2, 1, 0), said("as-stranger", 2, "9:10"), said("as-stranger", 5, "9:11"), said("as-service", 5, "9:12"), said("as-me", 0, "9:13")];
  const last = [said(signs(5), 0, "12:50"), said(signs(7), 5, "13:22"), said(signs(0), 5, "13:30"), said(signs(3), 2, "13:40"), said(signs(2), 0, "14:12")];
  const words = ["测试库起不来，磁盘满了", "付完款找不到订单在哪，键盘弹出来的时候按钮被挡住了，往下滚也滚不到，要先收起键盘才看得见", "先清旧的测试库，再接着做", "客人要便宜一点，价目表里没有这一档", "客人要便宜 15%，价目表没有这一档"];
  const { data } = day.resources["resource:teamDay"] as { data: object }, asked = day.decisions[0] as object;
  return { ...day, resources: { ...day.resources, "resource:team": read({ members }), "resource:teamDay": { ...read({ ...data, said: [...early, ...last] }), readAt: at("14:41") }, "resource:me": read({ mayRelease: true, mayMessage: true, actorId: "as-me" }),
    "resource:teamFile": read({ sender: "as-service", members: members.map(({ name, roleId, sessionId }, n) => ({ name, roleId, sessionId, actorId: signs(n) })),
      ...filed(squads ? [{ name: "reception", title: "接待组", lead: "A 群助手", members: ["B 群助手", "C 群助手"] }, { name: "dev", title: "开发组", lead: "开发甲", members: ["开发乙", "独立体验"] }] : []) }),
    "resource:decisions": read({ observedAt: at("14:41"), items: [{ ...asked, proposedBy: signs(3) }], recentlyExpired: [],
      recentlyAnswered: [{ id: uuid(501), title: "导出要不要带备注", question: "", state: "answered", proposedBy: signs(5), taskId: null, sessionId: of(5), turnId: null, answer: "带", reason: null, answeredBy: "as-me", at: at("12:30"), askedAt: at("12:10"), expiresAt: null, defaultAnswer: null, expiryNote: null, category: null, delivery: null }] }),
    ...Object.fromEntries([...early, ...last].map(({ id }, n) => [`resource:messageWords:${id}`, read({ words: words[n - early.length] ?? "早上说的一句" })])) } };
}
/** The same day with who belongs together written down (board 42), and the open work of it. `into`: other squads than these three. `channels`: who may write to whom besides. */
export function itsSquads(into?: Written, channels?: Channel[]): ReturnType<typeof itsTalk> {
  const talk = itsTalk({ squads: false }), work = itsWork().resources, day = talk.resources["resource:teamDay"] as { data: { said: object[] } }, file = talk.resources["resource:teamFile"] as { data: object };
  const more = (n: number, from: number, to: number) => Array.from({ length: n }, (_, k) => ({ id: uuid(3500 + from * 20 + k), at: at(`10:${10 + k}`), from: `as-${from}`, sessionId: uuid(200 + to) }));
  return { ...talk, resources: { ...talk.resources, ...Object.fromEntries(["openWork", "goalMap", "closings"].map(name => [`resource:${name}`, work[`resource:${name}`]])), [`resource:taskFollowUp:${uuid(410)}`]: work[`resource:taskFollowUp:${uuid(410)}`],
    "resource:teamDay": { ...day, data: { ...day.data, said: [...day.data.said, ...more(6, 2, 5), ...more(3, 7, 2)] } },
    "resource:teamFile": { ...file, data: { ...file.data, ...filed(into ?? [{ name: "reception", title: "接待组", lead: "A 群助手", members: ["B 群助手", "C 群助手"] }, { name: "dev", title: "开发组", lead: "开发甲", members: ["开发乙"] }, { name: "trial", title: "体验组", lead: null, members: ["独立体验"] }], channels) } } } };
}
