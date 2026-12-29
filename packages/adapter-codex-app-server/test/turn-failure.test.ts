import assert from "node:assert/strict";
import { test } from "node:test";
import { nativeFailureClass, QUOTA_SPENT_SUMMING_UP, type RuntimeBinding } from "@evoloop/contracts/runtime";
import { CodexAppServerAdapter, turnFailure } from "../src/index.ts";

const classify = (message: string, codexErrorInfo?: unknown) => turnFailure({ message, ...(codexErrorInfo === undefined ? {} : { codexErrorInfo }) });

test("the real 402 text (not a JSON envelope) is a quota failure without a reset time", () => {
  const failure = classify("402 Payment Required: {\"error\":{\"message\":\"Insufficient Balance\"}}");
  assert.equal(failure?.category, "quota_exhausted");
  assert.equal(failure?.httpStatus, 402);
  assert.equal(nativeFailureClass(failure?.category), "quota_or_auth");
  assert.equal(failure?.quotaResetAt, null);
});

test("quota is recognized from the JSON envelope, the status alone, and common balance wording", () => {
  assert.equal(classify(JSON.stringify({ status: 402, error: { type: "billing", message: "Insufficient Balance" } }))?.category, "quota_exhausted");
  assert.equal(classify(JSON.stringify({ error: { type: "insufficient_quota", message: "You exceeded your current quota" } }))?.category, "quota_exhausted");
  assert.equal(classify("insufficient quota for this account")?.category, "quota_exhausted");
});

test("authentication, context length, connection loss and rate limit are told apart", () => {
  const auth = classify("401 Unauthorized: invalid api key");
  assert.equal(auth?.category, "authentication_failed");
  assert.equal(nativeFailureClass(auth?.category), "quota_or_auth");
  const context = classify("anything", "contextWindowExceeded");
  assert.equal(context?.category, "context_window_exceeded");
  assert.equal(nativeFailureClass(context?.category), "context_too_long");
  const connection = classify("stream disconnected before completion: connection reset");
  assert.equal(connection?.category, "connection_lost");
  assert.equal(nativeFailureClass(connection?.category), "connection");
  assert.equal(classify(JSON.stringify({ status: 429, error: { type: "rate_limit" } }))?.category, "rate_limited");
  assert.equal(classify(JSON.stringify({ status: 503 }))?.category, "provider_unavailable");
});

test("an unclassified native failure stays other, never quota", () => {
  const other = classify("Something else went wrong");
  assert.equal(other?.category, "native_failure");
  assert.equal(nativeFailureClass(other?.category), "other");
  assert.equal(nativeFailureClass(null), null);
  assert.notEqual(classify("HTTP 4020 oddity")?.category, "quota_exhausted", "402 inside another number is not a payment error");
});

test("counter-examples: a number inside other text is not an HTTP status, and a rate limit is not a balance problem", () => {
  // "Requested 401." in a rate-limit message, a request ID that contains 402, and a hex ID are not statuses.
  const limited = classify(JSON.stringify({ status: 429, error: { type: "rate_limit_exceeded", message: "Rate limit reached. Requested 401. Please try again in 20s." } }));
  assert.equal(limited?.category, "rate_limited");
  assert.notEqual(nativeFailureClass(limited?.category), "quota_or_auth", "a per-minute limit never pauses the provider");
  for (const text of ["request req_4021abc failed upstream", "trace id 0x402a7f9c did not finish", "failed after 4020 ms", "item 401 of 500 was rejected",
    "Stream closed while waiting; request id 8f402b11-aaaa-bbbb-cccc-000000000401"]) {
    const failure = classify(text);
    assert.notEqual(nativeFailureClass(failure?.category), "quota_or_auth", `${text} -> ${failure?.category}`);
  }
});

