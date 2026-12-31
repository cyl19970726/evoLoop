import { readFile, realpath } from "node:fs/promises";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { RuntimeSessionSpec } from "@evoloop/contracts/runtime";
import { delegationTemplateSchema, type DelegationTemplate } from "@evoloop/contracts/division";
import { hasPermission, NEW_TASK_METHOD, type ImprovementSettings, type Principal } from "@evoloop/contracts";
import type { TaskCollaborationPayload } from "@evoloop/contracts/discussions";
import type { WorkRuleFacts } from "@evoloop/contracts/work-rules";
import { directInputConfigurationSchema } from "./direct-input/configuration.js";
import { groupHarnessConfigurationSchema } from "./group-harness/configuration.js";
import { composeTeams, type TeamComposition } from "./team-composition.js";
import { composeRoles, type RoleComposition } from "./role-composition.js";
import { credentialGrants, type AuthConfig } from "./auth.js";
import { MachineCredentialSource } from "./hub/credentials.js";
import { realPathInsideRoots } from "./hub/roots.js";
import { ownSessionsConfigurationSchema } from "./own-sessions/config.js";
import { ownerConflict } from "./own-sessions/owner.js";
import { ownSessionEntries } from "./own-sessions/composition.js";
import { readProjectTimeZones } from "./project-time-zone.js";
import { closeSection, ConfigurationRefused, ConfigurationSectionClosed, orWithout, readSections, rules, type LastGood, type SectionProblem } from "./configuration-sections.js";
import type { OwnSessionRecord } from "@evoloop/contracts/own-session-store";

const canonical = (value: unknown): string => JSON.stringify(value, (_key, item: unknown) => item && typeof item === "object" && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item);
export const delegationTemplateHash = (template: DelegationTemplate): string => createHash("sha256").update(canonical(template)).digest("hex");

const absolute = z.string().min(1).max(1024).regex(/^\//);
/** A Codex CLI release as `codex --version` prints it, without the `codex-cli ` prefix. */
const codexVersion = z.string().max(64).regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
const grant = z.strictObject({
  projectId: z.uuid(), actorId: z.string().min(1).max(100), roleId: z.string().min(1).max(4000),
  authorizationScope: z.string().min(1).max(4000), cwd: absolute,
  // Legacy grants remain readable for original-operation reconciliation. New reservations require full execution.
  sandbox: z.enum(["read-only", "workspace-write", "danger-full-access"]).default("danger-full-access"),
  model: z.string().min(1).max(100).optional(),
  models: z.array(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/)).min(1).max(12).refine(values => new Set(values).size === values.length,
    "Runtime model choices must be unique").optional(),
  networkAccess: z.boolean().optional(),
  approvalPolicy: z.enum(["on-request", "untrusted", "never"]).optional(),
}).transform(value => ({...value,
  networkAccess:value.networkAccess ?? (value.sandbox === "danger-full-access"),
  approvalPolicy:value.approvalPolicy ?? (value.sandbox === "danger-full-access" ? "never" as const : "on-request" as const),
})).refine(value => value.sandbox !== "danger-full-access" ||
  value.networkAccess && value.approvalPolicy === "never",
  "Full execution requires normal networking and never approval");
export type RuntimeGrant = Omit<z.infer<typeof grant>, "networkAccess" | "approvalPolicy" | "model" | "models"> &
  Partial<Pick<z.infer<typeof grant>, "networkAccess" | "approvalPolicy">> & {model?: string | null | undefined; models?: string[] | undefined};
export const grantModels = (value: Pick<RuntimeGrant,"model"|"models">): string[] =>
  [...new Set([...(value.model ? [value.model] : []),...(value.models ?? [])])];
export const grantAllowsModel = (value: Pick<RuntimeGrant,"model"|"models">, model: string | null | undefined): boolean =>
  model == null ? !value.model && !value.models?.length : grantModels(value).includes(model);
