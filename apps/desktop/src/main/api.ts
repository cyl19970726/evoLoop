import { IMAGE_TYPES, MEDIA_LIMITS, type ImageType } from "@evoloop/contracts/session-media";
import { connect as tcp, isIP, type Socket } from "node:net";
import { connect as tls, type ConnectionOptions } from "node:tls";
import { WebSocket } from "ws";
import type { Failure } from "../shared/bridge";

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** The service answered, and the answer was no. */
export class ServiceError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly currentVersion: number | null = null) { super(message); }
  get failure(): Failure { return { code: this.code, message: this.message }; }
}
export interface Picture { mediaType: ImageType; bytes: Uint8Array }
/** The service answered with something that is not shown as a picture. */
export class NotShownError extends Error {
  constructor(readonly failure: Failure) { super(failure.code); }
}
/** No usable answer came: the network, a timeout, or something that is not the service. For a write the result is then unknown. */
export class UnreachableError extends Error {
  readonly failure: Failure = { code: "UNREACHABLE", message: "连不上服务。" };
}
/** Something else answered: a proxy in between, or another program on the same port. What it says about the token or the project counts for nothing. */
export class StrangerError extends UnreachableError {
  constructor(readonly status: number) { super(`${status} from something else`); }
}
/** The TCP connection under each WebSocket made here. */
const lines = new WeakMap<WebSocket, Socket>();
/**
 * Lets go of a connection that does not answer: reset, not closed, so that what this computer still holds for it is thrown away. Closed the usual
 * way, the system goes on trying to deliver what was written, and it arrives when the network is back: a command run long after it was typed.
 */
export function cut(socket: WebSocket): void {
  const line = lines.get(socket);
  // One still connecting has had nothing written to it: there is nothing to reset.
  if (line?.connecting) line.destroy();
  else if (line && !line.destroyed) line.resetAndDestroy();
  socket.terminate();
}
/** The service answered yes, with something that is not put together as agreed (main/shapes.ts). */
export class ShapeError extends Error {
  readonly failure: Failure = { code: "SERVICE_SHAPE", message: "服务回的内容和这个客户端对不上。" };
}
export const failureOf = (error: unknown): Failure =>
  error instanceof ServiceError || error instanceof UnreachableError || error instanceof NotShownError || error instanceof ShapeError ? error.failure : { code: "CLIENT_ERROR", message: "客户端内部出错。" };

/** The service's own codes for "not with this token" and "not for you". No other answer with these two numbers is taken for one. */
const ownCodes: Record<number, string> = { 401: "UNAUTHENTICATED", 403: "FORBIDDEN" };
/** The service's refusal in words, from its `{ code, message }`; without a code of its own it was not the service that answered. */
export async function refusal(response: Response): Promise<ServiceError | StrangerError> {
  let body: unknown;
  try { body = await response.json(); } catch { body = null; }
  const { status } = response, { code, message, currentVersion } = (body && typeof body === "object" ? body : {}) as { code?: unknown; message?: unknown; currentVersion?: unknown };
  // A path this service does not have yet: its only answer without a code.
  if (status === 404 && code === undefined && typeof message === "string" && /^Route [A-Z]+:/.test(message)) return new ServiceError(404, "HTTP_404", "这个服务还没有这个功能。");
  if (typeof code !== "string" || !/^[A-Z][A-Z0-9_]*$/.test(code) || ownCodes[status] !== undefined && ownCodes[status] !== code) return new StrangerError(status);
  return new ServiceError(status, code, typeof message === "string" ? message : `服务拒绝了请求（${status}）。`, typeof currentVersion === "number" ? currentVersion : null);
}

/**
 * Reads from and writes to one service as one identity. The only place the token is put on a request. A redirect is an error: following one could hand
 * the token to another address.
 */
export class Api {
  constructor(private readonly deps: { fetch: Fetch; origin: string; token: string | null; timeoutMs?: number }) {}

  authorize(token: string): void { this.deps.token = token; }

