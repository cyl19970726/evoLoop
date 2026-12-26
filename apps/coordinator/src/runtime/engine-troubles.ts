import { redactSecrets, unknownModel } from "@evoloop/adapter-codex-app-server";
import type { RuntimeEvent, RuntimeSessionRecord } from "@evoloop/contracts/runtime";
import type { SessionTrouble } from "@evoloop/contracts/session-observation";

interface Engine {
  onEvent(listener: (event: RuntimeEvent) => void): () => void;
  onDisconnect(listener: (reason: string) => void): () => void;
  nativeInputConnectionId?(): string | null;
}
interface Turn {
  id: string;
  /** Somebody said something in it. A Turn that only compacts has none, and the engine never says there that it does not know the model. */
  spoken: boolean;
  compacting: boolean;
  /** When the last compaction ended that no request has followed yet. */
  compactedAt: string | null;
  /** Compactions in a row that left the window this full. */
  full: { since: string; times: number; percent: number } | null;
}
interface Watched {
  projectId: string; sessionId: string; connectionId: string;
  model: { name: string | null; since: string } | null;
  /** The engine has said since the last Turn ended that it does not know the model. It says so before the Turn's own `turn/started`. */
  warned: boolean;
  turn: Turn | null;
}
/** Normal work leaves about half the window free after compacting; work that goes in circles leaves a tenth or less. */
const FULL = 0.75;
const heard = new Set(["turn/started", "turn/completed", "item/started", "item/completed", "thread/tokenUsage/updated", "warning"]);
const object = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const positive = (value: unknown): number => typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
const keyOf = (projectId: string, sessionId: string) => `${projectId}:${sessionId}`;

function take(watched: Watched, method: string, params: Record<string, unknown>, turnId: string | undefined, at: string): void {
  if (method === "warning") {
    const model = unknownModel(params.message);
    if (model === undefined) return;
    watched.warned = true;
    if (!watched.model || watched.model.name !== model) watched.model = { name: model, since: at };
    return;
  }
  if (!turnId) return;
  if (method === "turn/completed") {
    const turn = watched.turn?.id === turnId ? watched.turn : null;
    if (turn?.spoken && !watched.warned && object(params.turn)?.status !== "interrupted") watched.model = null;
    watched.warned = false;
    if (turn) watched.turn = null;
    return;
  }
  if (watched.turn?.id !== turnId) watched.turn = { id: turnId, spoken: false, compacting: false, compactedAt: null, full: null };
  const turn = watched.turn;
  if (method === "thread/tokenUsage/updated") {
    // While it compacts the engine reports the old number again and what compacting used, and a zero just before the end.
    const usage = object(params.tokenUsage), input = positive(object(usage?.last)?.inputTokens), window = positive(usage?.modelContextWindow);
    if (!turn.compactedAt || turn.compacting || !input) return;
    const share = window ? input / window : 0;
    turn.full = share >= FULL ? { since: turn.full?.since ?? turn.compactedAt, times: (turn.full?.times ?? 0) + 1, percent: Math.min(100, Math.round(share * 100)) } : null;
    turn.compactedAt = null;
    return;
  }
  const type = object(params.item)?.type;
  if (type === "userMessage") turn.spoken = true;
  // One that fails is started and never completed.
  if (type === "contextCompaction") {
    turn.compacting = method === "item/started";
    if (!turn.compacting) turn.compactedAt = at;
  }
}

function troublesOf({ turn, model }: Watched): SessionTrouble[] {
  const troubles: SessionTrouble[] = [];
  if (turn?.full && turn.full.times >= 2) troubles.push({ kind: "compacting_in_circles", ...turn.full,
    words: `在原地打转：记忆压缩了 ${turn.full.times} 次，每次压完还占 ${turn.full.percent}%，读几样就又满了。` });
  if (model) troubles.push({ kind: "model_unknown", since: model.since, words: "引擎认不出现在用的型号，按默认设置在跑，可能变慢或出错。", ...(model.name ? { model: model.name } : {}) });
  return troubles;
}

/**
 * What the Codex engine says about itself that a person should know (docs/architecture/codex-integration.md, 引擎跑歪了). In the memory of this
 * process only and only for the engine connection of now: what an engine before it said is never shown. It reports, and stops nothing.
 */
