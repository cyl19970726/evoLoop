import type { Failure } from "../shared/bridge";

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** The service answered, and the answer was no. */
export class ServiceError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
  get failure(): Failure { return { code: this.code, message: this.message }; }
}
/** No usable answer came: the network, a timeout, or something that is not the service. For a write the result is then unknown. */
export class UnreachableError extends Error {
  readonly failure: Failure = { code: "UNREACHABLE", message: "连不上服务。" };
}
export const failureOf = (error: unknown): Failure =>
  error instanceof ServiceError || error instanceof UnreachableError ? error.failure : { code: "CLIENT_ERROR", message: "客户端内部出错。" };

/** The service's refusal in words, from its `{ code, message }`. */
export async function refusal(response: Response): Promise<ServiceError> {
  let body: unknown;
  try { body = await response.json(); } catch { body = null; }
  const { code, message } = (body && typeof body === "object" ? body : {}) as { code?: unknown; message?: unknown };
  return new ServiceError(response.status, typeof code === "string" ? code : `HTTP_${response.status}`,
    typeof code === "string" && typeof message === "string" ? message : `服务拒绝了请求（${response.status}）。`);
}

/**
 * Reads from one service as one identity. The only place the token is put on a request. A redirect is an error: following one could hand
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
  async read<T>(path: string, signal?: AbortSignal): Promise<T> {
    const limit = AbortSignal.timeout(this.deps.timeoutMs ?? 15_000);
    let response: Response;
    try { response = await this.request(path, { signal: signal ? AbortSignal.any([signal, limit]) : limit }); }
    catch { throw new UnreachableError("no answer"); }
    if (!response.ok) throw await refusal(response);
    try { return await response.json() as T; }
    catch { throw new UnreachableError("the answer was cut off"); }
  }
}
export const projectPath = (projectId: string, rest = ""): string => `/api/projects/${encodeURIComponent(projectId)}${rest}`;
