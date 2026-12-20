// 即时输入: a message that goes straight into the agent's runtime, either starting a turn (idle) or adding to the running
// one (where the runtime declares it can). The original input ID survives a page reload and a lost acknowledgement
// never starts a new send: an unknown outcome is checked by that ID only. An explicit refusal before anything was
// reserved leaves an audit receipt instead.
import { useEffect, useRef, useState } from "react";
import type { DirectInputCapability, DirectInputCommand, DirectInputReceipt } from "@evoloop/contracts/direct-input";
import { Button, Notice } from "@evoloop/ui";
import { ApiError, errorText } from "../../shared/api";
import { useProjectQuery } from "../../shared/query";
import { FullIdentifiers } from "../../shared/ui/FullIdentifiers";
import { directInputClient, explicitlyUnaccepted, retryableInputBusy } from "./directInputClient";

const stateLabel: Record<DirectInputReceipt["state"], string> = {
  pending: "准备发送", attempted: "发送中，等待原操作回执", accepted: "运行时已接收；不代表智能体已阅读或采用",
  rejected: "运行时已拒绝这条输入", unknown: "发送结果未知，需核对原操作",
};
/** An accepted input says more once its native Item is recorded: the runtime holds it. Still not "adopted" by the agent. */
/** The receipt's headline: a steer that could not go into the Turn but was saved as one queued message is not a refusal. */
export const receiptLabel = (receipt: DirectInputReceipt): string =>
  receipt.state === "rejected" && receipt.queuedMessageId ? "没有插入，已转为排队消息（原输入编号即消息编号，只有一条）"
    : receipt.state === "accepted" && receipt.nativeItemId ? "已读到：运行时已记录这条输入的原生条目；不代表智能体已采用"
    : receipt.state === "accepted" && receipt.mode === "start" ? "已开始新的一轮 · 运行时已接收；不代表智能体已阅读或采用"
      : receipt.state === "accepted" ? "已插入当前这一轮 · 运行时已接收；不代表智能体已阅读或采用" : stateLabel[receipt.state];
type ExplicitAudit = { inputId: string; operationId: string; reason: string; observedAt: string };
const readAudit = (value: string | null): ExplicitAudit | null => {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as Partial<ExplicitAudit>;
    return typeof parsed.inputId === "string" && typeof parsed.operationId === "string" &&
      typeof parsed.reason === "string" && typeof parsed.observedAt === "string"
      ? parsed as ExplicitAudit : null;
  } catch { return null; }
};
const explicitReason = (error: unknown) => {
  const code = error instanceof ApiError && error.detail && typeof error.detail === "object"
    ? (error.detail as { code?: unknown }).code : null;
  // The audit receipt keeps the service's own words; the page shows them only in the source layer.
  const said = error instanceof Error && error.message.trim() ? error.message : errorText(error);
  return typeof code === "string" ? `${code}：${said}` : said;
};
const storage = {
  get: (key: string) => { try { return sessionStorage.getItem(key); } catch { return null; } },
  set: (key: string, value: string) => { try { sessionStorage.setItem(key, value); } catch { /* the in-memory state still guards this page */ } },
  remove: (key: string) => { try { sessionStorage.removeItem(key); } catch { /* nothing kept */ } },
};

// Only a confirmed local busy refusal may be retried. All other saved IDs must be reconciled by receipt.
type BusyRetry = Pick<DirectInputCommand, "inputId" | "operationId" | "expectedTurnId"> & { draftHash: string; context?: DirectInputCommand["context"] | null };
function readBusyRetry(key: string): BusyRetry | null {
  try {
    const saved = JSON.parse(storage.get(`${key}:busy-retry`) ?? "null") as BusyRetry | null;
    return saved && typeof saved.inputId === "string" && saved.inputId === storage.get(key) &&
      typeof saved.operationId === "string" && saved.operationId === storage.get(`${key}:operation`) &&
      (saved.expectedTurnId === null || typeof saved.expectedTurnId === "string") &&
      /^[a-f0-9]{64}$/.test(saved.draftHash) ? saved : null;
  } catch { return null; }
}

// The body stays in page memory. After reload the same text and task selection can still identify the original input.
function draftKey(content: string, context: DirectInputCommand["context"]) {
  return JSON.stringify([content.trim(), context?.taskId, context?.taskRevisionId]);
}
async function draftHash(body: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}

