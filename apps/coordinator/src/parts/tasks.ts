import { mergeReviewFacts } from "../merge-review.js";
import { loadIntegrations } from "../configuration.js";
import { readWorkStatuses } from "../orchestration/work-status.js";
import { createLeaderWorkIndexReader } from "../work-management/work-index.js";
import { readPlanningSources } from "../orchestration/planning-sources.js";
import { PgTaskOrigins } from "@evoloop/adapter-postgres/task-origin";
import { recordCommandOrigin } from "../group-harness/origin-routes.js";
import type { ServerOptions, Shared } from "./shared.js";

/** What the web server is given about Tasks: how each stands, the index of them, where one came from, and the sources of its plan and of a merge. */
export const taskRoutes = ({ pool, clock, service, personsOf }: Pick<Shared, "pool" | "clock" | "service" | "personsOf">) => ({
  workStatuses: (principal, projectId, taskIds) => readWorkStatuses(pool, service, principal, projectId, taskIds),
  workIndex: createLeaderWorkIndexReader(pool, personsOf),
  recordCommandOrigin: (command, principal, headers) => recordCommandOrigin(principal, command as never, headers, projectId => new PgTaskOrigins(pool, projectId), clock.now()),
  taskOrigins: projectId => new PgTaskOrigins(pool, projectId),
  planningSources: (principal, projectId, taskId, revisionId, loopId) =>
    readPlanningSources(pool, principal, projectId, taskId, revisionId, loopId),
  mergeReviewFacts: async (projectId, repository, pr) => {
    const config = await loadIntegrations(process.env.EVOLOOP_INTEGRATIONS_FILE);
    const target = config.leaderResultNotices?.targets.find(item => item.projectId === projectId);
    return mergeReviewFacts(pool, projectId, repository, pr, target?.receiverActorId ?? null);
  },
}) satisfies Partial<ServerOptions>;
