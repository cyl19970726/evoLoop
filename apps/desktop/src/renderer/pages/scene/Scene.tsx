/** The right half of a Session's page as the application puts it there: preview, changes, terminal, files and pull request. */
import type { SceneProps } from "../session/slot";
import { useBridgeIO } from "./bridge";
import { SceneIOProvider } from "./io";
import { SceneView, type WorkAt } from "./SceneView";
import { Work } from "./Work";

export function Scene(props: SceneProps) {
  const { own } = props;
  const workPanel = own?.work ? (at: WorkAt) => <Work own={own} work={own.work!} {...at} onOpenTask={props.onOpenTask} onOpenAgent={props.onOpenAgent} /> : undefined;
  return <SceneIOProvider value={useBridgeIO(props.sessionId, own)}><SceneView {...props} workPanel={workPanel} /></SceneIOProvider>;
}
