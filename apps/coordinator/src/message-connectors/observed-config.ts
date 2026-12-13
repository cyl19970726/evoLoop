import type { VersionedConnectorRoute } from "@evoloop/contracts/message-connectors";
import type { loadIntegrations } from "../configuration.js";

type Config = Awaited<ReturnType<typeof loadIntegrations>>["messageConnectors"];
export type ObservedPolicy={applicationId:string;enabled:boolean};

/** Enrolment changes require a restart. A live switch can only stop new submissions. */
export function observedPolicy(initial:Config,current:Config,route:VersionedConnectorRoute):ObservedPolicy|null {
  const match=(config:Config)=>config?.observedReplies?.find(entry=>
    entry.conversationId===route.source.conversationId ||
    (entry.projectId===route.projectId && entry.bindingId===route.bindingId));
  const first=match(initial), next=match(current);
  if(!first&&!next)return null;
  if(!first||!next||first.applicationId!==next.applicationId ||
    initial?.gateway.executable!==current?.gateway.executable || initial?.gateway.configPath!==current?.gateway.configPath ||
    [first,next].some(entry=>entry.projectId!==route.projectId||entry.bindingId!==route.bindingId||
      entry.connectionId!==route.source.connectionId||entry.conversationId!==route.source.conversationId) ||
    route.source.provider!=="wechat" || route.mode!=="standard" || route.conversationKind!=="group")
    throw new Error("Observed reply configuration changed; reconcile the original binding");
  return {applicationId:first.applicationId,enabled:first.enabled&&next.enabled};
}
