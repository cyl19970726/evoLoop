import { hostname } from "node:os";
import { randomUUID } from "node:crypto";
import { seatSessionIn } from "../scene/compose.js";
import { loadIntegrations } from "../configuration.js";
import { PgTerminals } from "@evoloop/adapter-postgres/terminal";
import { checkAccess, type GateDeps } from "../terminal/gate.js";
import { TerminalManager } from "../terminal/manager.js";
import { loadPty } from "../terminal/pty.js";
import { endProcesses, listProcesses } from "../terminal/processes.js";
import { realPortDeps } from "../terminal/tunnel.js";
import type { TerminalRouteDeps } from "../terminal/routes.js";
import type { Shared } from "./shared.js";

// The owner's terminals on Sessions they opened, and the preview tunnel (terminal/): off unless the project's own-Session settings turn them
// on. Which Session the owner opened, and its working directory, come from own Sessions (the service further down); the preview also takes
// a team seat's current main Session, in the directory the scene says it is at work in.
export function ownerTerminals({ pool, lease, clock, currentIdentity, configuredOwner, scene, databaseUrl, port, pagesPort, terminalOwnSession }:
  Pick<Shared, "pool" | "lease" | "clock" | "currentIdentity" | "configuredOwner" | "scene"> &
  { databaseUrl: string; port: number; pagesPort: number | null; terminalOwnSession: GateDeps["ownSession"] }) {
  const terminalGate: GateDeps = {
    identities: currentIdentity,
    owner: configuredOwner,
    settings: async projectId => {
      const own = (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).ownSessions;
      const entry = own?.projects.find(value => value.projectId === projectId);
      return entry ? { terminal: entry.terminal === true } : null;
    },
    ownSession: terminalOwnSession,
    seatSession: seatSessionIn(pool, scene),
    canWrite: lease.canWrite,
  };
  const terminalManager = new TerminalManager({ pty: loadPty, store: new PgTerminals(pool), host: hostname(), env: process.env, now: clock.now, ids: randomUUID,
    listProcesses: () => listProcesses(), endProcesses: targets => endProcesses(targets),
    // The scene is told the owner is at work in a terminal (a line typed) and done (the prompt back): what they change then is theirs.
    activity: (projectId, sessionId, terminalId, active) => scene.terminalActive(projectId, sessionId, terminalId, active),
    stillAllowed: async (projectId, sessionId, actorId) => { const access = await checkAccess(terminalGate, "terminal", projectId, sessionId, actorId); return "status" in access ? access.reason : null; },
    onError: (error, context) => console.error(`Terminal ${context} failed: ${error instanceof Error ? error.message.slice(0, 200) : "unknown"}`) });
  const databasePort = (() => { try { return Number(new URL(databaseUrl).port || "5432"); } catch { return 5432; } })();
  const terminals: TerminalRouteDeps = { gate: terminalGate, manager: terminalManager,
    ports: realPortDeps(() => new Set([port, databasePort, ...(pagesPort !== null ? [pagesPort] : [])])),
    log: event => console.log(JSON.stringify({ at: clock.now(), ...event })) };
  if (lease.canWrite()) void terminalManager.recoverAfterRestart().then(n => { if (n) console.log(`Terminals: ${n} left open by a stopped service, their processes ended.`); })
    .catch(error => console.error(`Terminals after restart: ${error instanceof Error ? error.message.slice(0, 200) : "unknown"}`));
  terminalManager.start();
  return { terminalManager, terminals };
}