test("429 wins over quota wording, unless the provider says insufficient_quota by code", () => {
  const perMinute = classify(JSON.stringify({ status: 429, error: { type: "rate_limit_exceeded", message: "Rate limit reached: quota exceeded for this minute" } }));
  assert.equal(perMinute?.category, "rate_limited");
  assert.equal(classify("429 Too Many Requests: you have exceeded the quota for requests per minute")?.category, "rate_limited");
  const billing = classify(JSON.stringify({ status: 429, error: { type: "insufficient_quota", message: "You exceeded your current quota, please check your plan and billing details" } }));
  assert.equal(billing?.category, "quota_exhausted", "OpenAI reports a spent balance as 429 with the code insufficient_quota");
});

test("the structured Codex error fields decide before any text", () => {
  assert.equal(classify("anything at all", "usageLimitExceeded")?.category, "quota_exhausted");
  assert.equal(classify("anything at all", "unauthorized")?.category, "authentication_failed");
  const byStatus = (status: number) => classify("upstream failed", { httpConnectionFailed: { httpStatusCode: status } });
  assert.equal(byStatus(402)?.category, "quota_exhausted"); assert.equal(byStatus(402)?.httpStatus, 402);
  assert.equal(byStatus(401)?.category, "authentication_failed");
  assert.equal(byStatus(429)?.category, "rate_limited");
  assert.equal(byStatus(403)?.category, "provider_rejected", "a 403 is a rejected request, not a reason to pause every Session");
  assert.equal(classify("unexpected status 404 Not Found: no such model", { httpConnectionFailed: { httpStatusCode: 404 } })?.category, "provider_rejected", "as the engine reports a model its gateway does not know");
  assert.equal(byStatus(503)?.category, "provider_unavailable");
  assert.equal(classify("overloaded", "serverOverloaded")?.category, "provider_unavailable");
  assert.equal(classify("the stream ended", { responseStreamDisconnected: { httpStatusCode: null } })?.category, "connection_lost");
  assert.equal(classify("403 Forbidden: region not supported")?.category, "provider_rejected");
});

test("only an explicit status line counts as text evidence", () => {
  assert.equal(classify("402 Payment Required: Insufficient Balance")?.category, "quota_exhausted");
  assert.equal(classify("401 Unauthorized: bad token")?.category, "authentication_failed");
  assert.equal(classify("The proxy answered with a banner containing 402 somewhere in the middle")?.category, "native_failure");
});

test("only the bound quota failure supplies its reset, including the native local-time retry suffix", () => {
  const instant = "2026-12-08T10:00:00.000Z";
  const failure = classify("429 Too Many Requests: " + JSON.stringify({ error: { type: "usage_limit_reached", resets_at: Date.parse(instant) / 1000 } }));
  assert.equal(failure?.quotaResetAt, instant);
  assert.equal(classify("402 Payment Required: insufficient balance")?.quotaResetAt, null);
  assert.equal(classify("try again at 6:00 PM.", "responseStreamDisconnected")?.quotaResetAt, undefined);
  const quota = (message: string, at?: Date) => turnFailure({ message, codexErrorInfo: "usageLimitExceeded" }, at)?.quotaResetAt;
  const completed = new Date(2026, 11, 8, 7, 15);
  assert.equal(quota("Try again at 6:00 PM.", completed), new Date(2026, 11, 8, 18).toISOString());
  assert.equal(quota("Try again at Dec 9th, 2026 12:05 AM."), new Date(2026, 11, 9, 0, 5).toISOString());
  assert.equal(quota("Try again at 6:00 PM."), null, "a clock time alone needs the date of the failed turn");
  assert.equal(quota("Try again later.", completed), null);
  assert.equal(quota("Try again at Feb 31st, 2026 4:00 AM."), null);
});

