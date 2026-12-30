/**
 * Sessions whose readers are to read them again because of something that stands in no table: told one after the other, and what cannot be told now is
 * told with the next call.
 */
export class Untold {
  private readonly sessions = new Map<string, { projectId: string; sessionId: string }>();
  private telling: Promise<void> | null = null;
  constructor(private readonly deps: { canWrite(): boolean; /** Tells whoever looks at this Session to read it again. */ announce(projectId: string, sessionId: string): Promise<void> }) {}

  add(projectId: string, sessionId: string): void { this.sessions.set(`${projectId}:${sessionId}`, { projectId, sessionId }); void this.tell(); }
  async drain(): Promise<void> { await this.telling; }
  tell(): Promise<void> {
    return this.telling ??= (async () => {
      for (const [key, { projectId, sessionId }] of this.sessions) {
        if (!this.deps.canWrite()) return;
        // Taken out first: what changes while this is being told is told again.
        this.sessions.delete(key);
        try { await this.deps.announce(projectId, sessionId); }
        catch { this.sessions.set(key, { projectId, sessionId }); return; }
      }
    })().finally(() => { this.telling = null; });
  }
}
