/** What was taken and no page has seen read back: a Task nobody opens again is read here, so that its records do not stay for good. */
import { useEffect } from "react";
import { useResource, useSpace } from "../../data/hooks";
import { isOver } from "./kept";
import { useTakenRecords, type Taken } from "./send";

export function SweepTaken() {
  const [tasks, clear] = useTakenRecords();
  return <>{tasks.map(([taskId, records]) => <Swept key={taskId} taskId={taskId} records={records} clear={clear} />)}</>;
}

function Swept({ taskId, records, clear }: { taskId: string; records: Taken[]; clear: (key: string) => void }) {
  const { actorId: me } = useSpace();
  const { data, error, freshness } = useResource("task", taskId);
  useEffect(() => {
    // Gone, or no longer the person's to read: there is nothing to wait for.
    const gone = error?.code === "HTTP_404" || error?.code === "FORBIDDEN";
    for (const { key, said } of records) if (gone || data && isOver(key, said, data, me, freshness === "current")) clear(key);
  }, [data, error, freshness, records, me, clear]);
  return null;
}
