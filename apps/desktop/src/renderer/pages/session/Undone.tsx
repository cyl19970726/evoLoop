/** What was taken back in a session of one's own. A service that lists the undos (`undos`) has each said in the conversation where it happened, and it
 * stays there while the service still lists it: for 7 days, and until the session is over. An older one says only what can be put back, and that at the foot, under what the agent said it had done: the service keeps it, so
 * nothing is remembered here, and the line ends once it is put back or with a later Turn that changes files; files changed by hand since do not end
 * it. */
import { useMemo, useState, type ReactNode } from "react";
import type { SceneUndoDone } from "@evoloop/contracts/scene";
import { useSceneRead } from "../../data/hooks";
import { useEvery } from "../scene/steady";
import type { Receipt } from "../agent/rows";

/** `read` false where there is no directory to look at. */
export function useUndone(sessionId: string, read: boolean, working: boolean): { marks: readonly Receipt[] | undefined; foot: ReactNode; /** What the foot says, for the strip on the box. */ words: string | null } {
  // While it works nothing is taken back or put back: the directory is looked at for this only until the list is in hand.
  const [held, setHeld] = useState<{ undos: SceneUndoDone[] | undefined } | null>(null);
  const { data, error, again } = useSceneRead(sessionId, read && (!working || !held) ? { name: "changes", range: "uncommitted" } : null);
  if (data && (!held || held.undos !== data.undos)) setHeld({ undos: data.undos });
  // A failed reading says nothing of what can be put back, and is asked again. What was taken back before it stays said.
  useEvery(!!error, again);
  const undos = data ? data.undos : held?.undos;
  const marks = useMemo(() => undos?.map(undo => ({ id: `undo:${undo.undoId}`, at: undo.at, question: "", answer: "",
    undone: { files: undo.files, restored: undo.restored?.files ?? null } })), [undos]);
  const restore = !marks && !error && data && !data.unavailable && data.tree && !data.undo.available ? data.undo.restore : null;
  const words = restore ? `已撤销 ${restore.files} 个文件` : null;
  return { marks, words, foot: words ? <p role="status" className="pb-1.5 text-small">{words}</p> : null };
}
