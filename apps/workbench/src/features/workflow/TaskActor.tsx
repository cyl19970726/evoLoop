import { dutyName, plainNames } from "../../shared/actorNames";
import { useProjectMembers } from "../../shared/projectConfiguration";
import { useSessionName } from "../../shared/ui/RecordName";
import { nameOnly } from "../../shared/workPresentation";

const uuid = /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi;
const detailWords: Record<string, string> = {
  "等待承接确认": "等确认接手", "接手回执未到": "还没有人确认接手", "作者已提交封存意图": "作者已提交成果，正在登记",
  "首次任务修订": "最初登记", "固定原件": "登记时的原文",
};
function readableTerms(text: string) {
  return text.replace(/等待承接确认|接手回执未到|作者已提交封存意图|首次任务修订|固定原件/g, word => detailWords[word]!);
}
const terms: Record<string, string> = { Run: "运行", Turn: "对话轮次", failed: "未通过", notUsed: "尚未采用", used: "已采用" };

export function SessionLabel({ projectId, id }: { projectId: string; id: string }) {
  return <>{nameOnly("智能体", useSessionName(projectId, id))}</>;
}

/** Names come from signing bindings, never from the list of sessions a member may access. */
export function TaskActor({ projectId, actor, me, fallback = "项目成员" }: { projectId: string; actor?: string | null | undefined; me?: string; fallback?: string }) {
  useProjectMembers(projectId);
  return <>{actor && actor === me ? "我" : dutyName(actor) ?? fallback}</>;
}

export function useBriefFormatter(projectId: string, actors: string[] = []) {
  useProjectMembers(projectId);
  return (text: string) => readableTerms(plainNames(text)).replace(/[A-Za-z][\w-]*/g, word =>
    Object.hasOwn(terms, word) ? terms[word]! : actors.includes(word) ? dutyName(word)! : word);
}

export function BriefText({ projectId, text, actors }: { projectId: string; text: string; actors?: string[] }) {
  const format = useBriefFormatter(projectId, actors);
  return <>{format(text.replace(uuid, "关联记录"))}</>;
}
