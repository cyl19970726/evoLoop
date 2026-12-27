/** What was read of one day, while that day is today. */
import { useEffect } from "react";
import type { Snapshot } from "../../../shared/bridge";
import { turned } from "../../../shared/day";
import type { ResourceTypes } from "../../../shared/resources";
import { ask, useLink, useResource, useSpace, useZone } from "../../data/hooks";

export function useOfToday<N extends "teamDay" | "closings">(name: N, clock: number): { read: Snapshot<ResourceTypes[N]>; /** Null: not read, or of another day. */ day: ResourceTypes[N] | null; past: boolean } {
  const { id: spaceId } = useSpace(), zone = useZone(), link = useLink().state, read = useResource(name) as Snapshot<ResourceTypes[N]>;
  // The day turned, or is counted by another zone now: nothing of it is today's. Asked again when the link comes back, as no event says so. What was
  // read by another zone says that the zone itself may have changed since it was read.
  const past = turned(read.data, clock, zone), rezoned = past && read.data?.zone !== zone;
  useEffect(() => { if (past) for (const each of rezoned ? ["zone", name] as const : [name] as const) void ask("resource.refresh", { spaceId, ref: { name: each } }); }, [past, rezoned, zone, link, spaceId, name]);
  return { read, day: past || !zone ? null : read.data, past };
}
