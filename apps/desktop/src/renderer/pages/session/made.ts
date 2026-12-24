/** Sessions the service has just answered with, so that their page opens before the list of them has been read again. */
import type { OwnSession } from "@evoloop/contracts/own-sessions";

export const justMade = new Map<string, OwnSession>();
/** Words changed after a first send that had made its session after all: not sent, and where they are now (that session's box, or still the new one's). */
export const notSent = new Map<string, "box" | "new">();
