/** The names of this computer that a service's address may have. */
export const loopback: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** A service on this computer: reached without any network. */
export const isLocal = (origin: string): boolean => loopback.has(new URL(origin).hostname);
