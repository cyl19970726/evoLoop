import type { ProjectEventPage, ProjectEventRow } from "@evoloop/adapter-postgres/project-events";

export interface ProjectEventReads { head(projectId: string): Promise<number>; read(projectId: string, after: number, limit: number): Promise<ProjectEventPage> }
export interface ProjectEventSubscriber {
  /** `cursor`: everything up to here has been read, also when this subscriber may see none of the rows. */
  onRows(rows: ProjectEventRow[], cursor: number): void;
  onReset(reason: "expired" | "ahead", head: number): void;
}
interface Loop { subscribers: Set<ProjectEventSubscriber>; last: number; timer: NodeJS.Timeout | null; running: boolean; started: Promise<void> }

/**
 * The one reader of project_event for all connections of a project, as SchedEventHub is for the scheduling events: one head lookup per interval
 * while somebody is connected, one page read when it moved, and no timer and no query when nobody is.
 */
export class ProjectEventHub {
  private readonly loops = new Map<string, Loop>();
  constructor(private readonly reads: ProjectEventReads, private readonly pollMs = 1000, private readonly onError: (error: unknown) => void = () => undefined) {}

  /** `head`: the position the subscriber starts from; it receives everything after it. */
  async subscribe(projectId: string, subscriber: ProjectEventSubscriber): Promise<{ head: number; release(): void }> {
    let loop = this.loops.get(projectId);
    if (!loop) {
      // Registered before anything is awaited, so connections that arrive together share it.
      const created: Loop = { subscribers: new Set(), last: -1, timer: null, running: false, started: Promise.resolve() };
      created.started = this.reads.head(projectId).then(head => { created.last = head; });
      this.loops.set(projectId, created);
      loop = created;
    }
    const mine = loop;
    mine.subscribers.add(subscriber);
    const release = () => {
      mine.subscribers.delete(subscriber);
      if (mine.subscribers.size) return;
      if (mine.timer) clearInterval(mine.timer);
      mine.timer = null;
      if (this.loops.get(projectId) === mine) this.loops.delete(projectId);
    };
    try { await mine.started; } catch (error) { release(); throw error; }
    if (this.loops.get(projectId) === mine && !mine.timer) {
      mine.timer = setInterval(() => void this.tick(projectId), this.pollMs);
      mine.timer.unref();
    }
    return { head: mine.last, release };
  }
  activeProjects(): number { return this.loops.size; }

  async tick(projectId: string): Promise<void> {
    const loop = this.loops.get(projectId);
    if (!loop || loop.running || loop.last < 0) return;
    loop.running = true;
    try {
      if (await this.reads.head(projectId) === loop.last) return;
      for (;;) {
        const page = await this.reads.read(projectId, loop.last, 200);
        loop.last = page.cursor;
        if (page.reset) { for (const s of [...loop.subscribers]) s.onReset(page.reset, page.head); return; }
        if (page.rows.length) for (const s of [...loop.subscribers]) s.onRows(page.rows, page.cursor);
        if (!page.more) return;
      }
    } catch (error) { this.onError(error); }
    finally { loop.running = false; }
  }
}
