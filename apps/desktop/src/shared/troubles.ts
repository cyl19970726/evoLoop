/** What is wrong with how the engine works in a Session, as the service says it (docs/architecture/codex-integration.md, 引擎跑歪了). It is said in the service's own words. */
import type { ProjectSessionState } from "@evoloop/contracts/project-events";
import type { SessionTrouble } from "@evoloop/contracts/session-observation";

/** Compacting in circles ends with its Turn. The end is known here before the list is read again, so it goes with the state, not with the list. */
const goesOn = (trouble: SessionTrouble, state: ProjectSessionState | null) => trouble.kind !== "compacting_in_circles" || state === "working";

/** What still holds now. With no connection nothing is known to be going on, and nothing is said to be wrong with it. */
export const troublesNow = (of: { state: ProjectSessionState | null; troubles?: readonly SessionTrouble[] | undefined }, offline: boolean): SessionTrouble[] =>
  offline ? [] : of.troubles?.filter(trouble => goesOn(trouble, of.state)) ?? [];

/** It works and gets nowhere: the one trouble that makes an agent look stuck. */
export const circling = (of: { state: ProjectSessionState | null; troubles?: readonly SessionTrouble[] | undefined }, offline: boolean): SessionTrouble | null =>
  troublesNow(of, offline).find(trouble => trouble.kind === "compacting_in_circles") ?? null;

/** The same, with nothing said to be wrong with any of them. */
export const withoutTroubles = <T extends { troubles?: readonly SessionTrouble[] | undefined }>(items: readonly T[]): T[] =>
  items.map(item => { const { troubles: _, ...rest } = item; return rest as T; });
