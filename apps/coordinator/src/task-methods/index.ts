import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { NEW_TASK_METHOD, type TaskMethodInfo } from "@evoloop/contracts";
import { namedKinds, type TaskPart } from "@evoloop/contracts/task-parts";
import type { Reader } from "@evoloop/contracts/ports";
import type { GivenPage, RuleNow, RuleView, WorkRule } from "@evoloop/contracts/work-rules";
import { INTERFACE_TASK_METHOD } from "@evoloop/core";
import { configurationUnknown } from "../configuration-sections.js";
import { currentSkillCommit, readFixedSkill } from "../session-preparation/skills.js";

const run = promisify(execFile);
const safeName = /^[a-z0-9][a-z0-9-]{0,63}$/;

/**
 * One version of a method page, and what a handoff needs to point a Session at the exact text: a skill at one source commit, or, where the project keeps
 * the page as a document, the version of it that somebody agreed to.
 */
export type TaskMethodReference = TaskMethodInfo & { contentHash: string } &
  ({ path: string; commit: string; document?: undefined } | { document: { documentId: string; revisionId: string; agreedBy: string; agreedAt: string }; path?: undefined; commit?: undefined });
/** What a handoff says about a Task's method: a readable skill, a kind not done before, or a name that can no longer be read. */
export type TaskMethodForHandoff = { state: "skill"; method: TaskMethodReference } | { state: "new" } | { state: "unreadable"; name: string };

/**
 * A method skill is a project skill whose front matter says `metadata.kind: task-method`. `metadata.title` is the name people read,
 * `metadata.maturity` is `trial` (the default) or `approved`. `metadata.parts` names what a Task of the kind hands in (`PR、文档`); a page
 * without that line says nothing about it, and the fields are then left out. Any other skill is not a method.
 */
