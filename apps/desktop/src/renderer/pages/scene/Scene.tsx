/** The right half of a Session's page as the application puts it there: preview, changes, terminal, files and pull request. */
import type { SceneProps } from "../session/slot";
import { useBridgeIO } from "./bridge";
import { SceneIOProvider } from "./io";
import type { Tabbed } from "./narrow";
import { SceneView, type WorkAt } from "./SceneView";
import { Work } from "./Work";

/**
 * The conversation beside the right side, in a row that is a `@container relative`. Widened, it gives way altogether where it could not leave the
 * right side the list of files and 360 for one: it stays laid out, unseen, so that it is where it was left.
 */
export const besideScene = (open: boolean, wide: boolean): string => !open ? "flex-1"
  : wide ? "w-[320px] flex-none @max-[892px]:invisible @max-[892px]:absolute @max-[892px]:inset-y-0 @max-[892px]:left-0" : "w-2/5 min-w-[320px] flex-none";

export function Scene(props: SceneProps & { tabbed?: Tabbed | undefined }) {
  const { own } = props;
  const workPanel = own?.work ? (at: WorkAt) => <Work own={own} work={own.work!} {...at} onOpenTask={props.onOpenTask} onOpenAgent={props.onOpenAgent} /> : undefined;
  return <SceneIOProvider value={useBridgeIO(props.sessionId, own)}><SceneView {...props} workPanel={workPanel} /></SceneIOProvider>;
}
