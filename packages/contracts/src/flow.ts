import { z } from "zod";
import { acceptanceConditions } from "./acceptance-conditions.js";
import { taskKindSchema, type TaskKind } from "./index.js";

const id = z.uuid();
const name = z.string().regex(/^[a-z][a-z0-9-]{0,62}$/);
const reason = z.string().trim().min(1).max(4000);

/** `5m` to `24h`. Minutes or hours only, so a duration reads the same in every file. */
export const flowDurationSchema = z.string().regex(/^[1-9][0-9]{0,3}[mh]$/)
  .refine(value => { const m = flowDurationMinutes(value); return m >= 5 && m <= 1440; }, "Use 5m to 24h");
export function flowDurationMinutes(value: string): number {
  const amount = Number(value.slice(0, -1));
  return value.endsWith("h") ? amount * 60 : amount;
}

const check = z.strictObject({
  id: name,
  /** Team member names (current team revision); the engine picks one per delivery. */
  to: z.array(name).min(1).max(10),
  required: z.boolean().default(true),
  /**
   * `nominated`: the step exists only for a Task the Leader or requirements nominated for architecture review
   * (`要求架构审核 <repo>#<n>` with the Task attached), or one these members already gave a verdict on. A nomination
   * after the Delivery adds the step then. Absent: every Delivery.
   */
  when: z.literal("nominated").optional(),
  /**
   * `verdict`: the step is settled by a named verdict (通过 / 要改 / 不通过 / 要使用者定) on the Delivery's commit, recorded
   * on the Delivery (`verdict` on `observation.record`) or as the reviewer's marker line. A commit that already has one
   * is not queued again; only 通过 on the current commit lets the Task close. Absent: settled by independent use.
   */
  accept: z.literal("verdict").optional(),
});

/**
 * One kind of work: which Task kinds it covers, which checks run in parallel after a technically passed Delivery,
 * who gets a failed or unused check back (only the author in version 1), and when a check that has not started
 * goes to the Leader. Names are team member names, never Role IDs: two seats of one Role are told apart by name.
 */
export const flowSpecSchema = z.strictObject({
  title: z.string().trim().min(1).max(240),
  for: z.strictObject({ taskKind: z.array(taskKindSchema).min(1).max(6) }),
  checks: z.array(check).min(1).max(10),
  onNotUsed: z.literal("author").default("author"),
  /**
   * When the Leader is told, once per case, as an immediate notice: a check not started in time; the same numbered
   * acceptance condition (same number and wording) failed this many times across the whole Task, every revision and
   * Delivery counted, since rework changes the revision; this many Deliveries of one Task sent back.
   */
  escalate: z.strictObject({
    notStarted: flowDurationSchema.optional(),
    sameConditionFailed: z.number().int().min(2).max(10).optional(),
    roundTrips: z.number().int().min(2).max(10).optional(),
  }).optional(),
}).superRefine((spec, ctx) => {
  const ids = spec.checks.map(c => c.id);
  if (new Set(ids).size !== ids.length) ctx.addIssue({ code: "custom", path: ["checks"], message: "Duplicate check id" });
  spec.checks.forEach((c, i) => {
    if (new Set(c.to).size !== c.to.length) ctx.addIssue({ code: "custom", path: ["checks", i, "to"], message: "Duplicate member name" });
  });
  if (!spec.checks.some(c => c.required && !c.when))
    ctx.addIssue({ code: "custom", path: ["checks"], message: "At least one check must be required for every Delivery (no when)" });
  if (new Set(spec.for.taskKind).size !== spec.for.taskKind.length)
    ctx.addIssue({ code: "custom", path: ["for", "taskKind"], message: "Duplicate task kind" });
});
export type FlowSpec = z.infer<typeof flowSpecSchema>;
export type FlowCheck = FlowSpec["checks"][number];

export const flowNameSchema = name;
/** Append one revision of one named Flow. `spec: null` retires the name; the history stays. See ./manifests.ts. */
export const flowCommandSchema = z.strictObject({ projectId: id, operationId: id, type: z.literal("flow.configure"), name,
  expectedVersion: z.number().int().nonnegative(), spec: flowSpecSchema.nullable(), reason });
