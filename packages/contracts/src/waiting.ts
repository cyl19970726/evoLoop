/** What nobody has taken up for this long has waited too long. One line for the whole product. */
const TOO_LONG_MS = 30 * 60_000;
export const waitsTooLong = (since: string, now: string): boolean => Date.parse(now) - Date.parse(since) > TOO_LONG_MS;
