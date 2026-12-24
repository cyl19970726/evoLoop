/** The right half of a session page: preview, changes, terminal, files and pull request. Its tabs are not made yet. */
import type { SceneProps } from "../session/slot";

export function Scene({ sessionId }: SceneProps) {
  return <section aria-label="现场" data-session={sessionId} className="flex min-h-0 flex-1 flex-col" />;
}