export type FlowCommand = z.infer<typeof flowCommandSchema>;
export type FlowCommandInput = z.input<typeof flowCommandSchema>;


export interface FlowRevision {
  projectId: string; name: string; version: number; spec: FlowSpec | null;
  /** The team revision the member names were checked against when this revision was written. */
  teamVersion: number | null;
  actorId: string; reason: string; at: string;
}

/** What a Flow refers to, checked when it is written and shown by `flow plan --project`. */
export interface FlowProblem { path: string; code: "MEMBER_UNKNOWN" | "MEMBER_UNBOUND" | "KIND_CLAIMED" | "TEAM_MISSING"; message: string }

/**
 * The references a Flow may make: every `to` name is a current team member bound to a Session, and no other current
 * Flow claims one of its task kinds. Shared by the CLI preview and the command so both report the same problems.
 */
export function flowProblems(flowName: string, spec: FlowSpec,
  team: { members: Array<{ name: string; sessionId?: string | undefined }> } | null,
  current: ReadonlyArray<Pick<FlowRevision, "name" | "spec">>): FlowProblem[] {
  const problems: FlowProblem[] = [];
  if (!team) problems.push({ path: "spec.checks", code: "TEAM_MISSING", message: "The project has no team revision; apply team.yml first" });
  else spec.checks.forEach((c, i) => c.to.forEach((member, j) => {
    const found = team.members.find(m => m.name === member);
    if (!found) problems.push({ path: `spec.checks.${i}.to.${j}`, code: "MEMBER_UNKNOWN", message: `${member} is not a current team member` });
    else if (!found.sessionId) problems.push({ path: `spec.checks.${i}.to.${j}`, code: "MEMBER_UNBOUND", message: `${member} has no Session in the team` });
  }));
  for (const other of current) {
    if (other.name === flowName || !other.spec) continue;
    for (const kind of spec.for.taskKind) if (other.spec.for.taskKind.includes(kind))
      problems.push({ path: "spec.for.taskKind", code: "KIND_CLAIMED", message: `Flow ${other.name} already claims ${kind}` });
  }
  return problems;
}

const asksForReview = /架构(?:席|方)?(?:的)?(?:审核|复审|评审|审查|结论|通过|认可)/;
const reviewOutcome = /架构(?:席|方|审核|复审|评审|审查)?[^；;。\n]{0,40}(?:通过|认可|结论|确认|签|对应)|签[^；;。\n]{0,60}架构(?:审核|复审|评审|审查)|(?:经|由|需|须|要|待|等)[^，,；;。\n]{0,24}架构(?:席|方)?(?:审核|复审|评审|审查|确认|认可)/;
// A condition about the product itself ("a PR with no architecture review is refused") asks nobody for a verdict.
const withoutReview = /(?:没有|没经|缺|未经|未获|无需|不需要?|不用|免)[^，,；;。\n]{0,10}架构/;
const asksForVerdict = (condition: string) =>
  condition.split(/[；;。\n]/).some(s => (asksForReview.test(s) || /架构席/.test(s)) && reviewOutcome.test(s) && !withoutReview.test(s));
/**
 * The numbers of the acceptance conditions that ask, among anything else, for the architecture reviewer's verdict. In a Flow
 * with an `accept: verdict` step that step gives the verdict: the check seat cannot judge another seat's verdict, and a verdict
 * that is merely still on its way is no reason to send the Delivery back. Read from the wording, sentence by sentence, so it can
 * be wrong; a wrong match only adds a review, and the creator is told which numbers were taken this way.
 */
export function verdictConditions(acceptance: string): number[] {
  return acceptanceConditions(acceptance).flatMap((condition, i) => asksForVerdict(condition) ? [i + 1] : []);
}

// What may stand around the architecture reviewer in a condition that asks for nothing else: a few function words and qualifiers taken
// from the conditions recorded that ask for the verdict alone. Anything else (another seat or duty, any Latin letter or digit, a space,
// a bracket, a slash, a second clause) makes the condition mixed. An allow list on purpose: a wording nobody listed counts as mixed.
const onlyReviewWords = /^(?:由|经|须|需|要|待|对|新头|同头|本头|该头|具名|复审|审核|评审|审查|通过|确认|认可|结论|签字?|给出)*$/;
/**
 * The numbers of the conditions that ask only for the architecture verdict, nothing else ("由同头具名架构复审确认"): the review step
 * answers the whole condition, so the check seat may leave it notChecked and the Task still closes. A condition that also asks for
 * anything else ("验收席对新头复验通过，架构席对新头具名复审通过") keeps the check seat's duty for the rest: its result is still
 * needed to close. Strict on purpose: once the reviewer's name is taken out, only the words of `onlyReviewWords` may be left; checking
 * one more condition costs a look, leaving one unchecked costs the check.
 */
