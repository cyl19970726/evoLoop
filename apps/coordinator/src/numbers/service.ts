// `evoloop numbers`: how often something happened before a change and after it, from what the database already has (docs/architecture/contracts.md, 改前改后的数).
import { beijing, sendsBack } from "@evoloop/core";
import type { ConsumerObservation, Principal } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import { NumbersTooSlow, type JudgedStep, type NumbersReads, type NumbersWindow, type PgNumbers } from "@evoloop/adapter-postgres/numbers";
import type { StoppedBy } from "./access.js";
import { firstReplies, SLOW_MINUTES, stretchesOf, type OwnPeople, type Waits } from "./first-reply.js";
import { stalledWork } from "./work.js";

export const MEASURES = ["platform-rejections", "deliveries-sent-back", "work-stalled", "bad-use", "group-first-reply", "pull-requests"] as const;
export type Measure = typeof MEASURES[number];
export interface NumbersQuery { measure: Measure; code?: string | undefined; installed: string; checked: string }

/** One of the counted things, by the name it can be opened with. */
export interface NumberItem {
  at: string; taskId?: string; title?: string; deliveryId?: string; sessionId?: string; turnId?: string;
  /** How often in this Turn, or how often it stood still. */
  times?: number;
  /** Why it was sent back: the first line of each reason. */
  reasons?: string[];
  /** Why it stood still, or did not start; `causes` beside the list says each in words. */
  causes?: string[]; stillStalled?: boolean;
  /** Minutes until the first word, null when none came; `atLeast`: it may have been more, nobody wrote down just when; `busy`: the assistant was in a Turn when they wrote; `ours`: one of our own people did. */
  waited?: number | null; atLeast?: true; busy?: boolean; ours?: true;
}
/** What is listed of the things counted. */
interface Listed {
  items: NumberItem[];
  /** Of the newest `SHOWN`, how many the asker may not open. */
  hidden: number;
  /** How many more there are than the newest `SHOWN`. */
  more: number;
}
type Causes = Array<{ cause: string; words: string; hit: number }>;
export interface NumberSide extends NumbersWindow, Listed {
  /** `counted`; `notMet`: nothing it could have happened to; `unjudged`: there was, and nobody has looked; `unread`: it cannot be known. */
  state: "counted" | "notMet" | "unjudged" | "unread";
  /** To how many it could have happened; null when that is not known either. */
  of: number | null;
  /** To how many of these it did; null when that is not known. */
  hit: number | null;
  /** Work that stood still, by why: to how many Tasks each happened. */
  causes?: Causes;
  /** Out of the same `of`, the work that failed to start. A number of its own: a Task can be in both, so it is not to be added to `hit`. */
  unstarted?: Listed & { hit: number; causes: Causes };
  /** The first word in a group: of the `of`, how many had none, how many may have been slow and are not in `hit`, and in how many minutes half of them had one (null: fewer than half did); the same for when the assistant was in a Turn, when not, and for what our own people began. */
  replies?: Replies;
  words: string;
}
interface Replies { unanswered: number; unsure: number; half: number | null; busy: Waits; idle: Waits; ours: Waits }
export interface NumbersAnswer {
  measure: Measure; code?: string; counts: string;
  state: "answered" | "tooSlow" | "notInDatabase";
  before: NumberSide | null; after: NumberSide | null;
  words: string[];
}
export interface NumbersDeps {
  store(projectId: string): Pick<PgNumbers, "at">;
  /** Whether this identity may open the Task, or the Session. Its own rules, asked again for every line. */
  mayOpenTask(principal: Principal, projectId: string, taskId: string): Promise<boolean>;
  mayOpenSession(principal: Principal, projectId: string, sessionId: string): Promise<boolean>;
  whoStopped(projectId: string, actorId: string): Promise<StoppedBy>;
  /** Our own people in the groups; null: the configuration that says so cannot be read. */
  ownPeople(projectId: string): Promise<OwnPeople | null>;
  now(): string;
}

