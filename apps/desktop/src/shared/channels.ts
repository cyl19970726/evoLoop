/** Channel names between the preload script and the main process. Apart from bridge.ts so the preload script stays a few hundred bytes. */
export const channels = { request: "evoloop:request", subscribe: "evoloop:subscribe", unsubscribe: "evoloop:unsubscribe", push: "evoloop:push", search: "evoloop:search" } as const;