/** `skipped`: nothing was sent (no capability, an earlier input still unknown, empty text). */
export type DirectSendResult = "accepted" | "queued" | "rejected" | "unknown" | "skipped";

export interface DirectInput {
  /** undefined while read, null when it could not be read. */
  capability: DirectInputCapability | null | undefined;
  /** An input whose outcome is not known yet: nothing new is sent until it is checked. */
  pending: boolean;
  retryMode: "start" | "steer" | null;
  canRestoreDraft: boolean;
  busy: boolean;
  /**
   * Sends `content` as 即时输入: accepted now, refused (rejected or not sent at all) or unknown until it is checked. `detached`: the box has been
   * emptied already (the bubble is on screen), so the text is not compared with the draft; a busy retry of the same text then starts a new input.
   */
  send(content: string, options?: { detached?: boolean; attachmentIds?: readonly string[] }): Promise<DirectSendResult>;
  /** Why the last input was refused, in the runtime's words (for the failed bubble), until the next send. */
  refusal: string | null;
  /** The page has looked for the result of an unknown input this many times without settling it; the receipt then asks the person. */
  checks: number;
  receipt: React.ReactNode;
  /** The accepted input's native Item is recorded: the receipt above now says 已读到, so the "just sent" line for it (已插入当前这一轮 / 已开始新的一轮) is out of date. */
  itemRecorded: boolean;
}