  request(path: string, init: RequestInit = {}): Promise<Response> {
    // Without a token the service would answer 401, which means "sign out and delete": never ask it that way.
    if (this.deps.token === null) return Promise.reject(new Error("no token yet"));
    return this.deps.fetch(this.deps.origin + path, { ...init, redirect: "error", credentials: "omit", cache: "no-store",
      headers: { Accept: "application/json", ...init.headers, Authorization: `Bearer ${this.deps.token}` } });
  }
  /** A WebSocket of the service, under the same token. It takes no `Origin`, and only the main process can make one. */
  socket(path: string): WebSocket {
    if (this.deps.token === null) throw new Error("no token yet");
    // The service takes the token nowhere else. No redirect is followed: it could hand the token to another address.
    const secure = this.deps.origin.startsWith("https:");
    let line: Socket | undefined;
    const socket = new WebSocket(this.deps.origin.replace(/^http/, "ws") + path, { headers: { Authorization: `Bearer ${this.deps.token}` }, perMessageDeflate: false, maxPayload: 8 << 20, handshakeTimeout: 15_000,
      // Made here so that the TCP connection is in hand, under TLS too: it is what can be reset.
      createConnection: ((to: { host: string; port: string | number; servername?: string }, made: (error: Error | null, socket?: Socket) => void) => {
        const raw = line = tcp({ host: to.host, port: Number(to.port) });
        const failed = (error: Error) => made(error);
        raw.once("error", failed);
        // Nobody else listens to it under TLS, and it can fail while nobody above does.
        raw.on("error", () => {});
        raw.setTimeout(15_000, () => raw.destroy(new Error("no connection")));
        // Handed on only once it is connected: TLS put around one that is still trying its addresses takes the whole process down.
        raw.once("connect", () => {
          raw.setTimeout(0);
          raw.removeListener("error", failed);
          made(null, secure ? tls({ ...to, path: undefined, socket: raw, servername: to.servername ?? (isIP(to.host) ? "" : to.host) } as ConnectionOptions) : raw);
        });
        return undefined;
      }) as never });
    if (line) lines.set(socket, line);
    socket.once("close", () => { if (line?.connecting) line.destroy(); });
    return socket;
  }
  read<T>(path: string, timeoutMs = this.deps.timeoutMs ?? 15_000): Promise<T> { return this.exchange(path, {}, timeoutMs); }
  /** An `UnreachableError` here says nothing about whether it was done. */
  write<T>(path: string, body: unknown, timeoutMs = this.deps.timeoutMs ?? 15_000): Promise<T> {
    return this.exchange(path, { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }, timeoutMs);
  }
  /** As a write: an `UnreachableError` says nothing about whether it was done. */
  remove<T>(path: string): Promise<T> { return this.exchange(path, { method: "DELETE" }, this.deps.timeoutMs ?? 15_000); }
  /** A picture, by the types the service itself takes for one, and no more of it than the service keeps. What is not wanted is not read to its end. */
  async picture(path: string): Promise<Picture> {
    const stop = new AbortController(), signal = AbortSignal.any([stop.signal, AbortSignal.timeout(this.deps.timeoutMs ?? 30_000)]);
    const notShown = (code: string, message: string) => { stop.abort(); return new NotShownError({ code, message }); };
    let response: Response;
    try { response = await this.request(path, { signal, headers: { Accept: IMAGE_TYPES.join(", ") } }); }
    catch { throw new UnreachableError("no answer"); }
    if (!response.ok) throw await refusal(response);
    const type = response.headers.get("content-type")?.split(";")[0]!.trim().toLowerCase(), mediaType = IMAGE_TYPES.find(item => item === type);
    if (!mediaType) throw notShown("NOT_AN_IMAGE", "这个附件不是能显示的图片。");
    const parts: Uint8Array[] = [];
    let size = 0;
    try {
      for (const reader = response.body!.getReader();;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > MEDIA_LIMITS.imageBytes) break;
        parts.push(value);
      }
    } catch { throw new UnreachableError("the answer was cut off"); }
    if (size > MEDIA_LIMITS.imageBytes) throw notShown("IMAGE_TOO_LARGE", "这张图太大，没有显示。");
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const part of parts) { bytes.set(part, at); at += part.length; }
    return { mediaType, bytes };
  }
  private async exchange<T>(path: string, init: RequestInit, timeoutMs: number): Promise<T> {
    let response: Response;
    try { response = await this.request(path, { ...init, signal: AbortSignal.timeout(timeoutMs) }); }
    catch { throw new UnreachableError("no answer"); }
    if (!response.ok) throw await refusal(response);
    try { return await response.json() as T; }
    catch { throw new UnreachableError("the answer was cut off"); }
  }
}
export const projectPath = (projectId: string, rest = ""): string => `/api/projects/${encodeURIComponent(projectId)}${rest}`;
