/** The right half of a Session's page as the application puts it there: preview, changes, terminal, files and pull request. */
import type { SceneProps } from "../session/slot";
import { useBridgeIO } from "./bridge";
import { SceneIOProvider } from "./io";
import { SceneView } from "./SceneView";

export function Scene(props: SceneProps) {
  return <SceneIOProvider value={useBridgeIO(props.sessionId, props.own)}><SceneView {...props} /></SceneIOProvider>;
}