/** `active` is false for agents the runtime does not manage (external ones): nothing is read or sent. */
export function useDirectInput({ projectId, sessionId, actorId, active, taskContext, draft, onAccepted, onRefused }: {
  projectId: string; sessionId: string; actorId: string; active: boolean; draft: string; taskContext?: DirectInputCommand["context"]; onAccepted(receipt: DirectInputReceipt): void;
  /** An input found refused after it had been unknown (the check settled it): the page marks its bubble. */
  onRefused?(reason: string | null): void;
}): DirectInput {
  const client = directInputClient("", projectId, sessionId);
  const storageKey = `direct-input:${projectId}:${sessionId}:${actorId}`;
  const operationStorageKey = `${storageKey}:operation`;
  const auditStorageKey = `${storageKey}:explicit-audit`;
  const capability = useProjectQuery(projectId, ["session-direct-input", sessionId, "capability", taskContext?.taskId, taskContext?.taskRevisionId],
    signal => client.capability(signal, taskContext), { enabled: active, refetchInterval: 3000, staleTime: 0 });
  const [pendingId, setPendingId] = useState(() => active && !readBusyRetry(storageKey) ? storage.get(storageKey) : null);
  const [retry, setRetry] = useState(() => active ? readBusyRetry(storageKey) : null);
  // Older saved busy records only have the digest. They can match on their original revision.
  const retryContext = retry?.context === undefined ? taskContext : retry.context ?? undefined;
  const candidate = active && retryContext?.taskId === taskContext?.taskId ? retry : null;
  const key = candidate && draft.trim() ? draftKey(draft, retryContext) : null;
  const [error, setError] = useState("");
  const [verified, setVerified] = useState<{ key: string; hash: string } | null>(null);
  const checkingDraft = key !== null && verified?.key !== key;
  useEffect(() => {
    if (!checkingDraft || key === null) return;
    let live = true;
    void draftHash(key).then(hash => { if (live) setVerified({ key, hash }); })
      .catch(() => { if (live) setError("无法核验输入草稿，请稍后再试。"); });
    return () => { live = false; };
  }, [key, checkingDraft]);
  const original = candidate && key !== null && verified?.key === key && verified.hash === candidate.draftHash ? candidate : null;
  const [receipt, setReceipt] = useState<DirectInputReceipt | null>(null);
  const [audit, setAudit] = useState<ExplicitAudit | null>(() => active ? readAudit(storage.get(auditStorageKey)) : null);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [checks, setChecks] = useState(0);
  const refused = useRef(onRefused); refused.current = onRefused;
  useEffect(() => {
    const saved = active ? readBusyRetry(storageKey) : null;
    setRetry(saved);
    setPendingId(active && !saved ? storage.get(storageKey) : null); setAudit(active ? readAudit(storage.get(auditStorageKey)) : null);
    setReceipt(null); setError("");
  }, [storageKey, active]);
  // Every path that learns the outcome (the answer, a reread of the receipt, 核对结果) comes through here; an accepted
  // input always calls onAccepted, so the page clears the draft it was sent from.
  const finish = (value: DirectInputReceipt, inputId: string): DirectSendResult => {
    // Only the receipt of this exact input settles it; anything else leaves the outcome unknown.
    if (!value || value.inputId !== inputId || !Object.hasOwn(stateLabel, value.state)) { setError("原输入回执与这条输入不符，结果未知；请核对后继续。"); return "unknown"; }
    setReceipt(value); setError("");
    if (value.state === "accepted" || value.state === "rejected") {
      storage.remove(storageKey); storage.remove(operationStorageKey); storage.remove(auditStorageKey);
      setAudit(null); setPendingId(null);
      if (value.state === "accepted") { onAccepted(value); return "accepted"; }
      // The text was saved as one queued message: it is on its way, so the draft is cleared like any saved message.
      if (value.queuedMessageId) { onAccepted(value); return "queued"; }
      setRefusal(value.reason ?? "");
      refused.current?.(value.reason ?? null);
      return "rejected";
    }
    return "unknown";
  };
  useEffect(() => {
    if (!pendingId || !active || busy) return;
    let live = true;
    void client.read(pendingId).then(value => { if (live) finish(value, pendingId); })
      .catch(cause => { if (live) setError(`原输入回执暂不可读取：${errorText(cause)}`); });
    return () => { live = false; };
  }, [projectId, sessionId, pendingId, active, busy]);
  // An accepted input learns its native Item only after its Turn ends (the service reads the history back then); look again until it does.
  useEffect(() => {
    if (!active || !receipt || receipt.state !== "accepted" || receipt.nativeItemId) return;
    const inputId = receipt.inputId;
    let live = true, looks = 0;
    const timer = setInterval(() => {
      if (++looks > 120) { clearInterval(timer); return; }
      void client.read(inputId).then(value => {
        if (live && value && value.inputId === inputId && value.state === "accepted" && value.nativeItemId) { setReceipt(value); clearInterval(timer); }
      }).catch(() => undefined);
    }, 5000);
    return () => { live = false; clearInterval(timer); };
  }, [projectId, sessionId, active, receipt?.inputId, receipt?.state, receipt?.nativeItemId]);
  const current = capability.isError ? null : capability.data;
  async function send(content: string, options?: { detached?: boolean; attachmentIds?: readonly string[] }): Promise<DirectSendResult> {
    if (busy || checkingDraft || pendingId || !content.trim() || !options?.detached && content.trim() !== draft.trim()) return "skipped";
    setRefusal(null); setChecks(0);
    if (!original && (!current?.available || !current.mode)) return "skipped";
    setBusy(true);
    const text = content.trim();
    const context = original ? retryContext : taskContext;
    const requestKey = draftKey(text, context);
    let hash: string;
    try { hash = original?.draftHash ?? await draftHash(requestKey); }
    catch { setError("无法核验输入草稿，请稍后再试。"); setBusy(false); return "skipped"; }
    const command: DirectInputCommand = {
      inputId: original?.inputId ?? crypto.randomUUID(), operationId: original?.operationId ?? crypto.randomUUID(), content: text,
      expectedTurnId: original ? original.expectedTurnId : current!.expectedTurnId, ...(context && { context }),
      ...(options?.attachmentIds?.length ? { attachmentIds: [...options.attachmentIds] } : {}),
    };
    const { inputId, operationId } = command;
    setRetry(null);
    storage.remove(`${storageKey}:busy-retry`);
    storage.set(storageKey, inputId); storage.set(operationStorageKey, operationId); storage.remove(auditStorageKey);
    setAudit(null); setPendingId(inputId); setReceipt(null); setError("");
    try {
      return finish(await client.submit(command), inputId);
    } catch (cause) {
      if (retryableInputBusy(cause)) {
        const saved = { inputId, operationId, expectedTurnId: command.expectedTurnId, draftHash: hash, context: context ?? null };
        storage.set(`${storageKey}:busy-retry`, JSON.stringify(saved));
        setVerified({ key: requestKey, hash }); setRetry(saved);
        // Keep both IDs: the next send retries this exact input instead of creating a second intent.
        setAudit(null); setPendingId(null); setReceipt(null);
        setError("这个智能体正在开始另一轮或接收另一条输入，稍后再试；原输入编号已保留，可重试");
        setRefusal("SESSION_INPUT_BUSY: busy");
        return "rejected";
      }
      // Read the original intent even after a clear HTTP error: the server may have reserved it.
      try { return finish(await client.read(inputId), inputId); }
      catch (readError) {
        if (explicitlyUnaccepted(cause) && readError instanceof ApiError && readError.status === 404) {
          const rejected = { inputId, operationId, reason: explicitReason(cause), observedAt: new Date().toISOString() };
          storage.remove(storageKey); storage.remove(operationStorageKey); storage.set(auditStorageKey, JSON.stringify(rejected));
          setPendingId(null); setAudit(rejected); setError(""); setRefusal(rejected.reason);
          return "rejected";
        }
        setError("发送结果未知；保留原输入 ID，请核对后继续。");
        return "unknown";
      }
    } finally { setBusy(false); }
  }
  async function reconcile() {
    if (!pendingId || busy) return;
    setBusy(true); setError("");
    try { finish(await client.reconcile(pendingId), pendingId); }
    catch (cause) { setError(`核对发送结果未完成：${errorText(cause)}`); }
    finally { setBusy(false); }
  }
  // The page looks for the result of an unknown input itself (list item 39): every few seconds, by the original input ID, never by sending again.
  useEffect(() => {
    if (!pendingId || !active || busy) return;
    const timer = window.setTimeout(() => { setChecks(count => count + 1); void reconcile(); }, checks < 3 ? 3000 : 10_000);
    return () => window.clearTimeout(timer);
  }, [pendingId, active, busy, checks]);
  const unknown = !!pendingId;
  const view = <>
    {/* Only what needs the person is shown here: an unchecked result, or a refusal. An accepted input (or one turned into a queued message) is told by the composer's single receipt. */}
    {(pendingId || receipt && receipt.state !== "accepted" && !receipt.queuedMessageId) && <div className="session-direct-receipt" role={pendingId && error ? "alert" : "status"}>
      <Notice tone={pendingId ? "waiting" : receipt?.state === "rejected" && !receipt.queuedMessageId ? "error" : "info"}
        title={receipt ? receiptLabel(receipt) : error || "正在读取原输入回执"}
        action={pendingId ? <Button size="compact" disabled={busy} onClick={() => void reconcile()}>核对结果（不会重发）</Button> : undefined}>
        {pendingId && <p>只按原输入核对，不会重发。核对前不能发送新消息，草稿仍保留在输入框里。</p>}
        {receipt?.reason && <p>{receipt.queuedMessageId ? "转排队的原因见完整标识。" : receipt.state === "rejected" ? "运行时说明了拒绝原因，原文见完整标识。" : "运行时附了说明，原文见完整标识。"}</p>}
        {receipt && pendingId && error && <p>{error}</p>}
        <FullIdentifiers rows={[
          { label: "输入 ID", value: receipt?.inputId ?? pendingId },
          { label: "原轮次 ID", value: receipt?.actualTurnId },
          { label: receipt?.queuedMessageId ? "转排队原因" : "运行时说明原文", value: receipt?.reason, text: true },
          { label: "排队消息 ID", value: receipt?.queuedMessageId },
        ]} />
      </Notice>
    </div>}
    {audit && <div className="flex flex-col gap-1 text-caption text-muted-foreground">
      <span>上一条即时输入被明确拒绝，没有送出；可以修改后重新发送。</span>
      <FullIdentifiers className="session-direct-audit" summary="明确未接收 · 查看审计回执" rows={[
        { label: "输入 ID", value: audit.inputId }, { label: "操作 ID", value: audit.operationId },
        { label: "拒绝原因原文", value: audit.reason, text: true }, { label: "记录于", value: new Date(audit.observedAt).toLocaleString("zh-CN"), text: true },
      ]} />
    </div>}
    {error && !pendingId && <p className="text-caption text-destructive" role="alert">{error}</p>}
  </>;
  const retryMode = original ? (original.expectedTurnId === null ? "start" : "steer") : null;
  return { capability: active ? capability.isPending ? undefined : current ?? null : null,
    pending: unknown, busy: busy || checkingDraft, retryMode, canRestoreDraft: !!candidate, send, receipt: view, refusal, checks,
    itemRecorded: receipt?.state === "accepted" && !!receipt.nativeItemId };
}
