import { IMAGE_TYPES, MEDIA_LIMITS, type ImageType } from "@evoloop/contracts/session-media";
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
export const failureOf = (error: unknown): Failure =>
  error instanceof ServiceError || error instanceof UnreachableError || error instanceof NotShownError ? error.failure : { code: "CLIENT_ERROR", message: "客户端内部出错。" };

/** The service's refusal in words, from its `{ code, message }`. */
export async function refusal(response: Response): Promise<ServiceError> {
  let body: unknown;
  try { body = await response.json(); } catch { body = null; }
  const { code, message, currentVersion } = (body && typeof body === "object" ? body : {}) as { code?: unknown; message?: unknown; currentVersion?: unknown };
  return new ServiceError(response.status, typeof code === "string" ? code : `HTTP_${response.status}`,
    typeof code === "string" && typeof message === "string" ? message : `服务拒绝了请求（${response.status}）。`,
    typeof currentVersion === "number" ? currentVersion : null);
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
  read<T>(path: string): Promise<T> { return this.exchange(path, {}, this.deps.timeoutMs ?? 15_000); }
  /** An `UnreachableError` here says nothing about whether it was done. */
  write<T>(path: string, body: unknown, timeoutMs = this.deps.timeoutMs ?? 15_000): Promise<T> {
    return this.exchange(path, { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }, timeoutMs);
  }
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