export function reviewStepConditions(acceptance: string): number[] {
  return acceptanceConditions(acceptance).flatMap((condition, i) => {
    const text = condition.trim().replace(/^\d+[.、)）]\s*/, "").replace(/[。；;.！!]+$/, "");
    return asksForVerdict(text) && onlyReviewWords.test(text.replace(/架构(?:席|方)?(?:审核|复审|评审|审查)?/g, "")) ? [i + 1] : [];
  });
}

const notYet = "(?:还没|还未|没有|没|尚未|尚无|未|无|缺|等|待|查不到|找不到|读不到|看不到)";
const awaitsReview = [
  // 架构席还没给结论、架构复审未完成、架构还没审: the reviewer, at most a few adverbs, then what has not come.
  new RegExp("架构(?:席|方|师|审核|复审|评审|审查|复核|任务|结论)?(?:目前|现在|到现在|至今|也|都|对[^要求的]{1,12})?" + notYet +
    "(?:有|给|出|下|做|完成|审|复审|复核|开始|交付|登记|记录|通过|到|见|结论|结果)"),
  // 还没有架构复审、等架构席给结论、无绑定 X 的同头具名架构通过报告: what has not come, ending the clause.
  new RegExp(notYet + "[^按照依]{0,40}架构(?:席|方|师)?(?:的|对[^要求的]{1,12}|给出?|出具?|下|登记)?(?:具名)?(?:审核|复审|评审|审查|复核|结论|通过|认可|意见|报告|结果|记录|签字|[ 的])+了?$"),
  // 架构任务 X 仍 in_progress 且零交付
  /架构(?:席|任务|审核|复审)[^要求的提]{0,16}(?:仍|还)(?:在|是|为|未|没|[ ]*(?:in_progress|todo|进行))/,
];
/** Words around it that claim no other failure: the rest passed, or what follows from the missing verdict. */
const claimsNothingElse = /^(?:且|并|也)?(?:零|没有|无)(?:交付|观察|结论)$|^(?:所以|因此|故|因而|于是)?(?:先|暂|暂时)?(?:(?:这|该|本|此|第)[^，]{0,6}(?:条|项))?(?:先|暂|暂时)?(?:不成立|未满足|不满足|没满足|未通过|不通过|没过|不能算过?|无法判定?|判不了|[记判] ?(?:failed|失败|不通过))$|^(?!.*(?:未|没|不|无法|失败)).*(?:通过|成立|符合|满足|一致|无误)了?$/;
/**
 * Whether a failure reason says only that the architecture verdict has not arrived. Any clause that may claim something
 * else (架构文档没写新表用途, 没按架构意见改, 第二项输出不对) makes it an ordinary failure: when in doubt it is one.
 */
export function onlyAwaitsReview(reason: string): boolean {
  const clauses = reason.split(/[，,。；;！!\n]/).map(s => s.trim().replace(/^(?:但是?|不过|只是|而且?|因为|由于|目前|当前)/, "").trim()).filter(Boolean);
  const awaits = clauses.map(s => awaitsReview.some(r => r.test(s)));
  return awaits.includes(true) && clauses.every((s, i) => awaits[i] || claimsNothingElse.test(s));
}

/** A verdict on one commit of one Task, by the members of a step. */
export type FlowVerdict = "pass" | "changes" | "reject" | "owner";
export const flowVerdictWords: Record<FlowVerdict, string> = { pass: "通过", changes: "要改", reject: "不通过", owner: "要使用者定" };
/** The result an observation carrying a verdict must have. */
export const flowVerdictResult: Record<FlowVerdict, "used" | "failed" | "notUsed"> = { pass: "used", changes: "failed", reject: "failed", owner: "notUsed" };
export interface FlowReviewState {
  /** The Task was nominated for architecture review, or these reviewers gave a verdict on it. */
  nominated: boolean;
  /** The latest verdict by these reviewers on this commit (null: none yet). */
  verdict: FlowVerdict | null;
  /** The identities the step's member names stand for, the author left out. */
  reviewers: string[];
  /** The observation the latest verdict was recorded in (null: none, or it came from a gate line). */
  verdictObservationId?: string | null;
}

