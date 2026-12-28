import { ownSessionScope, type OwnSessionRecord } from "@evoloop/contracts/own-session-store";
import { realPathInsideRoots } from "../hub/roots.js";
import type { OwnSessionsConfiguration } from "./config.js";
import { ownSessionOwner } from "./owner.js";

/**
 * The authorizations of own Sessions, made from their records each time the private file is read. Every entry names one
 * Session, its own Role and its own working directory, so none of them lets any other Session do anything new.
 */
export interface OwnSessionActor { projectId: string; sessionId: string; actorId: string }
export interface OwnSessionEntries {
  runtime: Array<{ projectId: string; actorId: string; roleId: string; authorizationScope: string; cwd: string;
    sandbox: "read-only" | "workspace-write" | "danger-full-access"; approvalPolicy: "on-request" | "untrusted" | "never";
    networkAccess: boolean; model: string; models: string[] }>;
  messages: Array<{ enabled: boolean; senderKind: "hub" | "local"; maxTurns?: number; projectId: string; sessionId: string; senderActorId: string;
    receiverActorId: string; receiverRoleId: string; cwd: string }>;
  inputs: Array<{ projectId: string; sessionId: string; senderActorId: string; canSteer: true; canStart: true }>;
  actors: OwnSessionActor[];
  roles: Array<{ projectId: string; roleId: string }>;
}
export async function ownSessionEntries(input: {
  config: OwnSessionsConfiguration | undefined; projectOwners: ReadonlyArray<{ projectId: string; actorId: string }>;
  sessions: readonly OwnSessionRecord[]; roots: readonly string[] | null;
}): Promise<OwnSessionEntries> {
  const entries: OwnSessionEntries = { runtime: [], messages: [], inputs: [], actors: [], roles: [] };
  for (const session of input.sessions) {
    const project = input.config?.projects.find(value => value.projectId === session.projectId);
    // A project that stopped offering own Sessions, or changed owner, keeps none of these rights.
    if (!project || ownSessionOwner(session.projectId, project, input.projectOwners) !== session.owner) continue;
    // Checked here rather than with the file's own directories: a worktree that is gone or outside the machine's roots
    // loses its entries, and the rest of the configuration still loads.
    if (input.roots && !await realPathInsideRoots(input.roots, session.cwd)) continue;
    entries.runtime.push({ projectId: session.projectId, actorId: session.owner, roleId: session.roleId,
      authorizationScope: ownSessionScope(session.id), cwd: session.cwd, sandbox: "danger-full-access", approvalPolicy: "never",
      networkAccess: true, model: session.model,
      // What it may be changed to: the project's models of its own engine; and what it goes back to when the engine does not take one, offered or not.
      models: [...new Set([...project.models.filter(value => value.runtime === session.runtime).map(value => value.model), ...(session.modelChange ? [session.modelChange.from.model] : [])])] });
    if (!entries.roles.some(value => value.projectId === session.projectId && value.roleId === session.roleId))
      entries.roles.push({ projectId: session.projectId, roleId: session.roleId });
    entries.actors.push({ projectId: session.projectId, sessionId: session.sessionId, actorId: project.actorId });
    if (session.state === "ended") continue;
    entries.messages.push({ enabled: true, senderKind: "local", projectId: session.projectId, sessionId: session.sessionId, senderActorId: session.owner,
      receiverActorId: project.actorId, receiverRoleId: session.roleId, cwd: session.cwd });
    entries.inputs.push({ projectId: session.projectId, sessionId: session.sessionId, senderActorId: session.owner, canSteer: true, canStart: true });
  }
  return entries;
}
