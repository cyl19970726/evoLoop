import { projectEventBeatSeconds, projectEventProtocol, type ProjectStreamFrame } from "@evoloop/contracts/project-events";
import type { Failure, LinkView } from "../shared/bridge";
import { refusal, ServiceError, type StrangerError } from "./api";
import { sseData } from "./sse";

/** What the end of the credential means for the copy on this computer (docs/architecture/project-events.md, section 6). */
export type Refused = "identity" | "project";
export interface LinkDeps {
  /** GET …/events/stream with the saved position. */
  open(after: number | null, signal: AbortSignal): Promise<Response>;
  /** The position saved in the local copy, read again before each attempt. */
  position(): number | null;
  heardAt(): string | null;
  /** Handles one frame completely, its position included, before the next one is read. */
  onFrame(frame: ProjectStreamFrame): void;
  /** Whether frames of this kind are used at all now. */
  wants?(kind: string): boolean;
  onView(view: LinkView): void;
  /** Do not come back with this credential. The link has stopped. */
  onRefused(what: Refused, error: Failure): void;
  /** The longest wait before trying again: short while somebody looks. */
  longestWaitMs?(): number;
  now?: () => number;
  random?: () => number;
  /** For tests: how long nothing may arrive, and the first wait before trying again. */
  silenceMs?: number;
  firstWaitMs?: number;
}

const lost: Failure = { code: "UNREACHABLE", message: "连不上服务。" };
/** Refusals that waiting will not change and that say nothing about the credential. */
const stopping: Record<string, string> = {
  STREAM_VIA_HUB_UNSUPPORTED: "这个地址经 Hub 转发，收不到实时变化。请填服务自己的地址。",
  INVALID_INPUT: "客户端发出的续传位置不对，已停止连接。",
};

/** Keeps one event stream open: connects, notices silence, waits and tries again, and stops when told to. */
export class Link {
  view: LinkView = { state: "connecting" };
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private current: AbortController | null = null;
  private stopped = false;

  constructor(private readonly deps: LinkDeps) {}

  start(): void {
    this.stopped = false;
    if (this.view.state === "connecting" && this.view.keychain) this.show({ state: "connecting" });
    this.connect();
  }
  /** Not started yet, or stopped for want of a token: the keychain is being asked and is slow to answer. `start` or `halt` ends it. */
  waitsForKeychain(): void { this.show({ state: "connecting", keychain: true }); }
  stop(): void { this.stopped = true; this.clear(); }
  /** Now, without waiting: the person asked, or the computer woke up. A stream left over from before sleep is not trusted. */
  retry(): void {
    this.stopped = false; this.attempt = 0;
    if (this.view.state !== "offline") this.show({ state: "connecting" });
    this.connect();
  }

  private clear(): void { if (this.timer) clearTimeout(this.timer); this.timer = null; this.current?.abort(); this.current = null; }
  private show(view: LinkView): void { this.view = view; this.deps.onView(view); }
  /** Stops for a reason that waiting will not change. `retry` starts it again. */
  halt(error: Failure): void { this.stop(); this.show({ state: "stopped", error }); }

  private connect(): void {
    this.clear();
    const controller = this.current = new AbortController();
    void this.run(controller).then(error => {
      if (this.current !== controller || this.stopped) return;
      this.current = null;
      const since = this.view.state === "offline" ? this.view.since : new Date(this.deps.now?.() ?? Date.now()).toISOString();
      this.show({ state: "offline", since, heardAt: this.deps.heardAt(), error });
      const wait = (this.deps.firstWaitMs ?? 1000) * 2 ** this.attempt * (0.75 + 0.5 * (this.deps.random ?? Math.random)());
      this.attempt = Math.min(this.attempt + 1, 5);
      this.timer = setTimeout(() => this.connect(), Math.min(wait, this.deps.longestWaitMs?.() ?? 30_000));
    });
  }

  /** One connection, from request to end. Resolves with why it ended. */
  private async run(controller: AbortController): Promise<Failure> {
    const { signal } = controller;
    let silence: ReturnType<typeof setTimeout> | undefined;
    const heard = () => { clearTimeout(silence); silence = setTimeout(() => controller.abort(), this.deps.silenceMs ?? projectEventBeatSeconds * 3000); };
    const mine = () => this.current === controller && !this.stopped;
    try {
      heard();
      const response = await this.deps.open(this.deps.position(), signal);
      if (!mine()) return lost;
      if (!response.ok) return this.refused(await refusal(response));
      if (!response.body || !response.headers.get("content-type")?.startsWith("text/event-stream")) return lost;
      for await (const data of sseData(response.body, heard, kind => this.deps.wants?.(kind) ?? true)) {
        if (!mine()) return lost;
        const frame = JSON.parse(data) as ProjectStreamFrame;
        if (frame.kind === "ready" && frame.protocol > projectEventProtocol) {
          this.halt({ code: "CLIENT_TOO_OLD", message: "服务比这个客户端新，请更新客户端。" });
          return lost;
        }
        this.deps.onFrame(frame);
        if (!mine()) return lost;
        if (frame.kind === "ready") { this.attempt = 0; this.show({ state: "online", chat: frame.chat }); }
        else if (frame.kind === "closed") {
          if (!frame.retry) this.end(frame.code === "FORBIDDEN" ? "project" : "identity", frame.code);
          return { code: frame.code, message: "服务断开了连接。" };
        }
      }
      return lost;
    } catch { return lost; }
    finally { clearTimeout(silence); controller.abort(); }
  }

  private end(what: Refused, code: string): void {
    this.stop();
    this.deps.onRefused(what, what === "identity" ? { code, message: "这个令牌不能用了。" } : { code, message: "这个身份看不到这个项目了。" });
  }
  private refused(error: ServiceError | StrangerError): Failure {
    if (!(error instanceof ServiceError)) return lost;
    if (error.status === 401) this.end("identity", error.code);
    else if (error.status === 403) this.end("project", error.code);
    // A service without the event stream answers with its generic 404; a missing project has the service's own code.
    else if (error.status === 404 && error.code === "NOT_FOUND") this.halt({ code: "NOT_FOUND", message: "服务里没有这个项目。" });
    else if (error.status === 404) this.halt({ code: "SERVICE_TOO_OLD", message: "这个服务还没有实时更新，请先升级服务。" });
    else if (stopping[error.code]) this.halt({ code: error.code, message: stopping[error.code]! });
    return error.failure;
  }
}