export function runtimeThreadConfig(grants: RuntimeGrant[], spec: RuntimeSessionSpec): Record<string, unknown> | undefined {
  const current=grants.find(value => value.actorId === spec.actorId && value.projectId === spec.projectId &&
    value.roleId === spec.roleId && value.authorizationScope === spec.authorizationScope && value.cwd === spec.cwd &&
    value.sandbox === spec.sandbox && grantAllowsModel(value,spec.model) &&
    (value.approvalPolicy ?? (value.sandbox === "danger-full-access" ? "never" : "on-request")) === spec.approvalPolicy);
  if (!current) return undefined;
  // Restricted receiver creation does not inherit project host tools or config.
  // Native execution stays blocked until a separately proven host boundary exists.
  if (spec.authorizationScope.startsWith("connector-receiver:")) return undefined;
  return spec.sandbox === "workspace-write"
    ? {"sandbox_workspace_write.network_access": current.networkAccess === true} : undefined;
}
/** A dynamic Session's exact binding takes precedence over every static or other-template profile. */
export async function runtimeThreadConfigForSession(grants: RuntimeGrant[], spec: RuntimeSessionSpec,
  dynamic: {isDynamicSession(projectId:string,sessionId:string):Promise<boolean>;
    networkAccessForSession(value: {projectId:string;sessionId:string;actorId:string;roleId:string;
      authorizationScope:string;cwd:string;sandbox:string;model:string|null;approvalPolicy:string}):Promise<boolean|null>} | null) {
  if (dynamic && await dynamic.isDynamicSession(spec.projectId,spec.sessionId)) {
    if (!spec.actorId) return undefined;
    const network=await dynamic.networkAccessForSession({projectId:spec.projectId,sessionId:spec.sessionId,
      actorId:spec.actorId,roleId:spec.roleId,authorizationScope:spec.authorizationScope,
      cwd:spec.cwd,sandbox:spec.sandbox,model:spec.model??null,approvalPolicy:spec.approvalPolicy});
    return network!==null && spec.sandbox==="workspace-write"
      ? {"sandbox_workspace_write.network_access":network===true} : undefined;
  }
  return runtimeThreadConfig(grants,spec);
}
/** The same from the configuration as it is now. While `runtime.grants` is wrong a working-tree Session of the team gets no answer: with none the engine's own setting would hold, which may be wider. */
export async function currentThreadConfig(current: { runtime: { readonly grants: RuntimeGrant[] }; ownRuntimeGrants: RuntimeGrant[] }, spec: RuntimeSessionSpec,
  dynamic: Parameters<typeof runtimeThreadConfigForSession>[2]) {
  const grants = orWithout(() => current.runtime.grants, null), config = await runtimeThreadConfigForSession(grants ?? current.ownRuntimeGrants, spec, dynamic);
  if (!grants && !config && spec.sandbox === "workspace-write") throw new ConfigurationSectionClosed("runtime.grants");
  return config;
}
const integrationSchema = z.strictObject({
  sessionStallMinutes: z.number().int().min(1).max(10080).default(10),
  directInputs: directInputConfigurationSchema.optional(),
  // Checked on its own below: a mistake in groupHarness turns the harness off and is reported, the rest of the file still loads.
  groupHarness: z.unknown().optional(),
  // Checked on its own too, for the same reason (own-sessions/config.ts).
  ownSessions: z.unknown().optional(),
  repositories: z.array(z.strictObject({ projectId:z.uuid(), repositoryId:z.string().min(1).max(100), root:absolute, allowedPaths:z.array(z.string().min(1).max(1024)).min(1).max(200) })).max(200).default([]),
  feishu: z.strictObject({
    enabled: z.boolean(), appId: z.string().min(1), appSecret: z.string().min(1), appToken: z.string().min(1), tableId: z.string().min(1),
    fields: z.strictObject({ entityId: z.string().min(1), localVersion: z.string().min(1), operationId: z.string().min(1), title: z.string().min(1), status: z.string().min(1) }),
    grants: z.array(z.strictObject({ projectId: z.uuid(), actorId: z.string().min(1).max(100), scope: z.literal("project") })).max(200),
    pollEnabled: z.boolean().default(false), pollIntervalMs: z.number().int().min(30000).max(86400000).default(60000),
  }).optional(),
  knowledge: z.strictObject({
    enabled: z.boolean(), baseUrl: z.url(), manifestRoot: absolute, maintainerId: z.string().min(1).max(100), projectIds: z.array(z.uuid()).max(200),
  }).optional(),
  projectOwners: z.array(z.strictObject({ projectId: z.uuid(), actorId: z.string().trim().min(1).max(100) }))
    .refine(entries => new Set(entries.map(e => e.projectId)).size === entries.length, "One owner per project").default([]),
  /** The time zone a project lives by. Read apart (./project-time-zone.ts): a mistake in it counts as nothing written, and the rest of the file stands. */
  projectTimeZones: z.unknown().optional(),
  scheduling: z.strictObject({
    enabled: z.boolean(), grants: z.array(z.strictObject({ projectId: z.uuid(), actorId: z.string().min(1).max(100), scopeId: z.string().min(1).max(4000).refine(value => value !== "task-timing:*"), roleId: z.string().min(1).max(4000) })).max(200),
    /** Create and continue ordinary daily Task series for this exact project, actor and Role. */
    taskTimingGrants: z.array(z.strictObject({ projectId: z.uuid(), actorId: z.string().min(1).max(100), roleId: z.uuid() }))
      .max(200).refine(values => new Set(values.map(value => `${value.projectId}:${value.actorId}:${value.roleId}`)).size === values.length,
        "Task timing grants must be unique per project, actor and Role").default([]),
    /** Projects whose generated daily Tasks carry the late-start rule: starting late is reported, not a failure. Off unless listed; it changes how "same day" conditions are judged. */
    lateStartRuleProjects: z.array(z.uuid()).max(200).default([]),
  }).optional(),
  residentQueue: z.strictObject({
    enabled: z.boolean(), pollIntervalMs: z.number().int().min(500).max(60000).default(2000),
    roleActors: z.array(z.strictObject({projectId:z.uuid(),roleId:z.uuid(),actorId:z.string().min(1).max(100)})).max(200)
      .refine(values=>new Set(values.map(value=>JSON.stringify([value.projectId,value.roleId]))).size===values.length,
        'Resident queue business actor bindings must be unique per project and Role'),
    actionGrants: z.array(z.strictObject({projectId:z.uuid(),actorId:z.string().min(1).max(100),
      actionType:z.enum(["worktree.write","git.commit","git.push","pr.create","pr.review","pr.merge","deployment"]),
      repository:z.string().min(1).max(240),worktree:absolute,
      commit:z.string().min(1).max(240).optional(),pullRequest:z.string().min(1).max(240).optional(),
      inputHash:z.string().regex(/^[a-f0-9]{64}$/),expiresAt:z.iso.datetime({offset:true}),
      paths:z.array(z.string().min(1).max(1024)).min(1).max(100)})).max(200).default([]),
  }).optional(),
  sessionMessages: z.strictObject({
    enabled: z.boolean(), pollIntervalMs: z.number().int().min(500).max(60000).default(2000),
    /** Deprecated compatibility key; conversation execution uses the Session's full profile. */
    readOnlyProtocolVerified: z.boolean().optional(),
    grants: z.array(z.strictObject({ projectId: z.uuid(), sessionId: z.uuid(), senderActorId: z.string().min(1).max(100),
      receiverActorId: z.string().min(1).max(100),
      receiverRoleId: z.string().min(1).max(4000), cwd: absolute, maxTurns: z.number().int().positive().safe().optional(), enabled: z.boolean(),
      /**
       * Who the sender is. `local` (default): an identity of this machine's token file, which must also be a current writer there. `hub`: the sender is a Hub
       * account (its actor ID arrives in a request the Hub signed and this coordinator verified, never in the token file); this explicit entry is what lets it send,
       * on top of the Session permission the signed identity carries. A Hub account without such an entry is refused as before, and nothing here maps a Hub account to
       * a local identity (#219, Task 9ea06625).
       */
      senderKind: z.enum(["local", "hub"]).default("local"),
      /**
       * What a `hub` sender is, as the receiving Session is told in the opening line of the message (Task bedd0ef3): `user` is the user's own Hub account (the message is
       * the user's request), `service` a Hub service identity that is not a person. Left out, the sender is "an identity that came through the Hub": never the user. It is
       * only ever read for a message stored with the Hub origin, and only from this entry; nothing is inferred from the account's name or kind. A `local` grant cannot carry it.
       */
      senderClass: z.enum(["user", "service"]).optional(),
    }).refine(grant => grant.senderClass === undefined || grant.senderKind === "hub", "senderClass can only be stated on a grant whose senderKind is hub")).max(200).refine(values => new Set(values.map(g => `${g.projectId}:${g.sessionId}:${g.senderActorId}`)).size === values.length,
      "Ordinary conversation grants must be unique per project, recipient Session and sender"),
    /** Separate from full-access ordinary grants; each entry names one reviewed conversation route. */
    connectorReceivers: z.array(z.strictObject({projectId:z.uuid(),bindingId:z.uuid(),sessionId:z.uuid(),
      mode:z.enum(["standard","restricted"]).default("restricted"),
      senderActorId:z.string().min(1).max(100),receiverActorId:z.string().min(1).max(100),
      receiverRoleId:z.uuid(),cwd:absolute,policyHash:z.string().regex(/^[a-f0-9]{64}$/),
      maxTurns:z.number().int().min(1).max(1000),enabled:z.boolean()})).max(200).default([])
      .refine(values=>new Set(values.map(g=>`${g.projectId}:${g.bindingId}`)).size===values.length,
        "Connector receiver grants must be unique per project and route"),
  }).optional(),
  messageConnectors: z.strictObject({
    enabled: z.boolean().default(false), pollIntervalMs: z.number().int().min(500).max(60000).default(2000),
    gateway: z.strictObject({executable:absolute,configPath:absolute}),
    observedReplies: z.array(z.strictObject({
      protocol:z.literal("observed-v1"),enabled:z.boolean(),
      projectId:z.uuid(),bindingId:z.uuid(),connectionId:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$/),
      conversationId:z.string().regex(/^[0-9a-f]{32}$/),applicationId:z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,39}$/)
    })).max(200).refine(rows=>new Set(rows.map(r=>r.conversationId)).size===rows.length &&
      new Set(rows.map(r=>`${r.projectId}:${r.bindingId}`)).size===rows.length,
      "Observed replies require unique conversations and bindings").optional(),
  }).optional(),
  /**
   * Alerts that leave the workbench (Task 5da8b6d9): a provider pause opened or lifted, a Session that a spent model quota keeps blocked (for the
   * operations on-call), and a stall (no new Run for `stallMinutes` while work waits).
   * One general outlet; which channel a person reads is chosen here, in private configuration: `webhook` POSTs the alert as JSON to the URL (headers may carry
   * a credential), `command` runs the executable with the alert as JSON on its standard input (no shell, an empty environment apart from PATH).
   */
  alerts: z.strictObject({
    enabled: z.boolean(), pollIntervalMs: z.number().int().min(1000).max(300000).default(15000),
    stallMinutes: z.number().int().min(1).max(10080).default(30),
    /** Optional: minutes of scheduler silence (or a lasting error) before a scheduling-stall alert. Default: the larger of two scheduling poll intervals and 5 minutes. */
    schedulingStallMinutes: z.number().int().min(1).max(10080).optional(),
    outlet: z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("webhook"), url: z.url({ protocol: /^https?$/ }), headers: z.record(z.string().min(1).max(100), z.string().max(2000)).default({}), timeoutMs: z.number().int().min(500).max(60000).default(5000) }),
      z.strictObject({ kind: z.literal("command"), argv: z.array(z.string().min(1).max(4096)).min(1).max(32).refine(value => value[0]!.startsWith("/"), "The alert command must be an absolute executable path"), timeoutMs: z.number().int().min(500).max(120000).default(10000) }),
    ]),
  }).optional(),
  /**
   * The team growth rules (DEC-038, DEC-055). With `enabled`, a new business Session in one of `projectIds` is refused while a trial Role is past its
   * review date or the last addition has no accepted delivery, unless the request states its exception. `idleDays` is the staffing check's idle threshold.
   * `reviewTasks` names, per project, who creates and which Role owns the review Task made when a trial reaches its review date, and who accepts it.
   */
  staffing: z.strictObject({
    enabled: z.boolean(), projectIds: z.array(z.uuid()).max(200).default([]),
    idleDays: z.number().int().min(1).max(90).default(3),
    pollIntervalMs: z.number().int().min(5000).max(3600000).default(300000),
    reviewTasks: z.array(z.strictObject({ projectId: z.uuid(), actorId: z.string().min(1).max(100), owner: z.uuid(), consumer: z.string().min(1).max(512) })).max(200).default([]),
  }).optional(),
  /**
   * Who looks at the result of a closed Task whose method is new or on trial (one identity per project, normally the user).
   * A project without an entry asks nobody; an approved method never asks.
   */
  methodResultReviewers: z.array(z.strictObject({ projectId: z.uuid(), actorId: z.string().trim().min(1).max(240) })).max(200)
    .refine(values => new Set(values.map(value => value.projectId)).size === values.length, "One method result reviewer per project").default([]),
  /** The projects whose 改进任务 go through their door before anybody starts (docs/architecture/contracts.md). Not listed: a Task of that method is like any other. */
  improvementTasks: z.array(z.strictObject({ projectId: z.uuid(),
    /** Whose name the service writes in when one stands still past its day, and asks the user in. Not the Leader's. Absent: it does neither. */
    senderActorId: z.string().trim().min(1).max(100).optional(),
    /** How long each one who was told has before the next one is. No shorter than a round of the check (parts/notices.ts, `improvementPump`). */
    remindEveryMinutes: z.number().int().min(5).max(43_200).default(1440) })).max(200)
    .refine(values => new Set(values.map(value => value.projectId)).size === values.length, "One entry per project").default([]),
  /**
   * The projects that `evoloop numbers` answers for, and who besides the owner and the Leader may ask (docs/architecture/contracts.md, 改前改后的数). Not listed: as if
   * there were no such command. An identity that several groups share is not let in by its name here, and /health says so (`numbersReaderProblems`).
   */
  numbers: z.array(z.strictObject({ projectId: z.uuid(), readerActorIds: z.array(z.string().trim().min(1).max(100)).max(20).default([]) })).max(200)
    .refine(values => new Set(values.map(value => value.projectId)).size === values.length, "One entry per project").default([]),
  /**
   * Which documents are rules of how a project works (docs/architecture/contracts.md, 规矩当文档存): the page of a kind of work, read from its document once somebody
   * agreed to a version. Changing what it says does not touch this file. Not listed: the page of the code is read, as before.
   * `members`: such a page is read by whoever is given work of its kind, so it is for everyone. Names come with what gives a version to some of them only.
   */
  workRules: z.array(z.strictObject({ projectId: z.uuid().toLowerCase(), name: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/).refine(value => value !== NEW_TASK_METHOD, "Not the name of a page"),
    documentId: z.uuid().toLowerCase(), members: z.literal("all", "Everyone reads such a page: only \"all\" for now").default("all"), /** Who agrees at the least. */ asks: z.enum(["leader", "user"]).default("user") })).max(200)
    .refine(values => (["name", "documentId"] as const).every(key => new Set(values.map(value => `${value.projectId}:${value[key]}`)).size === values.length), "One entry per page and per document").default([]),
  automaticAcceptance: z.array(z.strictObject({
    projectId: z.uuid(), sessionId: z.uuid(), recipient: z.string().trim().min(1).max(100),
    sender: z.string().trim().min(1).max(100),
  }).refine(route => route.sender !== route.recipient, "Acceptance sender must be independent of recipient"))
    .refine(routes => new Set(routes.map(r => r.projectId + ":" + r.recipient)).size === routes.length &&
      new Set(routes.map(r => r.projectId + ":" + r.sessionId)).size === routes.length, "One queue per recipient and Session").default([]),
  /**
   * Who sends Flow check items (kind: Flow) to team members' Sessions, one identity per project. Without an entry the
   * project's `automaticAcceptance` sender is used, then its Leader notice sender.
   */
  flowCheckSenders: z.array(z.strictObject({ projectId: z.uuid(), sender: z.string().trim().min(1).max(100) })).max(200)
    .refine(values => new Set(values.map(value => value.projectId)).size === values.length, "One Flow check sender per project").default([]),
  leaderResultNotices: z.strictObject({
    enabled: z.boolean(), pollIntervalMs: z.number().int().min(500).max(60000).default(2000),
    /** DEC-045 W1: notices created from now on travel in Leader notice packets. Default off: new notices keep the one-notice-one-message path. */
    packets: z.boolean().default(false),
    targets: z.array(z.strictObject({
      projectId: z.uuid(), sessionId: z.uuid(), receiverRoleId: z.uuid(),
      receiverActorId: z.string().trim().min(1).max(100), senderActorId: z.string().trim().min(1).max(100),
      /** `immediate`: only immediate notices are sent to this target; digest notices stay for the daily summary. */
      level: z.enum(["all", "immediate"]).optional(),
    }).refine(value=>value.receiverActorId!==value.senderActorId,
      "Leader result sender and receiver must be different actors")).max(200)
      .refine(values=>new Set(values.map(value=>value.projectId)).size===values.length,
        "Only one managed Leader result target may be configured per project"),
  }).optional(),
  runtime: z.strictObject({
    enabled: z.boolean(), executable: absolute.optional(),
    /** Explicit read-capable CLI bound to a Session requester and Task recipient; no secret is stored here. */
    materialCli: z.array(z.strictObject({projectId:z.uuid(),sessionId:z.uuid().optional(),roleId:z.uuid().optional(),sessionActorId:z.string().min(1).max(100),
      cliActorId:z.string().min(1).max(100),
      taskId:z.uuid().optional(),command:z.string().min(1).max(1024).regex(/^\/[A-Za-z0-9_./-]+(?: \/[A-Za-z0-9_./-]+)?$/)})
      .refine(value=>!!value.sessionId!==!!value.roleId && (!value.roleId||!value.taskId),
        "Material CLI binding requires one Session or Role; Task override requires a Session"))
      .max(200).refine(values=>new Set(values.map(value=>`${value.projectId}:${value.sessionId??`role:${value.roleId}`}:${value.taskId??"*"}`)).size===values.length,
        "Material CLI bindings must be unique per project and Session/Role scope").default([]),
    roleSkills: z.array(z.strictObject({projectId:z.uuid(),roleId:z.uuid(),
      paths:z.array(z.string().regex(/^\.agents\/skills\/[A-Za-z0-9_-]+\/SKILL\.md$/)).min(1).max(12),
      /**
       * Superseded by the Role's own skill selection (`role.runtime.set`), which covers built-in skills for both
       * runtimes. Still accepted so older files load; it has no effect.
       */
      builtinSkills:z.array(z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/)).max(32).default([])}))
      .max(200).refine(values=>new Set(values.map(value=>`${value.projectId}:${value.roleId}`)).size===values.length,
        "Role skill sources must be unique per project and Role").default([]),
    /** Fixed modern experimental Default-mode input, scoped to this owned child only. */
    nativeUserInput: z.boolean().default(false),
    /**
     * Roles whose Sessions may stop and ask the owner. The switch reaches every Session of the owned App Server, so a question from any
     * other Role is answered at once ("nobody will answer, go on"). Empty: no Role asks.
     */
    nativeUserInputRoles: z.array(z.strictObject({ projectId: z.uuid(), roleId: z.uuid() })).max(200).default([]),
    /** Hours a question waits for the owner before the seat is told it was not answered and goes on by itself. */
    nativeUserInputAnswerHours: z.number().min(0.5).max(72).default(6),
    reasoningSummary: z.enum(["auto", "concise", "detailed", "none"]).default("auto"),
    /** Exact locally reviewed App Server protocol; new configurations keep the reviewed 0.166 default. */
    protocolVersion: z.enum(["0.154.0", "0.164.0-alpha.11.1", "0.166.0-alpha.5.1", "0.166.0-alpha.6", "0.167.0-alpha.3.2", "0.170.0"]).default("0.166.0-alpha.5.1"),
    /**
     * Runtime a Role is bound to when its first Session is reserved and it has no binding yet. A bound Role
     * keeps its runtime; a Session keeps the runtime it was created with.
     */
    provider: z.enum(["codex", "claude"]).default("codex"),
    /**
     * Runtimes this coordinator drives at the same time; absent means only `provider`. Sessions of a runtime
     * not listed stay readable but are not driven, and Roles bound to it cannot reserve new Sessions.
     */
    providers: z.array(z.enum(["codex", "claude"])).min(1).max(2)
      .refine(values => new Set(values).size === values.length, "Runtime providers must be unique").optional(),
    /**
     * Codex version policy. `exact` (default) requires protocolVersion and its reviewed schema hash.
     * `surface` accepts minimumVersion or newer, never a blocked version, when the generated schema still
     * carries every method and parameter evoLoop sends; optional features follow that schema.
     */
    protocolCheck: z.enum(["exact", "surface"]).default("exact"),
    minimumVersion: codexVersion.optional(),
    blockedVersions: z.array(codexVersion).max(50).default([]),
    /** Dedicated Codex state directory; absent means the inherited CODEX_HOME or ~/.codex is shared. */
    codexHome: absolute.optional(),
    /**
     * `owned: true` keeps evoLoop's owner-requested compaction maintenance. `false` leaves compaction to the
     * native runtime's own automatic behaviour and disables the maintenance endpoints.
     */
    compaction: z.strictObject({ owned: z.boolean().default(true) }).default({ owned: true }),
    /**
     * Daily admission guard for ordinary message Turns and Leader result notices. It never blocks
     * a business Task Run. Absent or disabled means unlimited; a maintainer sets the private limits.
     */
    dailyBudget: z.strictObject({
      enabled: z.boolean().default(false),
      maxInputTokens: z.number().int().positive().max(1_000_000_000_000).optional(),
      maxCostUsd: z.number().positive().max(1_000_000).optional(),
      warningRatio: z.number().min(0.1).max(0.99).default(0.8),
      pauseOrdinaryTurns: z.boolean().default(true),
      timeZone: z.string().min(1).max(100).refine(value => {
        try { new Intl.DateTimeFormat("en-CA", { timeZone: value }); return true; } catch { return false; }
      }, "dailyBudget.timeZone must be an IANA time zone").default("UTC"),
    }).refine(value => !value.enabled || value.maxInputTokens !== undefined || value.maxCostUsd !== undefined,
      "Enabled dailyBudget requires maxInputTokens or maxCostUsd").optional(),
    /**
     * Context admission for long-lived Sessions. At the ceiling an ordinary result notice is left for a
     * maintainer to hand off to a new thread; a business Task Run is never blocked by this guard.
     */
    contextBudget: z.strictObject({
      enabled: z.boolean().default(false),
      maxInputTokens: z.number().int().positive().max(10_000_000).default(150_000),
      warningRatio: z.number().min(0.1).max(0.99).default(0.8),
      pauseOrdinaryTurns: z.boolean().default(true),
    }).optional(),
    /**
     * The engines another AI looks at an own Session's changes with (docs/architecture/own-sessions.md, 请另一个 AI 审), put in a cage by whoever installs them:
     * they may write in the one copy, whose path stands in EVOLOOP_REVIEW_COPY, and in the engine's own places, nowhere else, and may not move that copy away.
     * What is not named here is not asked: neither engine keeps what it runs to the copy by itself.
     */
    review: z.strictObject({ codex: absolute.optional(), claude: absolute.optional() }).optional(),
    /** Claude Agent SDK runtime; required when this coordinator drives claude. No credential is stored here. */
    claude: z.strictObject({
      /** Claude Code executable; absent uses the one bundled with the pinned SDK. */
      executable: absolute.optional(),
      /**
       * Dedicated CLAUDE_CONFIG_DIR for this coordinator: transcripts, settings, login and the adapter's Turn
       * ledger stay out of ~/.claude. It needs its own login, or a credential the coordinator's environment provides.
       */
      configRoot: absolute,
      maxTurns: z.number().int().positive().max(1000).optional(),
      maxBudgetUsd: z.number().positive().max(1000).optional(),
      /**
       * How many Claude Turns run at once across all Sessions (adapter default 4); each is one Claude Code process.
       * A Turn past the limit waits: its message stays queued, its Run stays requested. Size it to the Sessions that
       * should work at the same time and to the host's memory.
       */
      maxConcurrentTurns: z.number().int().min(1).max(64).optional(),
      /**
       * true: each Turn loads the skills the Role's selection picks (its evoLoop business skills, and project,
       * personal and built-in skills by switch) and turns the rest off. false: the CLI's own discovery.
       */
      skillBundle: z.boolean().default(true),
      /**
       * project: the CLI reads the work directory's project settings (CLAUDE.md, `.claude/` skills, agents, commands
       * and hooks, which it runs). explicit: it reads none and evoLoop passes the directory's AGENTS.md (else CLAUDE.md).
       */
      contextMode: z.enum(["project", "explicit"]).default("project"),
    }).optional(),
    /** Optional local-only experimental bridge. Scope and reader credentials live outside this config. */
    browserRead: z.strictObject({scopePath:absolute,playwrightModulePath:absolute}).optional(),
    delegationTemplates: z.array(delegationTemplateSchema).max(200).refine(values =>
      new Set(values.map(value => value.id)).size === values.length, "Delegation template IDs must be unique" ).default([]),
    grants: z.array(grant).max(200).refine(values => new Set(values.map(value => JSON.stringify([
      value.projectId, value.actorId, value.roleId, value.authorizationScope, value.cwd, value.sandbox,
    ]))).size === values.length, "Runtime authorization profiles must be unique"),
  }).refine(value => !value.nativeUserInput ||
    value.protocolVersion === "0.164.0-alpha.11.1" || value.protocolVersion === "0.166.0-alpha.5.1" || value.protocolVersion === "0.166.0-alpha.6" || value.protocolVersion === "0.167.0-alpha.3.2" || value.protocolVersion === "0.170.0",
  "Native user input requires a reviewed modern protocol")
    .refine(value => !value.providers || value.providers.includes(value.provider), "runtime.provider must be one of runtime.providers")
    .refine(value => !drivenRuntimeProviders(value).includes("claude") || !!value.claude, "The claude provider requires runtime.claude settings")
    .refine(value => drivenRuntimeProviders(value).includes("codex") || (!value.nativeUserInput && !value.browserRead),
      "Native user input and the browser read bridge are Codex-only")
    .refine(value => value.protocolCheck === "surface" || (value.minimumVersion === undefined && value.blockedVersions.length === 0),
      "minimumVersion and blockedVersions apply only to the surface protocol check").optional(),
  orchestration: z.strictObject({
    enabled: z.boolean(), controllerActorId: z.string().min(1).max(100), workerRoot: absolute,
    credentialTtlMs: z.number().int().min(60000).max(86400000).default(3600000),
    pollIntervalMs: z.number().int().min(500).max(60000).default(2000),
  }).optional(),
});
/** Runtimes a coordinator drives: the configured list, else only the default provider. */
export function drivenRuntimeProviders(runtime: { provider: "codex" | "claude"; providers?: ("codex" | "claude")[] | undefined }): ("codex" | "claude")[] {
  return runtime.providers?.length ? [...runtime.providers] : [runtime.provider];
}
type EngineeringActionGrant=NonNullable<z.infer<typeof integrationSchema>["residentQueue"]>["actionGrants"][number];
type SchedulingConfiguration = NonNullable<z.infer<typeof integrationSchema>["scheduling"]>;
type IntegrationFile = z.infer<typeof integrationSchema>;
/** A scope that names one Task timing: `task-timing:` followed by a UUID. */
export const isTaskTimingScope = (scopeId: string): boolean =>
  scopeId.startsWith("task-timing:") && z.uuid().safeParse(scopeId.slice("task-timing:".length)).success;
