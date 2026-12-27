// Private configuration of the 群助手 harness (docs/architecture/group-assistant-harness.md §6), one entry per project. WeChat sender identifiers
// belong here, not in team.yml. Each block of the harness adds its own section; an absent section leaves that block off.
import { z } from "zod";

const regex = z.string().min(1).max(2000).refine(value => { try { new RegExp(value, "u"); return true; } catch { return false; } }, "Invalid regular expression");
const memberName = z.string().regex(/^[a-z][a-z0-9-]{0,62}$/);

/** A recogniser for platform output that does not yet print the standard `EVOLOOP-PLATFORM` line: each match is a rejection. */
const recognizer = z.strictObject({
  /** Must name a `code` group; `order`, `account`, `op` and `status` groups are used when present. */
  pattern: regex.refine(value => value.includes("(?<code>"), "The pattern must name a code group"),
  /** Only output of commands matching this is read; absent: every command. */
  command: regex.optional(),
  /** Whether the matched call was a write to the platform. */
  write: z.boolean().default(false),
});

/** The default takeover signals (§5.2): asking, correcting, or doing it oneself. */
export const DEFAULT_TAKEOVER_SIGNALS = [
  { text: "检查下", category: "ask" }, { text: "为什么", category: "ask" }, { text: "重新", category: "correct" },
  { text: "修一下", category: "correct" }, { text: "我来", category: "do" },
] as const;
const signal = z.strictObject({ text: z.string().trim().min(1).max(50), category: z.enum(["ask", "correct", "do"]) });
/** Per group: who may correct the group assistant (exact WeChat sender identifiers, kept only here) and the label stored instead of the identifier. */
const group = z.strictObject({
  groupId: z.uuid(),
  owners: z.array(z.strictObject({ senderId: z.string().min(1).max(200).regex(/^[^\s\x00-\x1f\x7f]+$/), label: z.string().trim().min(1).max(100),
    /**
     * The evoLoop identity this sender is (群里作答): only a sender listed here with an identity can answer that identity's decision requests in
     * the group, matched by this exact sender id, never by a display name. Absent: the sender's words never answer a request.
     */
    actorId: z.string().trim().min(1).max(240).optional() })).max(20).default([])
    .refine(owners => owners.every(a => !a.actorId || owners.every(b => b.senderId !== a.senderId || !b.actorId || b.actorId === a.actorId)),
      "One sender id is bound to one identity"),
  /** Whether this group gets the daily todo list (§9 question 5: agency groups may be left out). */
  dailyTodo: z.boolean().default(true),
});
const timeZone = z.string().min(1).max(64).refine(zone => { try { new Intl.DateTimeFormat("en", { timeZone: zone }); return true; } catch { return false; } }, "Unknown time zone");
const ORDER_DEFAULTS = { failuresBeforeReminder: 2, stallHours: 48, dailyTodoAt: "10:00", dailyTodoLimit: 8 } as const;
const GATE_DEFAULTS = { repeatSimilarity: 0.8, questionSimilarity: 0.6, answerSimilarity: 0.3 } as const;

