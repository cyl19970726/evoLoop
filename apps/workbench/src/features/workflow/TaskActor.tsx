import { useQueries } from "@tanstack/react-query";
import { dutyName, dutyNames } from "../../shared/actorNames";
import { actorKind, actorText } from "../../shared/actorPresentation";
import { agentDisplayName } from "../../shared/agentNamePresentation";
import { agentNameKey, readAgent } from "../../shared/agentRead";
import { readOwnerRole } from "../../shared/ownerRole";
import { useProjectMembers } from "../../shared/projectConfiguration";
import { queryKeys } from "../../shared/query";
import { RoleName, useSessionName } from "../../shared/ui/RecordName";
import { nameOnly } from "../../shared/workPresentation";

const uuid = /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi;
const detailWords: Record<string, string> = {
  "等待承接确认": "等确认接手", "接手回执未到": "还没有人确认接手", "作者已提交封存意图": "作者已提交成果，正在登记",
  "首次任务修订": "最初登记", "固定原件": "登记时的原文", "需求身份": dutyNames.requirements!,
};
function readableTerms(text: string) {
  return text.replace(/等待承接确认|接手回执未到|作者已提交封存意图|首次任务修订|固定原件|需求身份/g, word => detailWords[word]!);
}
const terms: Record<string, string> = { Run: "运行", Turn: "对话轮次", failed: "未通过", notUsed: "尚未采用", used: "已采用" };

export function SessionLabel({ projectId, id }: { projectId: string; id: string }) {
  return <>{nameOnly("智能体", useSessionName(projectId, id))}</>;
}

/** Names come from signing bindings, never from the list of sessions a member may access. */
export function TaskActor({ projectId, actor, me, fallback = "项目成员" }: { projectId: string; actor?: string | null | undefined; me?: string; fallback?: string }) {
  const members = useProjectMembers(projectId);
  const member = members.data?.status === "available" ? members.data.items.find(item => item.actorId === actor) : null;
  if (actorKind(actor, me) !== "account") return <>{actorText(actor, me)}</>;
  const binding = member?.displayBinding;
  if (binding?.kind === "session") return <SessionLabel projectId={projectId} id={`owned:${binding.id}`} />;
  if (binding?.kind === "role") return <RoleName projectId={projectId} roleId={binding.id} />;
  // The same names every page uses for the working identities (shared/actorNames.ts); an identity it does not know gets the caller's word.
  const name = dutyName(actor, me);
  return <>{name && name !== "未登记名称的身份" ? name : fallback}</>;
}

// Share the directory queries with the agent and role pages. Only identities actually mentioned in this text need names.
export function useBriefFormatter(projectId: string, source: string, actors: string[] = []) {
  const members = useProjectMembers(projectId);
  const words = new Set(source.match(/[A-Za-z][\w-]*/g));
  const mentioned = members.data?.status === "available" ? members.data.items.filter(item => words.has(item.actorId)) : [];
  const sessions = mentioned.flatMap(item => item.displayBinding?.kind === "session" ? [{ actor: item.actorId, key: "owned:" + item.displayBinding.id }] : []);
  const roles = mentioned.flatMap(item => item.displayBinding?.kind === "role" ? [{ actor: item.actorId, id: item.displayBinding.id }] : []);
  const sessionNames = useQueries({ queries: sessions.map(({ key }) => ({
    queryKey: queryKeys.project(projectId, ...agentNameKey(key)), queryFn: ({ signal }: { signal: AbortSignal }) => readAgent(projectId, key, signal), select: agentDisplayName,
  })) });
  const roleNames = useQueries({ queries: roles.map(({ id }) => ({
    queryKey: queryKeys.project(projectId, "role", id, "title"), queryFn: ({ signal }: { signal: AbortSignal }) => readOwnerRole("", projectId, id, signal),
  })) });
  const labels = new Map<string, string>(Object.entries(dutyNames).filter(([name]) => name !== "lead"));
  for (const actor of [...actors, ...mentioned.map(item => item.actorId)]) if (!labels.has(actor)) labels.set(actor, "项目成员");
  sessions.forEach(({ actor }, i) => { if (sessionNames[i]?.data) labels.set(actor, sessionNames[i]!.data!); });
  roles.forEach(({ actor }, i) => { if (roleNames[i]?.data) labels.set(actor, roleNames[i]!.data!.proposal.title); });
  return (text: string) => readableTerms(text).replace(/[A-Za-z][\w-]*/g, word =>
    labels.get(word) ?? (Object.hasOwn(terms, word) ? terms[word]! : word));
}

export function BriefText({ projectId, text, actors }: { projectId: string; text: string; actors?: string[] }) {
  const format = useBriefFormatter(projectId, text, actors);
  return <>{format(text.replace(uuid, "关联记录"))}</>;
}
