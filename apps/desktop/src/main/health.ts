import type { HostHealth } from "../shared/health";
import type { Api } from "./api";

const amount = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
const states = ["ok", "none", "never", "unknown"] as const;

/** `/health` is of the service and not of a project, and says more than this. What makes no sense in it is not known: never good, and never bad. */
export async function readHealth(api: Api): Promise<HostHealth> {
  const { disk, backup } = await api.read<{ disk?: Record<string, unknown> | null; backup?: Record<string, unknown> | null }>("/health");
  const state = states.find(one => one === backup?.state) ?? "unknown", good = typeof backup?.lastGoodAt === "string" && Number.isFinite(Date.parse(backup.lastGoodAt)) ? backup.lastGoodAt : null;
  return {
    disk: disk ? { freeBytes: amount(disk.freeBytes), minimumBytes: amount(disk.minimumBytes) } : null,
    backup: !backup ? null : state === "ok" ? { state: good ? "ok" : "unknown", lastGoodAt: good } : { state, lastGoodAt: null },
  };
}
