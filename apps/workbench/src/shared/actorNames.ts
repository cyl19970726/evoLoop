// Identity labels are scoped to the member directory of the project currently open in this workbench.
import type { ProjectMember, ProjectMembersView } from "@evoloop/contracts/project-configuration";
import { queryClient } from "./queryClient";
import { configurationKeys } from "./projectConfiguration";
import { queryKeys } from "./query";
import { actorKind } from "./actorKind";
import { readerName } from "./readerNames";

type NameFields = Pick<ProjectMember, "actorId" | "displayName" | "roleTitle" | "identityKind" | "displayBinding">;
export function memberName(member: NameFields): string {
  return member.displayName ? readerName(member.displayName) : (member.roleTitle ? readerName(member.roleTitle) : member.identityKind === "human" ? "项目成员" : "智能体") + "（未登记名字）";
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export function nameDirectory(members: readonly NameFields[]) {
  const labels = new Map(members.map(member => [member.actorId, memberName(member)]));
  const sessionLabels = new Map<string, string | null>();
  for (const member of members) {
    const binding = member.displayBinding;
    if (binding?.kind === "session") sessionLabels.set(binding.id, sessionLabels.has(binding.id) ? null : memberName(member));
  }
  const keys = [...labels.keys()].filter(id => id !== "lead").sort((a, b) => b.length - a.length);
  const words = keys.length ? new RegExp(`(?<![\\w-])(?:${keys.map(escape).join("|")})(?![\\w-])`, "giu") : null;
  const names = [...new Set(labels.values())].map(escape).join("|");
  const spaces = names ? new RegExp(`(?<=\\p{Script=Han})\\s+(?=${names})|(?<=${names})\\s+(?=\\p{Script=Han})`, "gu") : null;
  return { labels, sessionLabels, text(value: string) {
    if (!words || !spaces) return value;
    const text = value.replace(words, word => word === "Leader" ? word : labels.get(word) ?? labels.get(word.toLowerCase()) ?? word);
    return text.replace(/需求身份/gu, () => labels.get("requirements") ?? "需求身份").replace(spaces, "");
  }};
}
const empty = nameDirectory([]);
const directories = new WeakMap<ProjectMembersView, ReturnType<typeof nameDirectory>>();
export function currentNames() {
  const project = typeof location === "undefined" ? undefined : /^\/p\/([^/]+)/.exec(location.pathname)?.[1];
  const view = project && queryClient.getQueryData<ProjectMembersView>(queryKeys.project(project, ...configurationKeys.members));
  if (!view || view.status !== "available") return empty;
  let names = directories.get(view);
  if (!names) { names = nameDirectory(view.items); directories.set(view, names); }
  return names;
}
export function dutyName(actorId: string | null | undefined, me?: string, directory = currentNames()): string | null {
  const value = actorId?.trim() ?? "";
  if (!value) return null;
  if (value === me) return "你";
  const name = directory.labels.get(value);
  if (name) return name;
  const kind = actorKind(value);
  if (kind === "worker") return "自动执行方";
  if (kind === "schedule") return "日程";
  return "项目成员（未登记名字）";
}
export function plainNames(text: string | null | undefined, directory = currentNames()): string {
  return directory.text(text ?? "");
}
