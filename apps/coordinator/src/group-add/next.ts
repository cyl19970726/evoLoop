// 群助手, part 2 (§5.9): what comes next for a plan to add a group, decided in one place. The plan's read says it; apply takes the step it
// names and nothing else. Pure: the route gathers the situation, this says who does what.

export type ApplyStep = "session" | "group" | "team";
/** Everything that decides the next step, as things are now. */
export interface Situation {
  planId: string; writer: string;
  approval: "waiting" | "approved" | "declined" | "withdrawn"; owner: string | null;
  /** The team changed since the plan, before its member was added: the plan is void. */
  teamChanged: { from: number; to: number } | null;
  /** The project's harness mode is not what the owner was told, and the group is not registered yet: the plan is void. */
  modeChanged: { told: "record" | "act" | "none"; now: "record" | "act" | "none" } | null;
  /** The project's harness acts now (a registered group is acted on). */
  acting: boolean;
  existingSession: boolean;
  /** none: not opened yet; gone: the group's existing Session is no longer there. */
  session: "none" | "reserved" | "ready" | "gone";
  /** A new Session's directory has something in it since the plan. */
  directoryFilled: boolean;
  /** A new Session's runtime grant and empty directory are there. */
  grant: boolean;
  /** The identity lists the Session (or is not limited) and the Session's own signing entry is there. */
  identity: boolean;
  /** Once the Session is there: whether it signs as the assistant. */
  signs: boolean | null;
  group: "none" | "registered" | "retired";
  /** How the registered group differs from the plan (software, connection, conversation, Session), in words. */
  groupDiff: string[];
  /** not-needed: the Session was a member already; partial: the member without all its planned routes and channels. */
  team: "not-needed" | "none" | "partial" | "done";
  harness: boolean; doorbell: boolean;
  /** Why a step evoLoop took was refused last time. */
  refused: Partial<Record<ApplyStep, string>>;
}
export interface Next {
  /** Who acts: the owner answers, the Leader decides or re-plans, a person changes private files, the runner opens the Session, evoLoop applies. */
  who: "owner" | "leader" | "person" | "runner" | "evoLoop" | "nobody";
  say: string;
  /** The step apply takes now; null: apply does nothing. */
  run: ApplyStep | null;
}

const resumeHint = (s: Situation) => `同样填一遍，加上 --resume ${s.planId} 重新出一份接着做${s.session === "none" ? "（会话还没开）" : "（它开过的会话、登记过的群接着用）"}`;
const apply = (s: Situation, step: ApplyStep): Next => ({ who: "evoLoop", run: step,
  say: `${step === "session" && !s.existingSession ? `${s.writer} 来 ` : ""}evoloop group apply ${s.planId}${s.refused[step] ? `（上次被拒：${s.refused[step]}）` : ""}` });

/** The one next step for a plan, and the step apply may take. */
export function nextStep(s: Situation): Next {
  if (s.approval === "declined") return { who: "leader", run: null, say: "项目所有者选了先不加：要加就改好以后重新出一份清单" };
  if (s.approval === "withdrawn") return { who: "leader", run: null, say: "问所有者的那条请求撤回了：重新出一份清单" };
  if (s.group === "retired") return { who: "leader", run: null, say: "群已经退役（终态）：这份清单不再往下做；还要加这个群就重新出一份清单" };
  if (s.groupDiff.length) return { who: "leader", run: null, say: `登记的群和清单不一样（${s.groupDiff.join("；")}）：不往下做，先查清是不是同一个群` };
  if (s.session === "gone") return { who: "leader", run: null, say: "这个群现有的会话不在了：这份清单用不了，重新出一份" };
  if (s.approval === "waiting") return { who: "owner", run: null, say: `等项目所有者（${s.owner ?? "未知"}）回答“加一个群”那条决定请求；之前什么都不要动，私有配置那几行也在要点头的范围里` };
  if (s.modeChanged && s.group === "none")
    return { who: "leader", run: null, say: `项目的群助手 harness 从问所有者时的 ${s.modeChanged.told} 变成了 ${s.modeChanged.now}，说给所有者的已经不对，这份清单作废：${resumeHint(s)}` };
  if (s.teamChanged) return { who: "leader", run: null, say: `团队在出清单以后改过（版本 ${s.teamChanged.from} → ${s.teamChanged.to}），这份清单作废：${resumeHint(s)}` };
  if (s.session === "none") {
    if (s.directoryFilled) return { who: "leader", run: null, say: "新会话的目录出清单以后放进了东西：不开会话，换一个目录重新出清单" };
    if (!s.grant) return { who: "person", run: null, say: `先做“运行时授权和目录”：配好授权、建好空目录${s.refused.session ? `（上次开会话被拒：${s.refused.session}）` : ""}` };
    return apply(s, "session");
  }
  if (s.group === "none") return apply(s, "group");
  if (s.session === "reserved") return { who: "runner", run: null, say: "会话已预留，等执行服务把它建好（ready）" };
  if (s.team === "partial") return { who: "leader", run: null, say: `团队里有这个成员，但清单上的路线或通道没有都在：由统筹用 team.configure 补齐，或者 ${resumeHint(s)}` };
  if (s.team === "none") {
    if (!s.identity || s.signs === false) return { who: "person", run: null, say: "先做“群助手身份和签名”：身份列上这个会话、给会话加上它自己的 runtime.materialCli 一项，让它用群助手的身份签名" };
    return apply(s, "team");
  }
  if (!s.harness) return { who: "person", run: null, say: "先做“群助手配置”：把这个群加进 groupHarness（配上负责人、条目开着）" };
  if (!s.doorbell) return { who: "person", run: null, say: "先做“门铃”：按清单配好这个群的门铃，等它用清单里的报告身份报一次健康" };
  return { who: "nobody", run: null, say: s.acting
    ? "都好了。项目的群助手 harness 是 act，这个群已经在被干预；群还在试用，改成正式由统筹决定"
    : "都好了。群还在试用，改成正式由统筹决定；群助手正式干预（act）要另外问使用者" };
}