type ConditionReview = NonNullable<ConsumerObservation["conditionReview"]>;
const DAY = 86_400_000;
export const MOST_DAYS = 90, FEW_DAYS = 7, SHOWN = 50;
/** Why a Turn ended, a start failed or nothing began; anything else is said by its own code. */
const CAUSES: Record<string, string> = { quota_exhausted: "额度用完", authentication_failed: "登录失效", unsupported_model: "模型用不了", rate_limited: "被限流", provider_rejected: "被模型服务拒绝",
  provider_unavailable: "模型服务没有容量", connection_lost: "连接断了", context_window_exceeded: "上下文太长", budget_exceeded: "超出预算", native_failure: "引擎出错", never_started: "没跑起来", refused_at_start: "没跑起来",
  outcome_unknown: "结果不明", not_started: "轮到了没开始", connection_unavailable: "引擎连不上", stopped: "被别的智能体叫停", unread: "原因没读到",
  BUSINESS_IDENTITY_UNBOUND: "没绑业务身份", RECIPIENT_UNBOUND: "没绑业务身份", AUTHORIZATION: "没有授权", TASK_CHANGED: "任务改过了", CLI_ENTRY_UNAVAILABLE: "命令用不了", CLI_HANDOFF_UNAVAILABLE: "命令用不了",
  CLI_SUBMISSION_UNAVAILABLE: "命令用不了", PREFLIGHT_UNAVAILABLE: "开工前的检查没跑成" };
const COUNTS: Record<Measure, string> = {
  "platform-rejections": "群助手真跟平台打过交道的几轮里，有几轮退过这个码。按那一轮开始的时间分。",
  "deliveries-sent-back": "交的几份里，有几份被打回。一份被几个人各判一次只算一份。按交付的时间分。",
  "work-stalled": "派给会话的几件活里，有几件在手上时停下来满 10 分钟，有几件开工失败、10 分钟里没开起来。一轮没跑起来的也算派出去，人按停的不算停住。按派出去的时间分。",
  "bad-use": "真用过记了几次，有几次记了不好。按那一次真用的时间分。",
  "group-first-reply": `对方开口以后，群助手多久说第一句：该回的几段里，有几段超过 ${SLOW_MINUTES} 分钟或者没回。一段从群助手上次说话以后对方的第一句算起。按那一句的时间分。`,
  "pull-requests": "从开到合、合到装上、改几回、红几版。",
};

/** Before: as long as after, up to when it was installed. After: from when somebody who took no part had seen it installed, to now. What lies between counts for neither. */
export function windowsOf({ installed, checked }: Pick<NumbersQuery, "installed" | "checked">, now: string): { before: NumbersWindow; after: NumbersWindow } {
  const [putIn, seen, today] = [installed, checked, now].map(at => Date.parse(at)) as [number, number, number];
  if (seen < putIn) throw new DomainError("INVALID_INPUT", "核过的时间（checked）不能早于装上的时间（installed）。");
  if (seen >= today) throw new DomainError("INVALID_INPUT", "核过的时间（checked）还没到，后一段是空的。");
  const long = Math.min(today - seen, MOST_DAYS * DAY), iso = (at: number) => new Date(at).toISOString();
  return { before: { from: iso(putIn - long), to: iso(putIn) }, after: { from: iso(seen), to: iso(seen + long) } };
}

/** What one side counted, before anybody asks who may see which. */
interface Counted { of: number; hits: NumberItem[]; causes?: Causes; unstarted?: { hits: NumberItem[]; causes: Causes }; replies?: Replies; state?: "unjudged" | "unread"; said: string; beside: Array<[number, string]> }

