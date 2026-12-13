import { href, waitingAnchor } from "./routes";

export const decisionRequestAnchor = (id: string) => `${waitingAnchor}-decision-${id}`;
export const decisionRequestHref = (projectId: string, id: string) => `${href(projectId, "overview")}#${decisionRequestAnchor(id)}`;
