/** Several Tasks read at once: the list of a page does not say what 正在做 and 办完的 need, each Task's own record does. */
import { useMemo } from "react";
import type { TaskDetail } from "@evoloop/contracts";
import { useResources } from "../../data/hooks";

export function useTaskDetails(ids: readonly string[]): ReadonlyMap<string, TaskDetail> {
  const reads = useResources("task", ids);
  return useMemo(() => new Map([...reads].flatMap(([id, read]) => read.data ? [[id, read.data] as const] : [])), [reads]);
}