async function count(reads: NumbersReads, query: NumbersQuery, windows: { before: NumbersWindow; after: NumbersWindow }, now: string, { who, ours }: { who(actorId: string): Promise<StoppedBy>; ours: OwnPeople | null }): Promise<{ since: string | null; before: Counted; after: Counted }> {
  const both = async (one: (window: NumbersWindow) => Promise<Counted>) => ({ before: await one(windows.before), after: await one(windows.after) });
  if (query.measure === "platform-rejections") return { since: await reads.platformSince(), ...await both(async window => {
    const { of, hits, unreadable, unseen } = await reads.platformTurns(window, query.code!);
    return { of, hits, ...(!of && unreadable + unseen ? { state: "unread" as const } : {}),
      said: `${of} 轮跟平台打过交道，${hits.length} 轮退过，一共退了 ${hits.reduce((sum, hit) => sum + hit.times, 0)} 次`,
      beside: [[unreadable, "轮读不出来"], [unseen, "轮没看过"]] };
  }) };
  if (query.measure === "deliveries-sent-back") return { since: null, ...await both(async window => {
    const judged = (await reads.deliveries(window)).map(delivery => {
      const back = delivery.observations.filter(said => sendsBack(judgedOf(said), delivery.flowName));
      return { delivery, back, waits: !back.length && !delivery.observations.some(said => said.result === "used") };
    });
    const hits = judged.filter(one => one.back.length), waiting = judged.filter(one => one.waits).length;
    return { of: judged.length, ...(judged.length && waiting === judged.length ? { state: "unjudged" as const } : {}),
      hits: hits.map(({ delivery, back }) => ({ at: delivery.at, taskId: delivery.taskId, title: delivery.title, deliveryId: delivery.deliveryId,
        reasons: [...new Set(back.map(said => said.reason).filter(Boolean))] })),
      said: `交了 ${judged.length} 份，${hits.length} 份被打回`, beside: [[waiting, "份还没判"]] };
  }) };
  if (query.measure === "work-stalled") {
    const work = await reads.work({ from: windows.before.from, to: windows.after.to }, step => sendsBack(judgedOf(step), step.flowName));
    const stoppers = new Map<string, StoppedBy>();
    for (const actorId of new Set(work.stops.map(stop => stop.by))) stoppers.set(actorId, await who(actorId));
    const one = (window: NumbersWindow): Counted => {
      const { of, hits, unstarted, stopped, idle, outside } = stalledWork(work, window, now, actorId => stoppers.get(actorId)!);
      const told = (tasks: typeof hits, what: string) => {
        const causes = [...new Set(tasks.flatMap(hit => hit.causes))].map(cause => ({ cause, words: CAUSES[cause] ?? cause, hit: tasks.filter(hit => hit.causes.includes(cause)).length }))
          .toSorted((a, b) => b.hit - a.hit || (a.cause < b.cause ? -1 : 1));
        return { causes, hits: tasks.map(hit => ({ at: hit.at, taskId: hit.taskId, title: work.titles.get(hit.taskId) ?? "", sessionId: hit.sessionId, causes: hit.causes, times: hit.times, stillStalled: hit.open })),
          said: `${tasks.length} 件${what}` + (tasks.length ? `，共 ${tasks.reduce((sum, hit) => sum + hit.times, 0)} 回（${causes.map(({ words, hit }) => `${words} ${hit} 件`).join("、")}），${tasks.filter(hit => hit.open).length} 件还没解开` : "") };
      };
      const stood = told(hits, "停住过"), failed = told(unstarted, "没能开工");
      return { of, causes: stood.causes, hits: stood.hits, unstarted: failed,
        said: `派出去 ${of} 件，${stood.said}；${failed.said}` + (hits.length && unstarted.length ? "。同一件可能两边都有，不能相加" : ""),
        beside: [[stopped, "件是人按停的"], [idle, "回停住时没挂在活上"], [outside, "件派给真人或外面的，没算"]] };
    };
    return { since: await reads.stallsSince(), before: one(windows.before), after: one(windows.after) };
  }
  if (query.measure === "group-first-reply") {
    // From a day before: a stretch may have begun earlier.
    const talk = await reads.groupTalk({ from: new Date(Date.parse(windows.before.from) - DAY).toISOString(), to: now }), all = await stretchesOf(talk, ours ?? new Map());
    const part = ({ of, hit }: Waits) => of ? `${of} 段慢了 ${hit} 段` : "没有";
    return { since: await reads.talkSince(), ...await both(async window => {
      const { of, unanswered, unsure, half, busy, idle, ours: own, slow, quiet, early, undated, earlier, silent, wordless } = firstReplies(talk, all, window, now), { unreadable, unseen } = await reads.groupTurnsMissed(window);
      const unheard = wordless.size ? (await reads.groupsNeverPastGate(window)).filter(id => wordless.has(id)).length : 0;
      return { of, replies: { unanswered, unsure, half: tenth(half), busy: { ...busy, half: tenth(busy.half) }, idle: { ...idle, half: tenth(idle.half) }, ours: { ...own, half: tenth(own.half) } }, ...(!of && unreadable + unseen ? { state: "unread" as const } : {}),
        hits: slow.map(({ at, sessionId, turnId, waited, busy, ours }) => ({ at, sessionId, ...(turnId ? { turnId } : {}), waited: tenth(waited && waited[0]), ...(waited && waited[0] < waited[1] ? { atLeast: true as const } : {}), busy, ...(ours ? { ours } : {}) })),
        said: `该回 ${of} 段，慢了 ${slow.length} 段，其中 ${unanswered} 段没回；${half === null ? "回了的不到一半" : `一半在 ${tenth(half)} 分钟以内`}；来话时正忙的，${part(busy)}，闲着的，${part(idle)}` + (own.of ? `；其中 ${own.of} 段是我方的人起的，慢了 ${own.hit} 段` : "") + (unsure ? `；${unsure} 段说不准慢没慢，没存下准的发出时间，没算进慢的` : ""),
        beside: [[early, "段刚问，还不到 10 分钟"], [quiet, "段没回，也不像在问，没算"], [undated, "句来话没带时间，没算"], [earlier, "句来话是群助手接手以前说的，没算"], [silent, "个群这段里没存下来话"], [unheard, "个群这段里一句发话都没记到，先核发送命令认不认得"], [unreadable, "轮读不出来"], [unseen, "轮没看过"]] };
    }) };
  }
  return { since: await reads.usesSince(), ...await both(async window => {
    const { uses, waiting } = await reads.uses(window), bad = uses.filter(use => use.result === "bad");
    return { of: uses.length, ...(!uses.length && waiting ? { state: "unjudged" as const } : {}), hits: bad.map(({ at, taskId, title, deliveryId }) => ({ at, taskId, title, deliveryId })),
      said: `真用记了 ${uses.length} 次，${bad.length} 次不好`, beside: [[waiting, "件交了还没人用"]] };
  }) };
}
const judgedOf = (said: Pick<JudgedStep, "result" | "reviewVerdict" | "conditionReview">): Parameters<typeof sendsBack>[0] =>
  ({ result: said.result, ...(said.reviewVerdict ? { reviewVerdict: said.reviewVerdict } : {}), ...(said.conditionReview ? { conditionReview: said.conditionReview as ConditionReview } : {}) });

