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

export const groupHarnessEntrySchema = z.strictObject({
  projectId: z.uuid(),
  enabled: z.boolean(),
  /** The harness identity: creates the defect Task (`task` permission) and hands it over (`team.dispatch`). */
  actorId: z.string().min(1).max(100),
  timeZone: z.string().min(1).max(64).default("Asia/Shanghai"),
  pollIntervalMs: z.number().int().min(1000).max(600_000).default(15_000),
  /** Settled Turns older than this are not observed any more. */
  lookbackHours: z.number().int().min(1).max(168).default(72),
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
});
export const groupHarnessConfigurationSchema = z.array(groupHarnessEntrySchema).max(50)
  .refine(entries => new Set(entries.map(entry => entry.projectId)).size === entries.length, "One groupHarness entry per project");
export type GroupHarnessEntry = z.infer<typeof groupHarnessEntrySchema>;
export type PlatformRecognizer = GroupHarnessEntry["platform"]["recognizers"][number];
