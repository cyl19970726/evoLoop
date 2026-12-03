import type { RuntimeRecordEvent, RuntimeReconcilePartial, RuntimeRunRecord, RuntimeSessionRecord } from "@evoloop/contracts/runtime";
import type { UsageOverview } from "@evoloop/contracts";
import { request } from "./api";
export interface ExecutionGrant { projectId: string; actorId: string; roleId: string; authorizationScope: string; cwd: string;
  sandbox: "read-only" | "workspace-write" | "danger-full-access"; model?: string | null; models?: string[];
  approvalPolicy?: "on-request" | "untrusted" | "never"; networkAccess?: boolean }
export interface RuntimeStatus { available: boolean; configured?: boolean; error: string | null; allowedCwds: string[]; grants: ExecutionGrant[];
  faults?: { sessionId: string | null; runId?: string | null; phase: string; category: string; message?: string; nativeMethod?: string; nativeCode?: number;
    nativeCategory?: string; observedAtUtc: string }[] }
export interface RuntimeModels { status: "available" | "empty" | "unavailable"; models: string[];
  authorizedModels?: string[]; modelStatus?: { model: string; authorized: boolean }[]; error?: string | null }
export interface NativeResult { messages: string[]; source: "owned-native-history"; finalPhaseConfirmed: boolean; observedAt: string }
export function runtimeUnconfigured(status: Pick<RuntimeStatus, "available" | "configured" | "error">): boolean {
  // Older coordinators reported missing configuration through this one status message.
  return status.configured === false || status.configured === undefined && !status.available && status.error === "尚未配置 Codex 执行服务";
}

export function runtimeClient(token: string, projectId: string) {
  const base = `/api/projects/${encodeURIComponent(projectId)}/runtime`;
  const get = <T>(path: string) => request<T>(token, base + path, 15000);
  return {
    status: () => get<RuntimeStatus>(""), models: () => get<RuntimeModels>("/models"), sessions: () => get<RuntimeSessionRecord[]>("/sessions"),
    usage: (from: string, to: string) => get<UsageOverview>(`/usage?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
    runs: (taskId?: string) => get<RuntimeRunRecord[]>(`/runs${taskId ? `?taskId=${encodeURIComponent(taskId)}` : ""}`),
    run: (runId: string) => get<RuntimeRunRecord>(`/runs/${encodeURIComponent(runId)}`),
    events: (runId: string) => get<RuntimeRecordEvent[]>(`/runs/${encodeURIComponent(runId)}/events`),
    history: (sessionId: string) => get<{turns:{id:string;status:string;messages:{type:string;text:string}[]}[];truncated:boolean;observedAt:string}>(`/sessions/${encodeURIComponent(sessionId)}/history`),
    sessionEvents: (sessionId: string) => get<RuntimeRecordEvent[]>(`/sessions/${encodeURIComponent(sessionId)}/events`),
    result: (runId: string) => get<NativeResult>(`/runs/${encodeURIComponent(runId)}/result`),
    reconcile: (runId: string, expectedVersion: number, reason: string, turnCursor?: string) =>
      request<RuntimeRunRecord | RuntimeReconcilePartial>(token, `${base}/runs/${encodeURIComponent(runId)}/reconcile`, 120000,
        { method: "POST", body: JSON.stringify({ expectedVersion, reason, ...(turnCursor ? { turnCursor } : {}) }) }),
    recover: () => request<{ available: boolean }>(token, `${base}/recover`, 30000, { method: "POST" }),
  };
}