/** The schedule grants of one actor in one project while scheduling is enabled (schedule.create authorization). */
export const schedulingGrantsFor = (configuration: SchedulingConfiguration | undefined, projectId: string, actorId: string) =>
  configuration?.enabled ? configuration.grants.filter(grant => grant.projectId === projectId && grant.actorId === actorId) : [];
/** Daily-copy grants the scheduling pump acts on: enabled, and held by an actor with Task write and decision authority. */
export const activeTaskTimingGrants = (configuration: SchedulingConfiguration | undefined, identities: AuthConfig) =>
  configuration?.enabled ? configuration.taskTimingGrants.filter(grant =>
    credentialGrants(identities, grant.projectId, grant.actorId, ["task"], { decisions: true })) : [];
/** The external knowledge backend serves this project. */
export const knowledgeServesProject = (knowledge: IntegrationFile["knowledge"], projectId: string): boolean =>
  !!knowledge?.enabled && knowledge.projectIds.includes(projectId);
const mayWrite = (people: readonly Principal[], projectId: string, actorId: string): boolean =>
  people.some(person => person.actorId === actorId && hasPermission(person, projectId, "task") && hasPermission(person, projectId, "session"));
/** Someone 改进任务 are to be written about as who cannot do it: then nobody is told and nobody asked, as if the name were not written. */
export function improvementSenderProblems(loaded: Pick<Awaited<ReturnType<typeof loadIntegrations>>, "improvementTasks">, people: readonly Principal[]): SectionProblem[] {
  const wrong = orWithout(() => loaded.improvementTasks, []).flatMap(({ projectId, senderActorId }, at) => senderActorId && !mayWrite(people, projectId, senderActorId) ? [at] : []);
  return wrong.length ? [{ section: "improvementTasks", state: "partly", detail: wrong.map(at => `${at}.senderActorId: not in the identity file for this project with task and session`).join("; ") }] : [];
}
/**
 * Why somebody whose name is written down for a door into a project (按词找, 改前改后的数) gets nothing by it; null: they do. Nobody can be them, or they may speak for
 * several groups, as a Session whose signer cannot be told may be anybody's. To whoever comes as that name nothing is there, and the answer does not say why.
 * `lets`: what the door asks of an identity besides its name, `asks` in words. `signs`: who signs in the Session of each group (`GroupSigners`).
 */
