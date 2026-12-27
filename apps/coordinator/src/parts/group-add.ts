// The list of the groups (微信群), and adding one: what the web server is given for it. The names are main.ts's own.
import { readdir } from "node:fs/promises";
import { loadIntegrations } from "../configuration.js";
import { readMessageGroupRoster } from "@evoloop/adapter-postgres/message-groups";
import { PgGroupAddPlans } from "@evoloop/adapter-postgres/group-add";
import { lineRecipientBinding, lineRecipientConfig } from "../session-line/recipient.js";
import type { ServerOptions, Shared } from "./shared.js";

export const groupAddRoutes = ({ pool, uow, clock, currentIdentity, sessionLineBusinessActor }:
  Pick<Shared, "pool" | "uow" | "clock" | "currentIdentity" | "sessionLineBusinessActor">) => ({
  messageGroups: projectId => readMessageGroupRoster(pool, projectId),
  // Adding a group in a few lines: the private files are read, never written; each step evoLoop takes goes through POST /api/commands.
  groupAdd: {
    store: projectId => new PgGroupAddPlans(pool, projectId),
    roster: async projectId => (await readMessageGroupRoster(pool, projectId)).items,
    teamNow: projectId => uow.read(projectId, async reader => await reader.team?.current() ?? null),
    owner: async projectId => (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).projectOwners.find(owner => owner.projectId === projectId)?.actorId ?? null,
    harness: async projectId => {
      const entry = (await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE)).groupHarness?.find(value => value.projectId === projectId);
      return entry ? { actorId: entry.actorId, enabled: entry.enabled, mode: entry.mode, groups: entry.groups.map(group => ({ groupId: group.groupId, owners: group.owners.map(owner => ({ label: owner.label })) })) } : null;
    },
    runtimeGranted: async (projectId, actorId, session) => {
      const current = await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
      return current.hasRuntimeGrant({ projectId, actorId, roleId: session.roleId, authorizationScope: session.authorizationScope, cwd: session.cwd,
        sandbox: "danger-full-access", model: session.model, approvalPolicy: "never" }) && await current.allowedRuntimeCwd(projectId, session.cwd);
    },
    directory: async cwd => {
      try { return (await readdir(cwd)).length ? "not-empty" : "empty"; }
      catch (error) { if ((error as { code?: string }).code === "ENOENT") return "missing"; throw error; }
    },
    identitySessions: async (projectId, actorId) => {
      const entry = (await currentIdentity()).find(value => value.actorId === actorId && value.projectIds.includes(projectId));
      return entry ? entry.sessionIds ?? null : "missing";
    },
    signer: sessionLineBusinessActor,
    signing: async (projectId, sessionId) => {
      const row = (await pool.query(`SELECT s.role_id, s.actor_id, (SELECT count(*)::int FROM runtime_session o WHERE o.project_id=s.project_id AND o.role_id=s.role_id
        AND o.state<>'closed') AS live FROM runtime_session s WHERE s.project_id=$1 AND s.session_id=$2`, [projectId, sessionId])).rows[0];
      if (!row) return { how: "none", command: null };
      const configured = await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
      const materialCli = configured.runtime?.enabled ? configured.runtime.materialCli : [];
      const binding = lineRecipientBinding({ projectId, id: sessionId, roleId: row.role_id, actorId: row.actor_id },
        lineRecipientConfig(configured), row.live);
      if (binding.unresolved !== undefined) return { how: "none", command: null };
      const own = binding.how.startsWith("its own");
      // The CLI command of the entry it signs with: a new Session of the same Role signs through the same command.
      const entry = materialCli.find(e => e.projectId === projectId && e.sessionActorId === row.actor_id && e.taskId === undefined
        && (own ? e.sessionId === sessionId : e.sessionId === undefined && e.roleId === row.role_id));
      return { how: own ? "own" : "role", command: entry?.command ?? null };
    },
    ownSigningEntry: async (projectId, sessionId, sessionActorId) => {
      const configured = await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
      return (configured.runtime?.enabled ? configured.runtime.materialCli : []).find(entry => entry.projectId === projectId && entry.sessionId === sessionId
        && entry.sessionActorId === sessionActorId && entry.taskId === undefined)?.cliActorId ?? null;
    },
    now: clock.now,
  },
}) satisfies Partial<ServerOptions>;