export function parseMethodSkill(name: string, body: string): TaskMethodInfo | null {
  const front = /^---\n([\s\S]*?)\n---\n/.exec(body)?.[1];
  if (!front) return null;
  const field = (key: string) => new RegExp(`^\\s+${key}:\\s*(.+?)\\s*$`, "m").exec(front)?.[1]?.replace(/^["']|["']$/g, "");
  if (field("kind") !== "task-method") return null;
  const line = /^[ \t]+parts:[ \t]*(\S.*?)[ \t]*$/m.exec(front)?.[1]?.replace(/^["']|["']$/g, ""), { kinds, unknown } = namedKinds(line ?? "");
  return { name, title: field("title") || name, maturity: field("maturity") === "approved" ? "approved" : "trial",
    ...(kinds.length && { parts: kinds }), ...(unknown.length && { unknownParts: unknown }) };
}

/** What keeps a text from being the page of that name; null: nothing. */
export function pageProblem(name: string, body: string): string | null {
  const page = parseMethodSkill(name, body);
  return !page ? "开头没有写明是一类活的手册页（metadata.kind: task-method）" : page.unknownParts?.length ? `parts 写了不认得的零件：${page.unknownParts.join("、")}` : null;
}

/** The rules a project keeps as documents: which ones, by the private configuration, and what one says now. `reader`: of the transaction the asker is in. */
export interface RuleReading { of(projectId: string): Promise<WorkRule[]>; read(projectId: string, rule: WorkRule, reader?: Reader): Promise<RuleNow>;
  /** One version as it was given out, whatever counts now; null: it cannot be read. */
  version(projectId: string, documentId: string, revisionId: string): Promise<{ body: string; contentHash: string; agreedBy: string; agreedAt: string } | null> }

/**
 * Reads method skills from the service's own source checkout at its current commit; a commit's answers never change, so they are kept. A page the project
 * keeps as a document is read there instead, once somebody agreed to a version. One that cannot be read there is not there: the page of the code does not
 * take its place. While the configuration that names them is wrong, it is not known which pages those are, and the asker is told that.
 */
export function taskMethodSource(root: string, documents?: RuleReading) {
  const known = new Map<string, TaskMethodReference | null>(), written = new Map<string, string>();
  const now = async (projectId: string, rule: WorkRule, reader?: Reader): Promise<{ rule: RuleView; page: TaskMethodReference | null }> => {
    const found = await documents!.read(projectId, rule, reader);
    if (found.state !== "in_force") return { rule: { ...rule, ...found }, page: null };
    const { body, state, ...version } = found, info = parseMethodSkill(rule.name, body);
    if (!info) return { rule: { ...rule, state: "unreadable", why: pageProblem(rule.name, body)! }, page: null };
    const { contentHash, ...document } = version;
    return { rule: { ...rule, state, ...version }, page: { ...info, contentHash, document } };
  };
  const rules = async (projectId: string, reader?: Reader) => {
    const all = await documents?.of(projectId) ?? [], found: Awaited<ReturnType<typeof now>>[] = [];
    for (const rule of all) found.push(await now(projectId, rule, reader));
    return found;
  };
  const describe = async (name: string, projectId: string, reader?: Reader): Promise<TaskMethodReference | null> => {
    if (!safeName.test(name) || name === NEW_TASK_METHOD) return null;
    const rule = (await documents?.of(projectId))?.find(item => item.name === name), found = rule && await now(projectId, rule, reader);
    if (found && found.rule.state !== "not_agreed" && found.rule.state !== "taken_down") return found.page;
    return ofCode(name);
  };
  const ofCode = async (name: string): Promise<TaskMethodReference | null> => {
    const commit = await currentSkillCommit(root), key = `${commit}:${name}`;
    if (known.has(key)) return known.get(key)!;
    const path = `.agents/skills/${name}/SKILL.md`;
    const skill = await readFixedSkill(root, path, commit).catch(() => null);
    const info = skill ? parseMethodSkill(name, skill.body) : null;
    const reference = skill && info ? { ...info, path, commit, contentHash: skill.contentHash } : null;
    known.set(key, reference);
    return reference;
  };
  const git = async (...args: string[]) => (await run("git", ["-C", root, ...args], { maxBuffer: 64 * 1024 })).stdout.trim();
  const writtenAt = async ({ path, commit }: { path: string; commit: string }): Promise<string | null> => {
    const key = `${commit}:${path}`;
    if (written.has(key)) return written.get(key)!;
    const at = await git("log", "-1", "--format=%cI", commit, "--", path).catch(() => "");
    const found = Number.isNaN(Date.parse(at)) ? null : new Date(at).toISOString();
    if (found) written.set(key, found);
    return found;
  };
  /** Null: the project keeps it as a document, and it cannot be read there. */
  const kept = async (projectId: string) => new Map((await rules(projectId)).filter(({ rule }) => rule.state !== "not_agreed" && rule.state !== "taken_down").map(({ rule, page }) => [rule.name, page]));
  const ofCodeBut = async (others: ReadonlyMap<string, unknown>) => {
    const names = (await git("ls-tree", "-d", "--name-only", `${await currentSkillCommit(root)}:.agents/skills`)).split("\n");
    return (await Promise.all(names.filter(name => safeName.test(name) && !others.has(name)).map(ofCode))).filter(value => value !== null);
  };
  /** Exactly what was given out before. */
  const given = async (projectId: string, { name, contentHash, commit, document }: GivenPage): Promise<TaskMethodReference | null> => {
    const path = `.agents/skills/${name}/SKILL.md`;
    const found = document ? await documents?.version(projectId, document.documentId, document.revisionId) : safeName.test(name) ? await readFixedSkill(root, path, commit!, contentHash) : null;
    const info = found && found.contentHash === contentHash ? parseMethodSkill(name, found.body) : null;
    if (!found || !info) return null;
    return "agreedBy" in found ? { ...info, contentHash, document: { ...document!, agreedBy: found.agreedBy, agreedAt: found.agreedAt } } : { ...info, path, commit: commit!, contentHash };
  };
  return {
    describe,
    async unreadable(name: string, projectId: string, reader?: Reader): Promise<string | null> {
      const rule = (await documents?.of(projectId))?.find(item => item.name === name), found = rule && (await now(projectId, rule, reader)).rule;
      return found?.state === "unreadable" ? found.why : null;
    },
    /** Every rule the project keeps as a document, and what stands there now; without one, nothing. */
    rules: async (projectId: string): Promise<RuleView[]> => (await rules(projectId)).map(found => found.rule),
    async list(projectId: string): Promise<TaskMethodReference[]> {
      const documents = await kept(projectId);
      return [...await ofCodeBut(documents), ...documents.values()].filter(value => value !== null);
    },
    /**
     * The same pages with when what each says was changed last: agreed to, or for one of the code, written there. Null: the source does not know so far back.
     * `unread`: the code cannot be read now, which does not take the documents along.
     */
    async listChanged(projectId: string): Promise<{ items: Array<TaskMethodReference & { changedAt: string | null }>; unread?: true }> {
      const documents = await kept(projectId), code = await ofCodeBut(documents).catch(() => null);
      // A source without its history says of every file that it was written with the oldest commit it has.
      const history = !!code?.length && await git("rev-parse", "--is-shallow-repository").then(shallow => shallow === "false", () => false);
      return { items: await Promise.all([...code ?? [], ...documents.values()].filter(value => value !== null).map(async page => ({ ...page, changedAt: page.document ? page.document.agreedAt : history ? await writtenAt(page) : null }))),
        ...(code ? {} : { unread: true as const }) };
    },
    /** `was`: what the Run was given, where that is known; it is read again as it was, or not at all. */
    async forHandoff(name: string | null | undefined, projectId: string, was?: GivenPage | null): Promise<TaskMethodForHandoff | null> {
      if (!name) return null;
      if (name === NEW_TASK_METHOD) return { state: "new" };
      const method = await (was?.name === name ? given(projectId, was) : describe(name, projectId)).catch(error => { if (configurationUnknown(error)) throw error; return null; });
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

/** Whether a Task follows the prototype page beside its own method: it changes what users see and has the drawing among its pieces. */
export const readsPrototypePage = (method: string | null | undefined, affectsInterface: boolean | undefined, parts: TaskPart[] | null | undefined): boolean =>
  affectsInterface === true && method !== INTERFACE_TASK_METHOD && !!parts?.some(part => part.kind === "prototype" && !part.without);

/** The lines a handoff adds for that second page. `read` as in taskMethodLines. */
export function prototypePageLines(page: TaskMethodForHandoff, audience: "executor" | "acceptor", read: string | null): string {
  if (page.state !== "skill") return "这件任务还改使用者看得到的页面。照原型改界面的那一页现在读不到：每一轮把画稿和做出来的并排比，验的人先读页面，再比画稿。";
  return `这件任务还改使用者看得到的页面，画稿这一样照「${page.method.title}」那一页${audience === "executor"
    ? "的“怎么做”：每一轮把画稿和做出来的并排比。" : "的“怎么验”：先读页面，再和画稿并排比。"}` + (read ? `\n${read}` : "");
}

/** This version of the page, as the record of a Run keeps it. */
export const asGiven = ({ name, title, contentHash, commit, document }: TaskMethodReference): GivenPage & { title: string } =>
  ({ name, title, contentHash, ...(document ? { document: { documentId: document.documentId, revisionId: document.revisionId } } : { commit }) });

/**
 * What an acceptance handoff says about the method. The acceptor reads the same commit and hash the executor was given, through its
 * own Role's fixed-skill route; the read is a CLI subcommand because an acceptance message does not know the acceptor's CLI path.
 */
export function acceptorMethodGuidance(method: TaskMethodForHandoff, projectId: string, roleId: string | null): string {
  return taskMethodLines(method, "acceptor", acceptorRead(method, projectId, roleId));
}
/** The same for the prototype page of a Task that follows it beside its own method. */
export const acceptorPrototypeGuidance = (page: TaskMethodForHandoff, projectId: string, roleId: string | null): string =>
  prototypePageLines(page, "acceptor", acceptorRead(page, projectId, roleId));

/** The CLI subcommand that reads exactly this version; null without a Role, whose route a page of the code is read through. */
export function methodReadCommand(method: TaskMethodForHandoff, projectId: string, roleId: string | null): string | null {
  if (method.state !== "skill") return null;
  const { name, commit, contentHash, document } = method.method;
  if (document) return `get '/api/projects/${projectId}/documents/${document.documentId}/revisions/${document.revisionId}'`;
  return roleId ? `get '/api/projects/${projectId}/roles/${roleId}/skills/${name}?commit=${commit}&hash=${contentHash}'` : null;
}
/** Without a Role there is no command to read a page of the code with, but which version it is has to be told all the same. */
function acceptorRead(method: TaskMethodForHandoff, projectId: string, roleId: string | null): string | null {
  if (method.state !== "skill") return null;
  const read = methodReadCommand(method, projectId, roleId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(roleId) ? roleId : null);
  return read ? `读这份方法的固定版本：${read}` : `固定版本：${method.method.name}，提交 ${method.method.commit}，哈希 ${method.method.contentHash}。`;
}
