// The one judgement of an agent's state (sessionStatusPresentation.agentStatus) with the two facts read for the whole project: which pauses are open
// (运行受阻) and whether the native connection is available. The inner rail, 统筹安排 and the 团队现在 card on 今天 all call this, so the same agent never
// reads 空闲 in one place and 状态待核对 in another.
import type { ObservedSession } from "@evoloop/contracts/session-observation";
import { holdCauseLabel, holdOf } from "../../shared/providerHoldPresentation";
import { useProviderHolds } from "../../shared/providerHolds";
import { useProjectQuery } from "../../shared/query";
import { runtimeClient } from "../../shared/runtimeClient";
import { agentRowStatus, agentStatus, type AgentStatus, type AgentStatusFacts, type RowStatus } from "./sessionStatusPresentation";

export interface AgentStatusOf {
  factsOf(session: ObservedSession): AgentStatusFacts;
  statusOf(session: ObservedSession): AgentStatus;
  rowStatusOf(session: ObservedSession): RowStatus;
}

export function useAgentStatusOf(projectId: string, enabled = true): AgentStatusOf {
  const holds = useProviderHolds(projectId, enabled);
  const heldReason = (session: ObservedSession) => {
    const hold = session.runtime && session.target.kind === "owned" ? holdOf(holds.data, { id: session.target.sessionId, provider: session.runtime.provider }) : undefined;
    return hold ? holdCauseLabel(hold) : null;
  };
  // Read once for the project (the agent's page header reads the same query), so a row never says 空闲 where the header says 状态待核对.
  const runtimeStatus = useProjectQuery(projectId, ["runtime", "status"], () => runtimeClient("", projectId).status(), { retry: false, enabled });
  const runtimeAvailable = runtimeStatus.isError || typeof runtimeStatus.data?.available !== "boolean" ? null : runtimeStatus.data.available;
  const factsOf = (session: ObservedSession): AgentStatusFacts => ({ holdReason: heldReason(session), runtimeAvailable });
  return { factsOf, statusOf: session => agentStatus(session, factsOf(session)), rowStatusOf: session => agentRowStatus(session, factsOf(session)) };
}
