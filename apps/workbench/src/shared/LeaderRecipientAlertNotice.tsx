import { Notice } from "@evoloop/ui";
import { api } from "./api";
import { useProjectQuery } from "./query";

export function LeaderRecipientAlertNotice({ projectId }: { projectId: string }) {
  const read = useProjectQuery(projectId, ["leader-recipient-alert"], signal => api().leaderRecipientAlert(projectId, signal),
    { refetchInterval: 10_000, retry: false });
  const alert = read.data?.alert;
  if (!alert) return read.isError ? <Notice tone="waiting">结果通知的接收状态暂未读到。</Notice> : null;
  return <Notice tone="error">
    <strong>结果通知停发</strong>
    <p>多个统筹会话已同时就绪满五分钟。请确认保留哪个会话接收通知。</p>
    <ul>{alert.sessionIds.map(id => <li key={id}><code className="break-all">{id}</code></li>)}</ul>
    {read.isError && <p>这是上次读到的告警，当前状态待核对。</p>}
  </Notice>;
}