/** One check step's queue item on one Delivery and the member picked for it. */
export interface FlowCheckItem {
  checkId: string; recipient: string;
  /** The queue state; superseded, cancelled and withdrawn items are no longer open. */
  state?: string;
  /** Whether the recipient has already recorded a verdict on this Delivery (migration 184). */
  verdictGiven?: boolean;
}

/**
 * One step of the pinned Flow on one Delivery (migration 188): the single answer closing, the work index and the
 * Leader's notices all read. `waiting`: nobody answered yet; `owner`: the verdict is 要使用者定.
 */
export interface FlowStepState {
  checkId: string; required: boolean;
  /** Settled by a named verdict on the commit (`accept: verdict`), not by plain use. */
  verdict: boolean;
  state: "passed" | "waiting" | "failed" | "changes" | "reject" | "owner";
  /** Who it waits for, or who answered; null when nobody could be picked. */
  actorId: string | null; sessionId: string | null;
  /** The observation that decided the state (null: none, or a gate line). */
  observationId: string | null;
  /** Waiting though the member answered: some conditions could not be checked yet, none failed, nothing was sent back. */
  unchecked?: boolean;
}
/** Whether every required step has passed. An empty list says nothing: the Task follows no Flow. */
export const flowStepsPassed = (steps: ReadonlyArray<Pick<FlowStepState, "required" | "state">>) => steps.every(s => !s.required || s.state === "passed");
/** One step in words, as the Leader and the work index say it. */
export function flowStepText(step: Pick<FlowStepState, "checkId" | "verdict" | "state" | "actorId" | "unchecked">): string {
  const who = step.actorId ?? "还没有人接的席位";
  switch (step.state) {
    case "passed": return `${step.checkId} 步已通过（${who}）`;
    case "waiting": return step.unchecked
      ? `${step.checkId} 步还有条目没核到，没有判作者要改，不用返工；缺的证据到了，由 ${who} 对同一份交付重新登记` : step.verdict ? `${step.checkId} 步等 ${who} 给架构结论` : `${step.checkId} 步等 ${who} 验收`;
    case "failed": return `${step.checkId} 步没过（${who}）`;
    case "owner": return `${step.checkId} 步的结论是要使用者定（${who}）`;
    default: return `${step.checkId} 步判${flowVerdictWords[step.state]}（${who}）`;
  }
}

export interface FlowReader {
  /** Every step that applies to this Delivery and where it stands; empty for a Task without a Flow. */
  deliverySteps(deliveryId: string): Promise<FlowStepState[]>;
  /** The latest revision of every name, retired ones included (spec null). */
  current(): Promise<FlowRevision[]>;
  get(name: string, version?: number): Promise<FlowRevision | null>;
  /** The check items queued for a Delivery of a pinned Task (empty for a Task without a pin). */
  checkItems(deliveryId: string): Promise<FlowCheckItem[]>;
  /** The identities these member names stand for in the current team (or the given team revision). */
  stepActors(names: string[], teamVersion: number | null): Promise<string[]>;
  /** The identities of these member names that have a seat bound to a Session in the current team. */
  boundStepActors(names: string[]): Promise<string[]>;
  /** Whether a `when`/`accept` step applies to this Task and what verdict its members gave on this commit. */
  reviewState(input: { taskId: string; commit: string; names: string[]; teamVersion: number | null; author: string | null }): Promise<FlowReviewState>;
}
export interface FlowTransaction extends FlowReader {
  configure(revision: FlowRevision): Promise<void>;
  /** The member a check step goes to now, by the same rule the queue uses at delivery (null: nobody listed is bound). */
  pick(input: { taskId: string; checkId: string; names: string[]; teamVersion: number | null; preferred?: string | null }): Promise<string | null>;
}
export type { TaskKind };
