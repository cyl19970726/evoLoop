/**
 * A place said to be wrong has to reach the author, and the service sends a delivery back only where it knows the run that made it. So the line is
 * looked at: the entry that sends it back is there, or after a while the words are said to the author here.
 */
import { useEffect } from "react";
import { ask, useResource, useSpace } from "../../data/hooks";

const wait = 4_000;

export function SentBack({ deliveryId, onAnswer }: { deliveryId: string; onAnswer: (sentBack: boolean) => void }) {
  const { id: spaceId } = useSpace();
  const lines = useResource("sessionLines").data;
  const found = !!lines?.lines.some(line => line.entries.some(entry => entry.source === "rework" && entry.reworkDeliveryId === deliveryId));
  useEffect(() => { void ask("resource.refresh", { spaceId, ref: { name: "sessionLines" } }); }, [spaceId, deliveryId]);
  useEffect(() => { if (found) onAnswer(true); }, [found, onAnswer]);
  useEffect(() => { const timer = setTimeout(() => onAnswer(false), wait); return () => clearTimeout(timer); }, [onAnswer]);
  return null;
}