export function whyShutOut(actorId: string, people: readonly Principal[], lets: (person: Principal) => boolean, asks: string, signs: ReadonlyArray<string | null>): string | null {
  if (!people.some(person => person.actorId === actorId && lets(person))) return `not in the identity file for this project${asks}`;
  const own = signs.filter(one => one === actorId).length, untold = signs.filter(one => one === null).length;
  return own + untold > 1 ? `shut out, as it may speak for several groups: it signs for ${own}, and for ${untold} nobody can tell who signs` : null;
}
/** Somebody named for 按词找 who cannot use it. */
export function findReaderProblems(loaded: Pick<Awaited<ReturnType<typeof loadIntegrations>>, "groupHarness">, people: readonly Principal[], signers: (projectId: string) => ReadonlyArray<string | null>): SectionProblem[] {
  const wrong = (loaded.groupHarness ?? []).flatMap(({ projectId, enabled, findReaderActorIds }, at) => findReaderActorIds.flatMap((actorId, n) => {
    const why = whyShutOut(actorId, people, person => hasPermission(person, projectId, "session"), " with session", enabled ? signers(projectId) : []);
    return why ? [`${at}.findReaderActorIds.${n}: ${why}`] : [];
  }));
  return wrong.length ? [{ section: "groupHarness", state: "partly", detail: wrong.join("; ") }] : [];
}
/** What the gate before an 改进任务 asks; null: the project has not turned it on. */
export function improvementSettings(loaded: Pick<Awaited<ReturnType<typeof loadIntegrations>>, "improvementTasks" | "leaderResultNotices" | "projectOwners" | "projectTimeZones">, projectId: string, people: readonly Principal[]): ImprovementSettings | null {
  const entry = loaded.improvementTasks.find(item => item.projectId === projectId);
  if (!entry) return null;
  return { sender: entry.senderActorId && mayWrite(people, projectId, entry.senderActorId) ? entry.senderActorId : null, everyMs: entry.remindEveryMinutes * 60_000, leaderRoleId: loaded.leaderResultNotices?.targets.find(target => target.projectId === projectId)?.receiverRoleId ?? null,
    owner: loaded.projectOwners.find(owner => owner.projectId === projectId)?.actorId ?? null,
    timeZone: loaded.projectTimeZones.find(zone => zone.projectId.toLowerCase() === projectId.toLowerCase())?.timeZone ?? "Asia/Shanghai" };
}
/** Which documents of the project are rules, and who may agree to a version of one (packages/core/src/rule-gate.ts). `people`: asked only where there is one. */
export async function workRuleFacts(loaded: Pick<Awaited<ReturnType<typeof loadIntegrations>>, "workRules" | "improvementTasks" | "leaderResultNotices" | "projectOwners" | "projectTimeZones">,
  projectId: string, people: () => Promise<readonly Principal[]>): Promise<WorkRuleFacts> {
  const rules = loaded.workRules.filter(rule => rule.projectId === projectId.toLowerCase());
  return rules.length ? { rules, owner: loaded.projectOwners.find(owner => owner.projectId === projectId)?.actorId ?? null, improvement: improvementSettings(loaded, projectId, await people()) }
    : { rules, owner: null, improvement: null };
}
/** Feishu collaboration is granted to this actor in this project. */
export const hasFeishuActorGrant = (feishu: IntegrationFile["feishu"], projectId: string, actorId: string): boolean =>
  !!feishu?.enabled && feishu.grants.some(g => g.projectId === projectId && g.actorId === actorId && g.scope === "project");
