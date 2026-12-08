import type { ConsumerObservation } from "@evoloop/contracts";

export { observationResultLabel } from "../../shared/taskStatus";
export const observerKindLabel = { human: "登记为人类", agent: "登记为智能体" } as const;

export function observationsForDelivery(observations: ConsumerObservation[], deliveryId: string): ConsumerObservation[] {
  return observations.filter(item => item.deliveryId === deliveryId);
}
