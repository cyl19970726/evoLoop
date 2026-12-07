import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { NEW_TASK_METHOD, type TaskMethodInfo } from "@evoloop/contracts";
import { currentSkillCommit, readFixedSkill } from "../session-preparation/skills.js";

const run = promisify(execFile);
const safeName = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** A method skill at one source commit: what a handoff needs to point a Session at the exact text. */
export interface TaskMethodReference extends TaskMethodInfo { path: string; commit: string; contentHash: string }
/** What a handoff says about a Task's method: a readable skill, a kind not done before, or a name that can no longer be read. */
export type TaskMethodForHandoff = { state: "skill"; method: TaskMethodReference } | { state: "new" } | { state: "unreadable"; name: string };

/**
 * A method skill is a project skill whose front matter says `metadata.kind: task-method`. `metadata.title` is the name people read,
 * `metadata.maturity` is `trial` (the default) or `approved`. Any other skill is not a method.
 */
export function parseMethodSkill(name: string, body: string): TaskMethodInfo | null {
  const front = /^---\n([\s\S]*?)\n---\n/.exec(body)?.[1];
  if (!front) return null;
  const field = (key: string) => new RegExp(`^\\s+${key}:\\s*(.+?)\\s*$`, "m").exec(front)?.[1]?.replace(/^["']|["']$/g, "");
  if (field("kind") !== "task-method") return null;
  return { name, title: field("title") || name, maturity: field("maturity") === "approved" ? "approved" : "trial" };
}

/** Reads method skills from the service's own source checkout at its current commit; a commit's answers never change, so they are kept. */
export function taskMethodSource(root: string) {
  const known = new Map<string, TaskMethodReference | null>();
  const describe = async (name: string): Promise<TaskMethodReference | null> => {
    if (!safeName.test(name) || name === NEW_TASK_METHOD) return null;
    const commit = await currentSkillCommit(root), key = `${commit}:${name}`;
    if (known.has(key)) return known.get(key)!;
    const path = `.agents/skills/${name}/SKILL.md`;
    const skill = await readFixedSkill(root, path, commit).catch(() => null);
    const info = skill ? parseMethodSkill(name, skill.body) : null;
    const reference = skill && info ? { ...info, path, commit, contentHash: skill.contentHash } : null;
    known.set(key, reference);
    return reference;
  };
  return {
    describe,
    async list(): Promise<TaskMethodReference[]> {
      const commit = await currentSkillCommit(root);
      const { stdout } = await run("git", ["-C", root, "ls-tree", "-d", "--name-only", `${commit}:.agents/skills`], { maxBuffer: 64 * 1024 });
      const found = await Promise.all(stdout.split("\n").filter(name => safeName.test(name)).map(describe));
      return found.filter((value): value is TaskMethodReference => value !== null);
    },
    async forHandoff(name: string | null | undefined): Promise<TaskMethodForHandoff | null> {
      if (!name) return null;
      if (name === NEW_TASK_METHOD) return { state: "new" };
      const method = await describe(name).catch(() => null);
      return method ? { state: "skill", method } : { state: "unreadable", name };
    },
  };
}
export type TaskMethodSource = ReturnType<typeof taskMethodSource>;

export const threeQuestions = "结果给谁用？用完他能做到什么？验收者怎样照做一遍？";

/**
 * The lines a handoff adds about the Task's method. The executor and the acceptor get the same skill at the same commit and hash;
 * only the sentence about what to do with it differs. `read` is the reader's own command for the fixed text, or null when it has none.
 */
export function taskMethodLines(method: TaskMethodForHandoff, audience: "executor" | "acceptor", read: string | null): string {
  if (method.state === "new") return audience === "executor"
    ? `这类事以前没做过，没有现成方法。动手前先答三问，并把答案写进交付：${threeQuestions}`
    : `这类事以前没做过，没有现成方法。按三问验收：${threeQuestions}像使用的人那样照做一遍，做成任务目的里的那件事才算通过；数据和测试对不对是作者的自检，不算验收。`;
  if (method.state === "unreadable") return `这项任务记的方法「${method.name}」现在读不到，按任务正文和完成条件做，并在结果里说明没读到方法。`;
  const { title, maturity } = method.method;
  const use = audience === "executor"
    ? "照它的“怎么做”执行；验收者会照同一份的“怎么验”来验。"
    : "照它的“怎么验”验收：像使用的人那样照做一遍，做成任务目的里的那件事才算通过；数据和测试对不对是作者的自检，不算验收。";
  return `方法「${title}」（${maturity === "approved" ? "已认可" : "试行"}）。${use}` + (read ? `\n${read}` : "");
}

/**
 * What an acceptance handoff says about the method. The acceptor reads the same commit and hash the executor was given, through its
 * own Role's fixed-skill route; the read is a CLI subcommand because an acceptance message does not know the acceptor's CLI path.
 */
export function acceptorMethodGuidance(method: TaskMethodForHandoff, projectId: string, roleId: string | null): string {
  const read = method.state === "skill" && roleId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(roleId)
    ? `读这份方法的固定版本：get '/api/projects/${projectId}/roles/${roleId}/skills/${method.method.name}?commit=${method.method.commit}&hash=${method.method.contentHash}'` : null;
  return taskMethodLines(method, "acceptor", read);
}