test("undated quota clocks use the next matching minute from the failed turn and preserve its spelling", () => {
  const at = new Date(2026, 11, 8, 23, 55);
  const classifyAt = (message: string) => turnFailure({message, codexErrorInfo: "usageLimitExceeded"}, at);
  const retry = classifyAt("You’ve hit your usage limit. Try again at 12:05 AM.");
  assert.equal(retry?.quotaResetText, "12:05 AM");
  assert.equal(retry?.quotaResetAt, new Date(2026, 11, 9, 0, 5).toISOString());
  assert.equal(classifyAt("Try again at 23:55.")?.quotaResetAt, at.toISOString());
  const cap = classifyAt("You hit your spend cap set in your workspace. Increase your spend cap to continue.");
  assert.equal(cap?.quotaResetText, null);
  assert.equal(cap?.quotaResetAt, null);
});

test("the client's usage-limit label on a service that is full is a rate limit, not a spent quota", () => {
  // Real texts: the gateway answered 429 while the service was at capacity, and the Codex client put its usage-limit sentence around it.
  const full = classify("You’ve hit your usage limit. ChatGPT: Codex is at capacity, please try again later (rate limited: not asked again before 06:14 UTC-8), or try again at 6:14 AM.", "usageLimitExceeded");
  assert.equal(full?.category, "rate_limited");
  assert.equal(full?.quotaResetAt, undefined, "its time is the gateway's own backoff, not a quota reset");
  // The same label on a limit that is really spent stays a spent quota.
  for (const spent of ["You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at Dec 21st, 2026 11:51 AM.",
    "You’ve hit your usage limit. Kimi Code (China): You've reached your 5-hour usage limit. Your quota will be reset later."])
    assert.equal(classify(spent, "usageLimitExceeded")?.category, "quota_exhausted", spent);
  // A code that says the balance is gone wins over any wording.
  assert.equal(classify(JSON.stringify({ status: 429, error: { type: "insufficient_quota", message: "The account is at capacity" } }), "usageLimitExceeded")?.category, "quota_exhausted");
});

test("a Turn whose quota was spent while the engine summed the conversation up says so; summed up before that, or failed otherwise, it does not", async () => {
  const adapter = new CodexAppServerAdapter({ expectedVersion: "codex-cli 0.170.0", verifyBinding: async () => true });
  const spent = { message: JSON.stringify({ status: 429, error: { type: "usage_limit_reached", message: "The usage limit has been reached" } }), codexErrorInfo: "usageLimitExceeded" };
  const turns = [["summing", spent], ["summed", spent], ["never", spent], ["other", { message: "Something else went wrong" }]].map(([id, error]) => ({ id, status: "failed", startedAt: 1_700_000_000, completedAt: 1_700_000_001, error, items: [] }));
  const internals = adapter as unknown as { receive(line: string): void }, thread = { id: "thread", sessionId: "thread", cwd: "/tmp/quota", status: { type: "idle" } };
  Object.assign(adapter as unknown as Record<string, unknown>, { ready: true, request: async (method: string) => method === "thread/turns/list" ? { data: turns, nextCursor: null } : { thread } });
  const said = (method: string, turnId: string) => internals.receive(JSON.stringify({ method, params: { threadId: "thread", turnId, item: { type: "contextCompaction", id: `compact-${turnId}` } } }));
  const binding: RuntimeBinding = { sessionId: "session", roleId: "role", projectId: "project", nativeThreadId: "thread", nativeSessionId: "thread", cwd: "/tmp/quota", authorizationScope: "project", owner: "evoloop-codex-app-server" };
  await adapter.registerBinding(binding);
  for (const id of ["summing", "summed", "other"]) said("item/started", id);
  said("item/completed", "summed");
  const { data } = await adapter.listTurns(binding);
  assert.deepEqual(data.map(turn => [turn.id, turn.error?.category, turn.error?.summary === QUOTA_SPENT_SUMMING_UP]),
    [["summing", "quota_exhausted", true], ["summed", "quota_exhausted", false], ["never", "quota_exhausted", false], ["other", "native_failure", false]]);
});
