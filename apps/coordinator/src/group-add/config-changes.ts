// 群助手, part 2 (§5.9): the private configuration a person changes to add a group, as structured changes. The plan shows each as the line to
// add, the owner reads the same lines, and a test applies them to sample files and reads those with the service's own readers, so a line
// that misses a field fails there and never stops a service that reads the file. Paths and identifiers evoLoop cannot know are placeholders;
// no token or secret is ever part of a change.

export type ConfigChange =
  | { file: "integrations"; at: "runtime.grants"; add: Record<string, unknown> }
  | { file: "integrations"; at: "runtime.materialCli"; add: Record<string, unknown> }
  /** The group into the project's groupHarness entry; `entryIfMissing`: the entry to add first when the project has none (off, record only). */
  | { file: "integrations"; at: "groupHarness.groups"; projectId: string; add: Record<string, unknown>; entryIfMissing?: Record<string, unknown> }
  | { file: "identities"; actorId: string; projectId: string; addSessionId: string }
  /** The doorbell runs one process per group, each with its own file: the whole file. */
  | { file: "doorbell"; whole: Record<string, unknown> };

/** The placeholder for a WeChat sender id, which only the CLI that writes the plan knows (never sent to evoLoop). No spaces: the reader refuses those. */
export const senderPlaceholder = (label: string) => `<${label.replace(/\s+/g, "_")}的发言人标识>`;

/**
 * A Session's own signing entry: the identity that reserved it signs as `cliActorId` through `command`, the CLI the template's entry uses. When
 * that cannot be read the command is a placeholder in angle brackets, to be filled in before the line is added (the reader refuses it as it is).
 */
export function signingChange(projectId: string, sessionId: string, sessionActorId: string | null, cliActorId: string, command: string | null): ConfigChange {
  return { file: "integrations", at: "runtime.materialCli", add: { projectId, sessionId, sessionActorId: sessionActorId ?? "<预留这个会话的身份>", cliActorId,
    command: command ?? "/<填：evoloop CLI 的绝对路径，照模板会话那一项>" } };
}

/** One change as the line a person adds. */
export function changeLine(change: ConfigChange): string {
  switch (change.file) {
    case "integrations":
      if (change.at === "groupHarness.groups")
        return `私有 integrations 的 groupHarness 里项目 ${change.projectId} 那一项，groups 加：${JSON.stringify(change.add)}`
          + (change.entryIfMissing ? `（这个项目还没有 groupHarness 条目时，先加：${JSON.stringify(change.entryIfMissing)}）` : "");
      return `私有 integrations 的 ${change.at} 加一项：${JSON.stringify(change.add)}`;
    case "identities":
      return `私有身份文件：身份 ${change.actorId}（项目 ${change.projectId}）的 sessionIds 加上 "${change.addSessionId}"`;
    case "doorbell":
      return `这个群的门铃配置文件（一个群一个）：${JSON.stringify(change.whole)}`;
  }
}

/** The files with the changes made, as a person would make them: for checking that the readers take them. */
export function applyChanges(integrations: Record<string, unknown>, identities: Array<Record<string, unknown>>, changes: ConfigChange[]):
  { integrations: Record<string, unknown>; identities: Array<Record<string, unknown>>; doorbells: Array<Record<string, unknown>> } {
  const config = structuredClone(integrations) as Record<string, any>, people = structuredClone(identities) as Array<Record<string, any>>;
  const doorbells: Array<Record<string, unknown>> = [];
  for (const change of changes) {
    if (change.file === "doorbell") { doorbells.push(change.whole); continue; }
    if (change.file === "identities") {
      const entry = people.find(p => p.actorId === change.actorId && (p.projectIds as string[]).includes(change.projectId));
      if (!entry) throw new Error(`identity ${change.actorId} is not in the identity file`);
      if (Array.isArray(entry.sessionIds) && !entry.sessionIds.includes(change.addSessionId)) entry.sessionIds.push(change.addSessionId);
      continue;
    }
    if (change.at === "groupHarness.groups") {
      config.groupHarness ??= [];
      let entry = config.groupHarness.find((e: { projectId: string }) => e.projectId === change.projectId);
      if (!entry) { if (!change.entryIfMissing) throw new Error("no groupHarness entry"); entry = structuredClone(change.entryIfMissing); config.groupHarness.push(entry); }
      (entry.groups ??= []).push(change.add);
      continue;
    }
    config.runtime ??= { enabled: true };
    const key = change.at === "runtime.grants" ? "grants" : "materialCli";
    (config.runtime[key] ??= []).push(change.add);
  }
  return { integrations: config, identities: people, doorbells };
}
