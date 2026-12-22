// How the coordinator's entry point (main.ts) reads the private groupHarness configuration for the harness: which entries the pump runs, how
// often it runs, the send gate's mode, and the harness part of a group assistant's Turn context. Kept here so the wiring is tested: with no
// groupHarness entry, or only disabled ones, none of these touches a harness table or changes a Turn's context.
import type { HarnessContextStore, ExtraLines } from "./context.js";
import { withHarnessContext } from "./context.js";
import type { GroupHarnessEntry } from "./configuration.js";
import { sendGateModeOf, type SendGateMode } from "./outbound.js";

/** The pump's longest wait between rounds: each enabled entry may ask for a shorter one. */
export const HARNESS_MAX_POLL_MS = 15_000;
/** A message about to be processed, as the message pump gives it. */
export interface HarnessMessage { projectId: string; target: { kind: string; sessionId?: string | undefined } }

export interface HarnessWiring {
  /** The enabled entries, read again each round. */
  entries(): Promise<GroupHarnessEntry[]>;
  /** The send gate's mode for one project. */
  sendGate(projectId: string): Promise<SendGateMode>;
  /**
   * The Role context of an owned Session's Turn with the harness part after it. Anything but an owned Session is left alone without reading
   * the configuration; with no enabled entry for the project the store is never asked.
   */
  roleContext(message: HarnessMessage, base: string | null, store: (projectId: string) => HarnessContextStore,
    extra: (projectId: string, sessionId: string) => ExtraLines): Promise<string | null>;
}

/** `load` reads the groupHarness array of the private integrations file (undefined when the file has none). */
export function harnessWiring(load: () => Promise<readonly GroupHarnessEntry[] | undefined>): HarnessWiring {
  const all = async () => [...(await load() ?? [])];
  return {
    entries: async () => (await all()).filter(entry => entry.enabled),
    sendGate: async projectId => sendGateModeOf(await all(), projectId),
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
