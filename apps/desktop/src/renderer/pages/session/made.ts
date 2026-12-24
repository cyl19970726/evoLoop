/** Sessions the service has just answered with, so that their page opens before the list of them has been read again. */
import type { OwnSession } from "@evoloop/contracts/own-sessions";

export const justMade = new Map<string, OwnSession>();
