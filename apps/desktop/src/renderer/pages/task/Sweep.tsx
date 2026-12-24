/** What was taken and no page has seen read back: a Task nobody opens again is read here, so that its records do not stay for good. */
import { useCallback, useEffect, useState } from "react";
import { useResource, useSpace } from "../../data/hooks";
import { notThere } from "../trust";
import { isOver } from "./kept";
import { useTakenRecords, type Taken } from "./send";

/** So many Tasks are read at a time; the others wait their turn. */
const atOnce = 4;
const turnOf = (taskId: string, records: Taken[]) => [taskId, ...records.map(record => record.key)].join(" ");

export function SweepTaken() {
  const [tasks, clear] = useTakenRecords();
  // Looked at, and nothing more to let go of for now: it gives its place to one not looked at.
  const [looked, setLooked] = useState<ReadonlySet<string>>(new Set());
  const seen = useCallback((turn: string) => setLooked(before => before.has(turn) ? before : new Set(before).add(turn)), []);
  const waiting = tasks.map(([taskId, records]) => ({ taskId, records, done: looked.has(turnOf(taskId, records)) }));
  const read = [...waiting.filter(task => !task.done), ...waiting.filter(task => task.done)].slice(0, atOnce);
  return <>{read.map(({ taskId, records }) => <Swept key={taskId} taskId={taskId} records={records} clear={clear} seen={seen} />)}</>;
}

function Swept({ taskId, records, clear, seen }: { taskId: string; records: Taken[]; clear: (key: string) => void; seen: (turn: string) => void }) {
  const { actorId: me } = useSpace();
  const read = useResource("task", taskId), { data, freshness } = read;
  // Gone, or no longer the person's to read: there is nothing to wait for.
  const gone = notThere(read);
  useEffect(() => {
    for (const { key, said } of records) if (gone || data && isOver(key, said, data, me, freshness === "current")) clear(key);
    if (freshness === "current" || freshness === "failed") seen(turnOf(taskId, records));
  }, [taskId, data, gone, freshness, records, me, clear, seen]);
  return null;
}
