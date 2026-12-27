// How the coordinator's entry point (main.ts) reads the private groupHarness configuration for the harness: which entries the pump runs, how
// often it runs, the send gate's mode and thresholds, and the harness part of a group assistant's Turn context. Kept here so the wiring is tested:
// with no groupHarness entry, only disabled ones, or a groupHarness section that does not parse, none of these touches a harness table or changes
// a Turn's context; the last one the pump reports each round.
import type { HarnessContextStore, ExtraLines } from "./context.js";
import { withHarnessContext } from "./context.js";
import type { GroupHarnessEntry } from "./configuration.js";
import { ConfigurationRefused } from "../configuration-sections.js";
import type { FindSettings } from "./find.js";
import { gateSettingsOf, sendGateModeOf, type GateSettings, type SendGateMode } from "./outbound.js";

/** The pump's longest wait between rounds: each enabled entry may ask for a shorter one. */
export const HARNESS_MAX_POLL_MS = 15_000;
/** A message about to be processed, as the message pump gives it. */
export interface HarnessMessage { projectId: string; target: { kind: string; sessionId?: string | undefined } }

export interface HarnessWiring {
  /** The enabled entries, read again each round; throws when the groupHarness section does not parse (the pump reports it). */
  entries(): Promise<GroupHarnessEntry[]>;
  /** The send gate's mode for one project; throws GroupHarnessConfigurationError when the groupHarness section does not parse. */
  sendGate(projectId: string): Promise<SendGateMode>;
  /** The send gate's thresholds and the group's owners; throws as sendGate does. */
  gateSettings(projectId: string, groupId: string): Promise<GateSettings>;
  /** 按词找: what the enabled entry of the project says of it. Null without one, and when the section or the whole file cannot be read: then nobody may look. */
  find(projectId: string): Promise<FindSettings | null>;
  /**
   * The Role context of an owned Session's Turn with the harness part after it. Anything but an owned Session is left alone without reading
   * the configuration; with no enabled entry for the project the store is never asked.
   */
  roleContext(message: HarnessMessage, base: string | null, store: (projectId: string) => HarnessContextStore,
    extra: (projectId: string, sessionId: string) => ExtraLines): Promise<string | null>;
}

/** The groupHarness section of the private integrations file does not parse: its message names the paths and rules, never a value. */
export class GroupHarnessConfigurationError extends Error {
  constructor(detail: string) { super(`groupHarness configuration is invalid: ${detail}`); this.name = "GroupHarnessConfigurationError"; }
}
/**
 * The pump's error report. An invalid configuration is printed with its reason once, and again only when the reason changes (the pump hits it
 * every round); other errors print their context and code or name, not their message, which may hold a row's values.
 */
export function harnessErrorReporter(print: (line: string) => void): (error: unknown, context: string) => void {
  let lastConfiguration: string | null = null;
  return (error, context) => {
    if (error instanceof GroupHarnessConfigurationError) {
      if (error.message !== lastConfiguration) print(`Group harness is off until the configuration is fixed: ${error.message.slice(0, 1200)}`);
      lastConfiguration = error.message;
      return;
    }
    if (context === "round") lastConfiguration = null;
    const code = typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : error instanceof Error ? error.name : typeof error;
    print(`Group harness ${context} failed (${code}); it is tried again next round.`);
  };
}

/** What `load` reads from the private integrations file: its groupHarness entries (none when absent or invalid) and why they are invalid. */
export interface HarnessConfiguration { groupHarness?: readonly GroupHarnessEntry[] | undefined; groupHarnessError?: string | null | undefined }
export function harnessWiring(load: () => Promise<HarnessConfiguration>): HarnessWiring {
  const all = async () => [...((await load()).groupHarness ?? [])];
  // The send gate never reads an invalid configuration as "no entries": for an enforcing project that would let everything through. It fails,
  // and the CLI treats the gate as unavailable.
  const valid = async () => {
    const loaded = await load();
    if (loaded.groupHarnessError) throw new GroupHarnessConfigurationError(loaded.groupHarnessError);
    return [...(loaded.groupHarness ?? [])];
  };
  return {
    entries: async () => {
      return (await valid()).filter(entry => entry.enabled);
    },
    sendGate: async projectId => sendGateModeOf(await valid(), projectId),
    gateSettings: async (projectId, groupId) => gateSettingsOf(await valid(), projectId, groupId),
    find: async projectId => {
      const entry = (await all().catch(error => { if (error instanceof ConfigurationRefused) return []; throw error; })).find(entry => entry.enabled && entry.projectId === projectId);
      return entry ? { readers: entry.findReaderActorIds, days: entry.incomingRetentionDays, groups: entry.groups } : null;
    },
    roleContext: async (message, base, store, extra) => {
      if (message.target.kind !== "owned" || !message.target.sessionId) return base;
      const sessionId = message.target.sessionId;
      return withHarnessContext(base, { projectId: message.projectId, sessionId }, await all(), store(message.projectId), extra(message.projectId, sessionId));
    },
  };
}
/** The pump's interval at start: the shortest an entry asks for, never longer than HARNESS_MAX_POLL_MS (also with no entry). */
export const harnessPollMs = (entries: readonly Pick<GroupHarnessEntry, "pollIntervalMs">[] | undefined): number =>
  Math.min(...(entries ?? []).map(entry => entry.pollIntervalMs), HARNESS_MAX_POLL_MS);