export function hasTaskTimingGrant(configuration: SchedulingConfiguration | undefined,
  projectId: string, actorId: string, roleId: string, scopeId: string): boolean {
  if (!configuration?.enabled || !isTaskTimingScope(scopeId)) return false;
  return configuration.grants.some(grant => grant.projectId === projectId && grant.actorId === actorId &&
    grant.roleId === roleId && grant.scopeId === scopeId) ||
    configuration.taskTimingGrants.some(grant => grant.projectId === projectId &&
      grant.actorId === actorId && grant.roleId === roleId);
}
export type MaterialCliBinding = NonNullable<z.infer<typeof integrationSchema>["runtime"]>["materialCli"][number];
export function selectMaterialCli(entries: MaterialCliBinding[], projectId: string, sessionId: string,
  sessionActorId: string, taskId?: string, roleId?: string): MaterialCliBinding | null {
  const matching = entries.filter(value => value.projectId === projectId && value.sessionActorId === sessionActorId);
  return (taskId ? matching.find(value => value.sessionId === sessionId && value.taskId === taskId) : undefined) ??
    matching.find(value => value.sessionId === sessionId && value.taskId === undefined) ??
    matching.find(value => value.roleId === roleId && value.taskId === undefined) ?? null;
}
/**
 * What `session prepare` knows about the CLI identity a Session signs with. `exact` is true when the entry is this Session's own (it names the
 * sessionId), which wins over the Role's configured actor as in `resolveLineRecipient`; `writer` says whether that identity is a current project writer.
 * A Role-level entry is never exact and keeps the Role-level equality check with `residentQueue.roleActors`.
 */