export const groupHarnessEntrySchema = z.strictObject({
  projectId: z.uuid(),
  enabled: z.boolean(),
  /**
   * record (the default): the harness observes and records everything (observations, problem cards, takeovers, orders, incoming messages, the
   * ledger) and does nothing: no defect Task, no message to a group assistant, no daily list, no harness part in a Turn's context, and the send
   * gate only observes whatever sendGate says. act: it acts as well. Turns observed while recording are never acted on later.
   */
  mode: z.enum(["record", "act"]).default("record"),
  /** The harness identity: creates the defect Task (`task` permission) and hands it over (`team.dispatch`). */
  actorId: z.string().min(1).max(100),
  /** The IANA zone of the daily todo list and of the times in messages. */
  timeZone: timeZone.default("Asia/Shanghai"),
  pollIntervalMs: z.number().int().min(1000).max(600_000).default(15_000),
  /** Settled Turns older than this are not observed any more; never earlier than the first look-back of the harness's start. */
  lookbackHours: z.number().int().min(1).max(168).default(72),
  /** When the harness starts on a project (no Turn observed yet), it looks back this far only. */
  firstLookbackHours: z.number().int().min(1).max(168).default(2),
  /**
   * Turns that settled before the harness started on the project are only recorded: their rejections count on the cards without making a
   * defect Task, their takeovers are not looked for, their order failures raise no reminder, and a start after the daily todo time waits for the
   * next day's list. false: they are acted on like any other.
   */
  quietStart: z.boolean().default(true),
  /**
   * Days the incoming messages of the configured groups are kept for the gate's "answered" rule (it reads 7); older ones are deleted by the
   * pump. Groups not listed under groups are never stored.
   */
  incomingRetentionDays: z.number().int().min(7).max(30).default(14),
  defect: z.strictObject({
    /** The occurrence of one error code, across groups, that creates the defect Task. */
    threshold: z.number().int().min(1).max(100).default(2),
    /** task.create owner of the defect Task (the developer Role). */
    owner: z.string().trim().min(1).max(4000),
    /** The identity that accepts the delivery; absent: the Task's Flow decides. */
    consumer: z.string().trim().min(1).max(512).optional(),
    /** The team.yml member of the on-duty repair seat; absent: the Task is created and left for the Leader to assign. */
    dispatchTo: memberName.optional(),
  }),
  platform: z.strictObject({ recognizers: z.array(recognizer).max(20).default([]) }).default({ recognizers: [] }),
  /**
   * How the group assistant's own WeChat commands look in its Turn: reading a group, and sending to it directly. The read pattern only says that
   * the assistant read the group (takeovers, the send gate and the stored messages all hang on it), so it stays broad: a read saved to a file,
   * piped or chained is still a read. Whether a read can answer a decision request is decided apart from it (recognize.ts isPlainReadCommand).
   */
  wechat: z.strictObject({
    readCommand: regex.default("wechat\\.py\\b[^\\n]*\\bread\\b"),
    sendCommand: regex.default("wechat\\.py\\b[^\\n]*\\bsend\\b"),
  }).default({ readCommand: "wechat\\.py\\b[^\\n]*\\bread\\b", sendCommand: "wechat\\.py\\b[^\\n]*\\bsend\\b" }),
  takeover: z.strictObject({ signals: z.array(signal).min(1).max(50).default([...DEFAULT_TAKEOVER_SIGNALS]) }).default({ signals: [...DEFAULT_TAKEOVER_SIGNALS] }),
  /** Orders (§5.4): failures on one account that ask for another, hours without progress that count as stalled, and the daily list. */
  orders: z.strictObject({
    failuresBeforeReminder: z.number().int().min(1).max(20).default(ORDER_DEFAULTS.failuresBeforeReminder),
    stallHours: z.number().int().min(1).max(720).default(ORDER_DEFAULTS.stallHours),
    /** Local time of the daily todo list in `timeZone`; null: no daily list. */
    dailyTodoAt: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable().default(ORDER_DEFAULTS.dailyTodoAt),
    dailyTodoLimit: z.number().int().min(1).max(20).default(ORDER_DEFAULTS.dailyTodoLimit),
  }).default({ ...ORDER_DEFAULTS }),
  /**
   * The send gate (§5.5). observe (the default): every message is judged and recorded, one that breaks a rule as would_block, and all are
   * sent; enforce: a message that breaks a rule is not sent.
   */
  sendGate: z.enum(["observe", "enforce"]).default("observe"),
  /**
   * The send gate's thresholds (Dice similarity of character pairs, 0 to 1): a message this close to one of the last 3 sent is a repeat; a
   * question this close to an earlier one, naming the same orders and numbers, is the same question; a reply from the asked side this close to a
   * question that names nothing answers it.
   */
  gateRules: z.strictObject({
    repeatSimilarity: z.number().min(0.3).max(1).default(GATE_DEFAULTS.repeatSimilarity),
    questionSimilarity: z.number().min(0.3).max(1).default(GATE_DEFAULTS.questionSimilarity),
    answerSimilarity: z.number().min(0.05).max(1).default(GATE_DEFAULTS.answerSimilarity),
  }).default({ ...GATE_DEFAULTS }),
  groups: z.array(group).max(100).default([]),
  /** 按词找 (§5.5): the identities that may look for a word in what was said in the groups; the seat that reviews the group assistants. Nobody else has it. */
  findReaderActorIds: z.array(z.string().trim().min(1).max(100)).max(20).default([]),
});
/** Whether the harness acts for this entry (enabled and mode act); otherwise it only records, or is off. */
export const acts = (entry: Pick<GroupHarnessEntry, "enabled" | "mode">): boolean => entry.enabled && entry.mode === "act";
/** How long incoming messages are kept for a project without an enabled entry (disabled, removed, or an invalid configuration). */
export const DEFAULT_INCOMING_RETENTION_DAYS = 14;
export const groupHarnessConfigurationSchema = z.array(groupHarnessEntrySchema).max(50)
  .refine(entries => new Set(entries.map(entry => entry.projectId)).size === entries.length, "One groupHarness entry per project");
export type GroupHarnessEntry = z.infer<typeof groupHarnessEntrySchema>;
export type PlatformRecognizer = GroupHarnessEntry["platform"]["recognizers"][number];
