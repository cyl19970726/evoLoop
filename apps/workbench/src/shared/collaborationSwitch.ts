// Whether this deployment has the external collaboration sync (the capability key `feishu`) switched on. The signal is the service's own
// judgment (`GET /projects/:id/capabilities`), the same read 项目设置 › 当前能力 shows. Where the whole service has it off, the page takes no
// place: no entry in the account menu, no row in the capability list, no link from 结果未知的操作, and the old address says so in plain words
// without naming the product. Where it is on, even if this project has not configured it yet, everything is listed as before.
// Kept free of the page's own modules: the shell loads this on every page, so it only touches the small shared reads.
import type { ProjectCapabilitiesView, ProjectCapability } from "./api";
import { useProjectCapabilities } from "./projectConfiguration";

/** on: the service has it; off: the whole service has it switched off; reading: not read yet; unknown: the read failed or the service cannot say. */
export type CollaborationSwitch = "on" | "off" | "reading" | "unknown";

/** The capability's row when the whole service has the sync off (not when only this project lacks a grant). */
export const collaborationOffByService = (item: Pick<ProjectCapability, "key" | "state" | "reason">): boolean =>
  item.key === "feishu" && item.state === "not_configured" && item.reason === "feishu_disabled";

export function collaborationSwitchIn(view: ProjectCapabilitiesView): Exclude<CollaborationSwitch, "reading"> {
  if (view.status !== "available") return "unknown";
  const item = view.items.find(entry => entry.key === "feishu");
  // A service that does not list the capability at all has nothing to open.
  return !item || collaborationOffByService(item) ? "off" : "on";
}

/** The capability rows a page lists: the sync's row is left out where the whole service has it off. */
export const listedCapabilities = <T extends Pick<ProjectCapability, "key" | "state" | "reason">>(items: readonly T[]): T[] =>
  items.filter(item => !collaborationOffByService(item));

export function useCollaborationSwitch(projectId: string, enabled: boolean): { state: CollaborationSwitch; reread(): void; rereading: boolean } {
  const read = useProjectCapabilities(projectId, { enabled: enabled && !!projectId, retry: false });
  const state: CollaborationSwitch = read.data ? collaborationSwitchIn(read.data) : read.isError ? "unknown" : "reading";
  return { state, reread: () => void read.refetch(), rereading: read.isFetching };
}
