/** Several Tasks read at once: the list of a page does not say what 正在做 and 办完的 need, each Task's own record does. */
import { useCallback, useEffect, useState } from "react";
import type { TaskDetail } from "@evoloop/contracts";
import { useResource } from "../../data/hooks";

function Reader({ id, onRead }: { id: string; onRead: (id: string, detail: TaskDetail) => void }) {
  const { data } = useResource("task", id);
  useEffect(() => { if (data) onRead(id, data); }, [id, data, onRead]);
  return null;
}

/** Put `readers` on the page; `details` fills as they answer. */
export function useTaskDetails(ids: readonly string[]) {
  const [details, setDetails] = useState<ReadonlyMap<string, TaskDetail>>(new Map());
  const onRead = useCallback((id: string, detail: TaskDetail) => setDetails(before => before.get(id) === detail ? before : new Map(before).set(id, detail)), []);
  return { details, readers: ids.map(id => <Reader key={id} id={id} onRead={onRead} />) };
}
