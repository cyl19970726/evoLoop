import type { RuntimeTurnFailure } from "@evoloop/contracts/runtime";
import { quotaResetEvidence } from "./quota-reset.js";

const object = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const safeProviderCode = (value: unknown): string | null => typeof value === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(value) ? value : null;
/** Native classification first: the App Server reports typed errors in codexErrorInfo, not as an HTTP status in the text. */
const contextWindowExceeded = (info: unknown): boolean =>
  info === "contextWindowExceeded" || (!!object(info) && Object.hasOwn(object(info)!, "contextWindowExceeded"));
/** The variant name of a typed codexErrorInfo (a bare string or a one-key object) and the HTTP status it carries, if any. */
function nativeInfo(info: unknown): { kind: string | null; status: number | null } {
  const validStatus = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value >= 100 && value <= 599 ? value : null;
  if (typeof info === "string") return { kind: info, status: null };
  const entry = object(info) ? Object.entries(object(info)!)[0] : undefined;
  if (!entry) return { kind: null, status: null };
  return { kind: entry[0], status: validStatus(object(entry[1])?.httpStatusCode) };
}
/**
 * An HTTP status stated as a line of its own ("402 Payment Required: …"), never a number found anywhere in the text: a
 * request ID, a hex string or "Requested 401." in a rate-limit message is not a status.
 */
function leadingStatus(text: string): number | null {
  const found = /^\s*(?:HTTP\/?\d*(?:\.\d)?\s+)?(402\s+Payment Required|401\s+Unauthorized|403\s+Forbidden|429\s+Too Many Requests)\b/im.exec(text);
  return found ? Number(found[1]!.slice(0, 3)) : null;
}
/**
 * Codex labels any 429 it cannot retry `usageLimitExceeded`, also one whose own words say the service had no room for the
 * request ("Codex is at capacity, please try again later"). The label is the client's reading, not the provider's: without a
 * provider code for a spent quota, those words decide. "Rate limited: not asked again before …" is no such evidence, because a
 * gateway also says it while a quota really is spent.
 */
const saysNoCapacity = (text: string): boolean => /\b(?:is|are) (?:currently |temporarily )?(?:at capacity|overloaded)\b/i.test(text);
export function turnFailure(value: unknown, completedAt?: Date | null): RuntimeTurnFailure | undefined {
  const native = object(value);
  if (!native) return undefined;
  if (contextWindowExceeded(native.codexErrorInfo))
    return { category: "context_window_exceeded", providerCode: null, httpStatus: null,
      summary: "Context exceeded the model window; retry on the same Session after native compaction" };
  const info = nativeInfo(native.codexErrorInfo);
  const raw = typeof native.message === "string" ? native.message : "";
  let parsed: Record<string, unknown> | null = null;
  try { parsed = object(JSON.parse(raw.replace(/^\s*(?:402 Payment Required|429 Too Many Requests):\s*/i, ""))); } catch { /* Native error text is not necessarily JSON. */ }
  const provider = object(parsed?.error);
  const providerMessage = typeof provider?.message === "string" ? provider.message : "";
  const envelopeStatus = typeof parsed?.status === "number" && Number.isInteger(parsed.status) && parsed.status >= 100 && parsed.status <= 599 ? parsed.status : null;
  const providerCode = safeProviderCode(provider?.type) ?? safeProviderCode(provider?.code);
  const unsupportedModel = /model is not supported.{0,100}ChatGPT account/i.test(providerMessage);
  const text = `${raw} ${providerMessage}`;
  // Structured evidence first (typed variant, its httpStatusCode, the JSON envelope), then only an explicit status line.
  const status = info.status ?? envelopeStatus ?? leadingStatus(raw);
  const quotaByCode = providerCode === "insufficient_quota" || providerCode === "usage_limit_reached";
  const noCapacity = info.kind === "usageLimitExceeded" && !quotaByCode && saysNoCapacity(providerMessage || raw);
  const insufficientQuota = quotaByCode || (info.kind === "usageLimitExceeded" && !noCapacity);
  const authenticationFacts = info.kind === "unauthorized" || status === 401 ||
    providerCode === "invalid_api_key" || providerCode === "authentication_error" || /invalid[\s_-]?api[\s_-]?key/i.test(providerMessage || raw);
  // A rate limit (429) is never a balance problem unless the provider says so by code: "quota exceeded" in a per-minute limit
  // would otherwise become a provider-wide pause that only a person can lift.
  const rateLimited = noCapacity || (status === 429 && !insufficientQuota);
  const quota = insufficientQuota || (!rateLimited && (status === 402 ||
    /payment required|insufficient[\s_-]?(?:balance|quota|funds|credits?)|out of credits?|billing[\s_-]?hard[\s_-]?limit/i.test(providerMessage || raw)));
  const connection = /connection (?:closed|reset|refused|lost|error)|ECONNRESET|ECONNREFUSED|ETIMEDOUT|stream (?:closed|disconnected|ended)|socket hang up|network (?:error|unreachable)/i.test(text) ||
    info.kind === "responseStreamDisconnected" || info.kind === "httpConnectionFailed" || info.kind === "responseStreamConnectionFailed";
  const category: RuntimeTurnFailure["category"] = unsupportedModel ? "unsupported_model" : quota ? "quota_exhausted"
    : authenticationFacts ? "authentication_failed" : rateLimited ? "rate_limited"
    : info.kind === "serverOverloaded" || (status !== null && status >= 500) ? "provider_unavailable"
    : status !== null && status >= 400 ? "provider_rejected"
    : connection ? "connection_lost" : "native_failure";
  const summary = category === "unsupported_model" ? "Configured model is not supported with this Codex ChatGPT account"
    : category === "quota_exhausted" ? "Model provider quota or balance exhausted"
    : category === "authentication_failed" ? "Model provider authentication failed; the account owner must re-authorize"
    : category === "connection_lost" ? "Connection to the model provider was lost"
    : category === "rate_limited" ? "Model provider rate limit" : category === "provider_unavailable" ? "Model provider unavailable"
    : category === "provider_rejected" ? "Model provider rejected the request" : "Native turn failed";
  return { category, providerCode, httpStatus: status, summary,
    ...(category === "quota_exhausted" ? quotaResetEvidence(provider?.resets_at, providerMessage || raw, completedAt) : {}) };
}
