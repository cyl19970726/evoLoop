/** How the pull requests of a Task stand, for every page that says it. */
import { useEffect } from "react";
import type { TaskDetail } from "@evoloop/contracts";
import { pullRequestNumberOf, type PullRequestsView } from "@evoloop/contracts/pull-requests";
import type { Snapshot } from "../../../shared/bridge";
import { ask, useLink, useResourceIf, useSpace } from "../../data/hooks";
import { useTrust } from "../trust";

/** The numbers the hand-ins of it name. */
const named = (detail: TaskDetail): number[] => [...new Set([
  ...(detail.deliveries ?? []).flatMap(delivery => [delivery, ...delivery.parts ?? []].map(held => pullRequestNumberOf(held.artifactRef))),
  detail.completion?.pullRequest ?? null,
].filter((number): number is number => number !== null))];

/**
 * No event tells of a check or a merge: asked again while it is looked at, once a minute. What is still held of a reading that could not be had again
 * is of then: each is taken as one the service failed to read. Where nothing was had at all, each one the hand-ins name is one not read.
 * `detail`: null for a Task with no pull request to ask after.
 */
export function usePulls(detail: TaskDetail | null, now: number): { read: Snapshot<PullRequestsView>; pulls: PullRequestsView | null } {
  const { id: spaceId } = useSpace(), online = useLink().state === "online", taskId = detail?.task.id ?? null;
  const read = useResourceIf("taskPullRequests", taskId), lost = useTrust(read) === "old";
  const readAt = read.readAt ? Date.parse(read.readAt) : null;
  useEffect(() => {
    if (taskId !== null && online && readAt !== null && Date.now() - readAt > 50_000) void ask("resource.refresh", { spaceId, ref: { name: "taskPullRequests", id: taskId } });
    // Also when the reading itself arrives: what the main process held may be old already.
  }, [now, readAt, taskId, online, spaceId]); // eslint-disable-line react-hooks/exhaustive-deps
  const unread = (number: number) => ({ number, snapshot: null, fetchedAt: "", stale: true, error: null });
  const pulls = read.data ? lost ? { ...read.data, items: read.data.items.map(item => ({ ...item, stale: true })) } : read.data
    : lost && detail ? { projectId: detail.revision.projectId, items: named(detail).map(unread), note: null } : null;
  return { read, pulls };
}
