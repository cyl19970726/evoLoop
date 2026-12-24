/** The scene of one session: where each reading and each write of it goes. */
import type { SceneChangedFrame } from "@evoloop/contracts/scene";
import type { SceneRead, ScenePart, ScenePush } from "../shared/scene";
import { sceneParts } from "../shared/scene";

export function scenePath(sessionId: string, read: SceneRead): string {
  const base = `/sessions/${sessionId}`;
  switch (read.name) {
    case "changes": return `${base}/scene/changes?range=${read.range}`;
    case "tree": return `${base}/scene/tree?${new URLSearchParams({ path: read.path })}`;
    // The file is read where the chat's own file links are.
    case "file": return `${base}/files?${new URLSearchParams({ path: read.path })}`;
    case "processes": return `${base}/scene/processes`;
  }
}

/** Who looks at which session's scene. Told what to read again; holds nothing of what was read. */
export class Scenes {
  private readonly watchers = new Map<string, Set<(push: ScenePush) => void>>();
  watch(sessionId: string, listener: (push: ScenePush) => void): () => void {
    let set = this.watchers.get(sessionId);
    if (!set) this.watchers.set(sessionId, set = new Set());
    set.add(listener);
    return () => { set.delete(listener); if (!set.size && this.watchers.get(sessionId) === set) this.watchers.delete(sessionId); };
  }
  changed(frame: Pick<SceneChangedFrame, "sessionId" | "what">): void { this.tell(frame.sessionId, frame.what); }
  /** After a break nobody knows what was missed. */
  missed(): void { for (const sessionId of this.watchers.keys()) this.tell(sessionId, sceneParts); }
  private tell(sessionId: string, what: ScenePart[]): void { for (const listener of this.watchers.get(sessionId) ?? []) listener({ what }); }
}
