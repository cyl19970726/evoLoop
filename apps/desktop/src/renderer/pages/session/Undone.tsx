/** What was taken back, said at the foot of the conversation: it still ends on what the agent said it had done. The service keeps what can be put back, so
 * nothing is remembered here: the line stands as long as that is offered. That ends once it is put back, or with a later Turn that changes files;
 * files changed by hand since do not end it. */
import { useSceneRead } from "../../data/hooks";
import { useEvery } from "../scene/steady";

export function Undone({ sessionId }: { sessionId: string }) {
  const { data, error, again } = useSceneRead(sessionId, { name: "changes", range: "uncommitted" });
  // A failed reading says nothing, and is asked again.
  useEvery(!!error, again);
  const restore = !error && data && !data.unavailable && data.tree && !data.undo.available ? data.undo.restore : null;
  return restore ? <p role="status" className="pb-1.5 text-small">已撤销 {restore.files} 个文件</p> : null;
}
