// How the coordinator's entry point (main.ts) reads the private groupHarness configuration for the harness: which entries the pump runs, how
// often it runs, the send gate's mode and thresholds, and the harness part of a group assistant's Turn context. Kept here so the wiring is tested:
// with no groupHarness entry, only disabled ones, or a groupHarness section that does not parse, none of these touches a harness table or changes
// a Turn's context; the last one the pump reports each round.
import type { HarnessContextStore, ExtraLines } from "./context.js";
import { withHarnessContext } from "./context.js";
import type { GroupHarnessEntry } from "./configuration.js";
import { gateSettingsOf, sendGateModeOf, type GateSettings, type SendGateMode } from "./outbound.js";

/** The pump's longest wait between rounds: each enabled entry may ask for a shorter one. */
export const HARNESS_MAX_POLL_MS = 15_000;
/** A message about to be processed, as the message pump gives it. */
export interface HarnessMessage { projectId: string; target: { kind: string; sessionId?: string | undefined } }

export interface HarnessWiring {
  /** The enabled entries, read again each round; throws when the groupHarness section does not parse (the pump reports it). */
  entries(): Promise<GroupHarnessEntry[]>;
  /** The send gate's mode for one project. */
  sendGate(projectId: string): Promise<SendGateMode>;
  /** The send gate's thresholds and the group's owners. */
  gateSettings(projectId: string, groupId: string): Promise<GateSettings>;
  /**
   * The Role context of an owned Session's Turn with the harness part after it. Anything but an owned Session is left alone without reading
   * the configuration; with no enabled entry for the project the store is never asked.
   */
  roleContext(message: HarnessMessage, base: string | null, store: (projectId: string) => HarnessContextStore,
    extra: (projectId: string, sessionId: string) => ExtraLines): Promise<string | null>;
}

/** What `load` reads from the private integrations file: its groupHarness entries (none when absent or invalid) and why they are invalid. */
export interface HarnessConfiguration { groupHarness?: readonly GroupHarnessEntry[] | undefined; groupHarnessError?: string | null | undefined }
export function harnessWiring(load: () => Promise<HarnessConfiguration>): HarnessWiring {
  const all = async () => [...((await load()).groupHarness ?? [])];
  return {
    entries: async () => {
      const loaded = await load();
      if (loaded.groupHarnessError) throw new Error(loaded.groupHarnessError);
      return (loaded.groupHarness ?? []).filter(entry => entry.enabled);
    },
    sendGate: async projectId => sendGateModeOf(await all(), projectId),
    gateSettings: async (projectId, groupId) => gateSettingsOf(await all(), projectId, groupId),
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