export async function prepareMaterialCli(entries: MaterialCliBinding[], input: { projectId: string; sessionId: string; sessionActorId: string; roleId: string },
  deps: { ready(cli: MaterialCliBinding): Promise<boolean>; projectWriter(projectId: string, actorId: string): Promise<boolean> }):
  Promise<{ actorId: string; command: string; ready: boolean; exact: boolean; writer: boolean } | null> {
  const cli = selectMaterialCli(entries, input.projectId, input.sessionId, input.sessionActorId, undefined, input.roleId);
  if (!cli) return null;
  const exact = cli.sessionId === input.sessionId && cli.taskId === undefined;
  return { actorId: cli.cliActorId, command: cli.command, ready: await deps.ready(cli), exact,
    writer: exact ? await deps.projectWriter(input.projectId, cli.cliActorId) : true };
}
type EngineeringActionRequest=Extract<TaskCollaborationPayload,{type:"action_request"}>;
export function hasExactEngineeringActionGrant(grants:EngineeringActionGrant[],principal:Principal,
  action:EngineeringActionRequest,actualProjectId:string,nowMs=Date.now()):boolean {
  return principal.projectIds.includes(actualProjectId)&&grants.some(g=>g.projectId===actualProjectId&&
    g.actorId===principal.actorId&&
    g.actionType===action.actionType&&g.repository===action.scope.repository&&g.worktree===action.scope.worktree&&
    (g.commit??null)===(action.scope.commit??null)&&(g.pullRequest??null)===(action.scope.pullRequest??null)&&
    g.inputHash===action.inputHash&&Date.parse(g.expiresAt)>=Date.parse(action.expiresAt)&&Date.parse(g.expiresAt)>nowMs&&
    g.paths.length===action.scope.paths.length&&g.paths.every((p,i)=>p===action.scope.paths[i]));
}
/**
 * @param options.allowedRoots the code roots this machine confirmed when it joined a Hub (`evoloop machine join`); by default read from the machine's own
 * credentials, and none when it has not joined. Every project directory the configuration binds — runtime grants, delegation templates, repositories —
 * must then be inside one of them, or the configuration is refused as a whole (DEC-048 item 6). The exact-path and realpath rules below stay as they were.
 */