const tenth = (minutes: number | null) => minutes === null ? null : Math.round(minutes * 10) / 10;
const NOT_COUNTED = { notMet: "还没碰上，这段里一回也没有，没法比", unjudged: "没人看过", unread: "读不到" } as const;

export async function numbers(deps: NumbersDeps, principal: Principal, projectId: string, query: NumbersQuery): Promise<NumbersAnswer> {
  const { measure } = query, head = { measure, ...(query.code === undefined ? {} : { code: query.code }), counts: COUNTS[measure] };
  if (measure === "pull-requests") return { ...head, state: "notInDatabase", before: null, after: null, words: ["库里没有，看账。"] };
  if ((measure === "platform-rejections") !== (query.code !== undefined))
    throw new DomainError("INVALID_INPUT", measure === "platform-rejections" ? "数平台退回要写是哪个码（code）。" : "只有数平台退回才写码（code）。");
  const now = deps.now(), windows = windowsOf(query, now);
  const ours = measure === "group-first-reply" ? await deps.ownPeople(projectId) : null;
  let counted: Awaited<ReturnType<typeof count>>;
  try { counted = await deps.store(projectId).at(reads => count(reads, query, windows, now, { who: actorId => deps.whoStopped(projectId, actorId), ours })); }
  catch (error) { if (error instanceof NumbersTooSlow) return { ...head, state: "tooSlow", before: null, after: null, words: ["太慢，没数完。"] }; throw error; }

  const tasks = new Map<string, Promise<boolean>>(), sessions = new Map<string, Promise<boolean>>();
  const once = (asked: Map<string, Promise<boolean>>, id: string, ask: () => Promise<boolean>) => asked.get(id) ?? asked.set(id, ask()).get(id)!;
  const mayTask = (id: string) => once(tasks, id, () => deps.mayOpenTask(principal, projectId, id));
  const maySession = (id: string) => once(sessions, id, () => deps.mayOpenSession(principal, projectId, id));
  const { since } = counted, recorded = measure !== "deliveries-sent-back";
  /** The newest of them, each past the door of its own. */
  const listed = async (hits: readonly NumberItem[]): Promise<Listed> => {
    const items: NumberItem[] = [], shown = hits.slice(0, SHOWN);
    for (const hit of shown) {
      const { sessionId, ...rest } = hit;
      if (hit.taskId ? !await mayTask(hit.taskId) : !await maySession(sessionId!)) continue;
      items.push(sessionId && await maySession(sessionId) ? hit : rest);
    }
    return { items, hidden: shown.length - items.length, more: hits.length - shown.length };
  };
  const side = async (window: NumbersWindow, { of, hits, causes, unstarted, replies, said, beside, state: found }: Counted): Promise<NumberSide> => {
    // Before it was written down, none is no answer.
    const state = recorded && (since === null || window.to <= since) ? "unread" : found ?? (of ? "counted" : "notMet");
    const counted = state === "counted", list = await listed(counted ? hits : []), other = counted && unstarted ? await listed(unstarted.hits) : null;
    const also = beside.filter(([n]) => n).map(([n, what]) => `另有 ${n} ${what}`);
    if (list.hidden) also.push(`有 ${list.hidden} 件你看不了`);
    if (other?.hidden) also.push(`没能开工的有 ${other.hidden} 件你看不了`);
    if (list.more || other?.more) also.push(`只列最近 ${SHOWN} 件`);
    return { ...window, state, of: state === "unread" ? null : of, ...(causes && counted ? { causes } : {}), ...(replies && counted ? { replies } : {}), hit: counted ? hits.length : null, ...list,
      ...(other ? { unstarted: { hit: unstarted!.hits.length, causes: unstarted!.causes, ...other } } : {}), words: [state === "counted" ? said : NOT_COUNTED[state], ...also].join("；") };
  };
  const before = await side(windows.before, counted.before), after = await side(windows.after, counted.after);
  const span = ({ from, to }: NumbersWindow) => `${beijing(from).replace("（北京时间）", "")} 到 ${beijing(to)}`;
  return { ...head, state: "answered", before, after, words: [
    `改前，${span(before)}：${before.words}。`, `改后，${span(after)}：${after.words}。`,
    ...(Date.parse(after.to) - Date.parse(after.from) < FEW_DAYS * DAY ? ["才几天：后一段不满 7 天。"] : []),
    ...(recorded && since !== null && since > before.from ? [measure === "group-first-reply" ? `群里来话只留一段时间，${beijing(since)}以前的不全。` : `${beijing(since)}才开始记，以前有没有不知道。`] : []),
    ...(measure === "group-first-reply" && !ours ? ["配置里的负责人读不出来，我方的人问的也算进去了。"] : []),
  ] };
}