export class EngineTroubles {
  private runtime: Engine | null = null;
  private off: Array<() => void> = [];
  private readonly sessions = new Map<string, Watched>();
  private readonly untold = new Map<string, { projectId: string; sessionId: string }>();
  private telling: Promise<void> | null = null;
  constructor(private readonly deps: { canWrite(): boolean; now(): string;
    /** Tells whoever looks at this Session to read it again. */
    announce(projectId: string, sessionId: string): Promise<void>; log(line: string): void }) {}

  /** Also when only the other engine was replaced: then this one's connection is the same, and what is known about it stays. */
  attach(runtime: Engine): void {
    this.detach(); this.runtime = runtime;
    this.off = [runtime.onEvent(event => this.observe(event)), runtime.onDisconnect(() => this.forgetOld())];
    this.forgetOld();
  }
  of(projectId: string, sessionId: string): SessionTrouble[] {
    const watched = this.sessions.get(keyOf(projectId, sessionId));
    return watched && watched.connectionId === this.connection() ? troublesOf(watched) : [];
  }
  /** Every Session of a project something is wrong in now, and the engine connection all of it was heard on. */
  now(projectId: string): { connectionId: string | null; sessions: Array<{ sessionId: string; troubles: SessionTrouble[] }> } {
    return { connectionId: this.connection(), sessions: [...this.sessions.values()].filter(watched => watched.projectId === projectId)
      .map(({ sessionId }) => ({ sessionId, troubles: this.of(projectId, sessionId) })).filter(({ troubles }) => troubles.length) };
  }
  /** How many Sessions have each trouble now. */
  counts(): Record<SessionTrouble["kind"], number> {
    const counts = { model_unknown: 0, compacting_in_circles: 0 };
    for (const { projectId, sessionId } of this.sessions.values()) for (const { kind } of this.of(projectId, sessionId)) counts[kind] += 1;
    return counts;
  }
  /** Each round of the runner: what is over is let go, and what could not be told before is told. */
  async pump(projectId: string, sessions: Array<Pick<RuntimeSessionRecord, "id" | "state">>): Promise<void> {
    const connectionId = this.connection();
    this.forget(watched => watched.connectionId !== connectionId || watched.projectId === projectId
      && sessions.some(({ id, state }) => id === watched.sessionId && (state === "closing" || state === "closed")));
    await this.tell();
  }
  async drain(): Promise<void> { await this.telling; }
  /** What was known ends with this process, and nobody would tell the readers later. */
  async stop(): Promise<void> { this.detach(); this.runtime = null; this.forgetOld(); await this.drain(); await this.tell(); }

  private detach(): void { for (const off of this.off) off(); this.off = []; }
  private connection(): string | null { return this.runtime?.nativeInputConnectionId?.() ?? null; }
  private observe(event: RuntimeEvent): void {
    if (!heard.has(event.method)) return;
    const params = object(event.params) ?? {}, connectionId = this.connection();
    if (event.method === "warning" && typeof params.message === "string" && params.message) this.deps.log(`Engine warning: ${redactSecrets(params.message.slice(0, 4000)).slice(0, 1000)}`);
    if (!connectionId || !event.projectId || !event.sessionId) return;
    this.forgetOld();
    const { projectId, sessionId } = event, key = keyOf(projectId, sessionId);
    const watched = this.sessions.get(key) ?? { projectId, sessionId, connectionId, model: null, warned: false, turn: null };
    const before = JSON.stringify(troublesOf(watched));
    take(watched, event.method, params, event.turnId, this.deps.now());
    this.sessions.set(key, watched);
    if (JSON.stringify(troublesOf(watched)) !== before) this.changed(watched);
  }
  private forgetOld(): void {
    const connectionId = this.connection();
    this.forget(watched => watched.connectionId !== connectionId);
  }
  /** Whoever was shown a trouble is told that it is gone. */
  private forget(over: (watched: Watched) => boolean): void {
    for (const [key, watched] of this.sessions) if (over(watched)) {
      this.sessions.delete(key);
      if (troublesOf(watched).length) this.changed(watched);
    }
  }
  private changed({ projectId, sessionId }: Watched): void { this.untold.set(keyOf(projectId, sessionId), { projectId, sessionId }); void this.tell(); }
  private tell(): Promise<void> {
    return this.telling ??= (async () => {
      for (const [key, { projectId, sessionId }] of this.untold) {
        if (!this.deps.canWrite()) return;
        // Taken out first: what changes while this is being told is told again.
        this.untold.delete(key);
        try { await this.deps.announce(projectId, sessionId); }
        catch { this.untold.set(key, { projectId, sessionId }); return; }
      }
    })().finally(() => { this.telling = null; });
  }
}