let teamCompositions: () => readonly TeamComposition[] = () => [];
let unreadableTeams: () => readonly { projectId: string }[] = () => [];
let roleCompositions: () => readonly RoleComposition[] = () => [];
/** The coordinator's snapshot of applied team.yml files; every load composes them over the private file (./team-composition.ts). */
export function useTeamCompositions(source: () => readonly TeamComposition[], unreadable: () => readonly { projectId: string }[]): void {
  teamCompositions = source; unreadableTeams = unreadable; }
let ownSessionRecords: () => readonly OwnSessionRecord[] = () => [];
/** The coordinator's snapshot of own Sessions; every load adds their exact authorizations (./own-sessions/composition.ts). */
export function useOwnSessions(source: () => readonly OwnSessionRecord[]): void { ownSessionRecords = source; }
/** The same for the settings of role.yml (./role-composition.ts). */
export function useRoleCompositions(source: () => readonly RoleComposition[]): void { roleCompositions = source; }

/** The templates as the service read them at its start, and none while their section is wrong: one that is being taken away must not go on because of a slip. */
export const templatesAtStart = (start: Awaited<ReturnType<typeof loadIntegrations>>, current: () => Promise<Awaited<ReturnType<typeof loadIntegrations>>>) =>
  async (projectId: string, templateId: string) => { void (await current()).runtime?.delegationTemplates; return start.getDelegationTemplate(projectId, templateId); };
/** Per file, the numbers and switches as they last were right (./configuration-sections.ts). */
const lastGood = new Map<string, LastGood>();
export async function loadIntegrations(path?: string, options: { allowedRoots?: readonly string[] | null } = {}) {
  let raw: unknown = {};
  try { if (path) raw = JSON.parse(await readFile(path, "utf8")); } catch { throw new ConfigurationRefused(); }
  const last = lastGood.get(path ?? "") ?? new Map<string, unknown>();
  if (path) lastGood.set(path, last);
  // The sections that are wrong are empty in `parsed` until the end, where they are closed: nothing that is put together here comes out of them.
  const { value: parsed, problems } = readSections(integrationSchema, raw, last);
  const wrong = (section: string, issues: readonly z.core.$ZodIssue[]) => {
    const detail = rules(issues);
    problems.push({ section, state: "closed", detail });
    return detail;
  };
  const harness = parsed.groupHarness === undefined ? null : groupHarnessConfigurationSchema.safeParse(parsed.groupHarness);
  const groupHarness = harness?.success ? harness.data : undefined;
  /** Where groupHarness is wrong (paths and rules, never values); the harness then runs for no project. */
  const groupHarnessError = harness && !harness.success ? `Invalid groupHarness configuration, the harness is off: ${wrong("groupHarness", harness.error.issues)}`.slice(0, 1000) : null;
  const teams = teamCompositions(), unreadable = new Set(unreadableTeams().map(team => team.projectId));
  let configuration = composeRoles(composeTeams({ ...parsed, groupHarness }, teams, unreadable), roleCompositions(),
    teams.flatMap(t => t.team.members.map(m => ({ projectId: t.projectId, actorId: m.actorId, roleId: m.roleId }))), unreadable);
  const roots = options.allowedRoots !== undefined ? options.allowedRoots : new MachineCredentialSource().current()?.allowedRoots ?? null;
  if (roots) {
    const { runtime, repositories } = configuration;
    for (const [section, directories] of [["runtime.grants", runtime?.enabled ? runtime.grants.map(g => g.cwd) : []],
      ["runtime.delegationTemplates", runtime?.enabled ? runtime.delegationTemplates.map(t => t.cwd) : []], ["repositories", repositories.map(r => r.root)]] as const) {
      if ((await Promise.all(directories.map(directory => realPathInsideRoots(roots, directory)))).every(inside => inside)) continue;
      problems.push({ section, state: "closed", detail: "a project directory is outside the roots this machine allowed when it joined the Hub" });
      configuration = section === "repositories" ? { ...configuration, repositories: [] }
        : { ...configuration, runtime: { ...configuration.runtime!, [section.slice("runtime.".length)]: [] } };
    }
  }
  const offered = parsed.ownSessions === undefined ? null : ownSessionsConfigurationSchema.safeParse(parsed.ownSessions);
  const conflict = offered?.success ? ownerConflict(offered.data, configuration.projectOwners) : null;
  const ownSessions = offered?.success && !conflict ? offered.data : undefined;
  if (conflict) problems.push({ section: "ownSessions", state: "closed", detail: conflict });
  const ownSessionsError = conflict ? conflict : offered && !offered.success
    ? `Invalid ownSessions configuration, own Sessions are off: ${wrong("ownSessions", offered.error.issues)}`.slice(0, 1000) : null;
  const own = await ownSessionEntries({ config: ownSessions, projectOwners: configuration.projectOwners, sessions: ownSessionRecords(), roots });
  const closed = new Set(problems.filter(problem => problem.state === "closed").map(problem => problem.section));
  /** What is not found stays unknown, and is not refused, as long as the section that would have it is wrong. */
  const known = <T>(found: T, ...sections: string[]): T => {
    const unread = found ? undefined : sections.find(section => closed.has(section));
    if (runtime?.enabled && unread) throw new ConfigurationSectionClosed(unread);
    return found;
  };
  const runtime = configuration.runtime?.enabled && own.runtime.length ? { ...configuration.runtime,
    grants: [...configuration.runtime.grants, ...own.runtime],
    nativeUserInputRoles: [...configuration.runtime.nativeUserInputRoles, ...own.roles] } : configuration.runtime;
  const grants = runtime?.enabled ? runtime.grants : [];
  const sessionMessages = configuration.sessionMessages && own.messages.length
    ? { ...configuration.sessionMessages, grants: [...configuration.sessionMessages.grants, ...own.messages] } : configuration.sessionMessages;
  const directInputs = configuration.directInputs && own.inputs.length
    ? { ...configuration.directInputs, grants: [...configuration.directInputs.grants, ...own.inputs] } : configuration.directInputs;
  const allowedRuntimeCwds = (projectId: string): string[] => [...new Set(grants.filter(g => g.projectId === projectId).map(g => g.cwd))];
  const hasRuntimeGrant = (scope: RuntimeGrant): boolean => known(grants.some(g =>
    g.projectId === scope.projectId && g.actorId === scope.actorId && g.roleId === scope.roleId &&
    g.authorizationScope === scope.authorizationScope && g.cwd === scope.cwd && g.sandbox === scope.sandbox &&
    (scope.model === undefined || grantAllowsModel(g,scope.model)) &&
    (scope.approvalPolicy === undefined || (g.approvalPolicy ?? (g.sandbox === "danger-full-access" ? "never" : "on-request")) === scope.approvalPolicy)), "runtime.grants");
  const allowedRuntimeCwd = async (projectId: string, cwd: string): Promise<boolean> => {
    if (!known(allowedRuntimeCwds(projectId).includes(cwd) || !!runtime?.enabled && runtime.delegationTemplates.some(t => t.projectId === projectId && t.cwd === cwd),
      "runtime.grants", "runtime.delegationTemplates")) return false;
    try { if (await realpath(cwd) !== cwd) return false; } catch { return false; }
    // Every start and resume asks again: a directory outside the machine's allowed roots is never used, whatever the configuration says.
    return roots ? await realPathInsideRoots(roots, cwd) !== null : true;
  };
  const getDelegationTemplate = async (projectId: string, templateId: string) => {
    const template = known(runtime?.enabled ? runtime.delegationTemplates.find(value => value.projectId === projectId && value.id === templateId) : undefined, "runtime.delegationTemplates");
    if (!template) return null;
    try { if (await realpath(template.cwd) !== template.cwd) return null; } catch { return null; }
    if (roots && await realPathInsideRoots(roots, template.cwd) === null) return null;
    return { template, hash: delegationTemplateHash(template) };
  };
  const zones = readProjectTimeZones(parsed.projectTimeZones);
  if (zones.projectTimeZonesError) problems.push({ section: "projectTimeZones", state: "partly", detail: zones.projectTimeZonesError });
  const loaded = { runtime: runtime && { ...runtime }, projectOwners: configuration.projectOwners, ...zones, sessionStallMinutes: configuration.sessionStallMinutes,
    sessionMessages, directInputs, ownSessions, ownSessionsError, ownSessionActors: own.actors,
    /** The runtime grants of own Sessions alone. They are in `runtime.grants` too, and still known when that section is closed. */
    ownRuntimeGrants: own.runtime,
    // As configured, without what the owner's own Sessions add: whatever judges or lists the team's configuration reads this.
    team: { runtime: configuration.runtime && { ...configuration.runtime }, sessionMessages: configuration.sessionMessages, directInputs: configuration.directInputs },
    automaticAcceptance: configuration.automaticAcceptance, flowCheckSenders: configuration.flowCheckSenders,
    messageConnectors: configuration.messageConnectors, leaderResultNotices: configuration.leaderResultNotices, alerts: configuration.alerts, methodResultReviewers: configuration.methodResultReviewers, improvementTasks: configuration.improvementTasks, numbers: configuration.numbers, workRules: configuration.workRules,
    residentQueue: configuration.residentQueue, orchestration: configuration.orchestration,
    repositories: configuration.repositories, feishu: configuration.feishu, knowledge: configuration.knowledge,
    scheduling: configuration.scheduling, staffing: configuration.staffing, groupHarness: configuration.groupHarness, groupHarnessError, teamTaskChannels: configuration.teamTaskChannels, teamGrants: configuration.teamGrants, allowedRuntimeCwds, allowedRuntimeCwd, hasRuntimeGrant,
    getDelegationTemplate,
    /** Which sections are wrong, and what became of them. A closed one throws `ConfigurationSectionClosed` at whoever reads it. */
    problems: problems as readonly SectionProblem[] };
  for (const section of closed) for (const target of section.startsWith("runtime.") ? [loaded.runtime, loaded.team.runtime] : section in loaded.team ? [loaded, loaded.team] : [loaded])
    // These two are judged on their own: their readers have the reason beside them, and nothing written turns them off.
    if (target && section !== "groupHarness" && section !== "ownSessions") closeSection(target, section.replace(/^runtime\./, ""), section);
  return loaded;
}
