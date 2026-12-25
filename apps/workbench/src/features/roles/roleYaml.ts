// The duty's text as a Role YAML file, the same file `evoloop role plan|apply` reads (docs/development/agent-cli.md,
// 职责与团队 YAML), and the reverse: a pasted or edited file checked the way the CLI checks it, then turned into a
// role.revise command. A file never decides anything: accepting the revision is still role.decide, with a reason.
// The page never runs `team apply`. The YAML parser is loaded only when a file is previewed.
import { roleProposalSchema, type RoleRecord, type RoleRevision, type StoredRoleProposal } from "@evoloop/contracts/roles";
import type { RoleSettingsRevision } from "@evoloop/contracts/role-settings";
import { fieldLabels } from "./roleStanding";

const order = ["title", "roleClass", "templateKey", "goal", "independentResponsibility", "ownerScope", "inputs", "writableAssets", "deliverables",
  "triggers", "workflow", "handoffBoundary", "firstTaskId", "evidence", "alternatives", "baseline", "expectedEffect", "costLimit", "trialDays",
  "reviewAtUtc", "exitCriteria"];
const reserved = /^(?:true|false|null|yes|no|on|off|y|n|~)$/i;
/** A plain scalar when YAML reads it back as the same string; a double-quoted (JSON) one otherwise. */
export function scalar(value: unknown): string {
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  const text = String(value ?? "");
  const plain = text.length > 0 && !/^[\s\-?:,[\]{}#&*!|>'"%@`0-9.+]/.test(text) && !/[\n\r\t]|: |:$| #|\s$/.test(text) && !text.includes("#") && !reserved.test(text);
  return plain ? text : JSON.stringify(text);
}

function block(value: unknown, indent: string): string[] {
  if (Array.isArray(value)) {
    if (!value.length) return [`${indent}[]`];
    return value.flatMap(item => {
      if (item && typeof item === "object" && !Array.isArray(item)) {
        const [first, ...rest] = Object.entries(item as Record<string, unknown>);
        if (!first) return [`${indent}- {}`];
        return [`${indent}- ${first[0]}: ${scalar(first[1])}`, ...rest.map(([key, inner]) => `${indent}  ${key}: ${scalar(inner)}`)];
      }
      return [`${indent}- ${scalar(item)}`];
    });
  }
  return [`${indent}${scalar(value)}`];
}

/** How the Role runs as role.yml set it: not part of the decided text, written by `evoloop project apply`, not by a revision from this page. */
export type AppliedSettings = Pick<RoleSettingsRevision, "version" | "spec"> | null;
const settingKeys = ["skills", "can", "runtime", "needs"] as const;

function settingsLines(settings: AppliedSettings): string[] {
  const spec = settings?.spec;
  if (!settings || !spec) return [];
  // An empty list is written `[]`: a bare key reads back as null, which the file's reader refuses (`can: []` grants no engine action).
  const list = (name: string, values: readonly string[] | undefined, indent: string) => !values ? []
    : values.length ? [`${indent}${name}:`, ...values.map(value => `${indent}  - ${scalar(value)}`)] : [`${indent}${name}: []`];
  return [...list("skills", spec.skills, ""), ...list("can", spec.can, ""),
    ...(spec.runtime ? ["runtime:", ...(spec.runtime.provider ? [`  provider: ${spec.runtime.provider}`] : []), ...list("models", spec.runtime.models, "  ")] : []), ...list("needs", spec.needs, ""),
    `settingsVersion: ${settings.version}`];
}

/** The same value with every object's keys in one order, so two writings of one setting compare equal. */
const canonical = (value: unknown): string => JSON.stringify(value, (_, inner) => inner && typeof inner === "object" && !Array.isArray(inner)
  ? Object.fromEntries(Object.entries(inner as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) : inner);

/** The text of one revision as a Role file, ready for a revision: `expectedVersion` is the duty's current version, `reason` left to fill. */
export function roleYaml(role: Pick<RoleRecord, "projectId" | "id" | "version">, revision: Pick<RoleRevision, "version" | "proposal">, heading: string,
  settings: AppliedSettings = null): string {
  const spec = revision.proposal as unknown as Record<string, unknown>;
  const keys = [...order.filter(key => key in spec), ...Object.keys(spec).filter(key => !order.includes(key))];
  const lines = [
    `# ${heading}`,
    "apiVersion: evoloop/v1", "kind: Role", `projectId: ${scalar(role.projectId)}`, `roleId: ${scalar(role.id)}`,
    `expectedVersion: ${role.version}  # 照抄；别人先改了会被拒`,
    `reason: ""  # 改版时必填：为什么改`,
    ...settingsLines(settings),
    "spec:",
  ];
  for (const key of keys) {
    const value = spec[key];
    if (value === undefined) continue;
    if (Array.isArray(value)) lines.push(`  ${key}:`, ...block(value, "    "));
    else lines.push(`  ${key}: ${scalar(value)}`);
  }
  return `${lines.join("\n")}\n`;
}

export type YamlCheck = { ok: true; text: string } | { ok: false; text: string } | { ok: "warn"; text: string };
export interface ParsedRevision {
  command: { type: "role.revise"; roleId: string; expectedVersion: number; proposal: StoredRoleProposal; reason: string };
  checks: YamlCheck[];
  /** Every check passed: the command may be sent. */
  ready: boolean;
}

/** Reads one Role file the way `role plan` reads it, and checks it against this duty now. Throws with a sentence a person can act on. */
export async function parseRoleYaml(text: string, role: Pick<RoleRecord, "projectId" | "id" | "version">,
  facts: { nowUtc: string; firstTaskOpen(taskId: string): Promise<boolean | null>; settings?: AppliedSettings }): Promise<ParsedRevision> {
  if (new TextEncoder().encode(text).length > 256 * 1024) throw new Error("文件超过 256 KiB；职责书用不了这么长。");
  const { isAlias, isNode, parseDocument, visit } = await import("yaml");
  let value: unknown;
  try {
    const doc = parseDocument(text, { version: "1.2", schema: "core", uniqueKeys: true, stringKeys: true, prettyErrors: false });
    if (doc.errors.length || doc.warnings.length || doc.directives?.yaml.explicit) throw new Error(doc.errors[0]?.message ?? "invalid");
    visit(doc, (_, node, path) => {
      if (path.length > 32 || isAlias(node) || isNode(node) && (node.tag || "anchor" in node && node.anchor)) throw new Error("plain");
    });
    value = doc.toJS({ maxAliasCount: 0 });
  } catch {
    throw new Error("读不成一份普通 YAML：不能有重名的键、指令、锚点、别名或标签，缩进也要对齐。");
  }
  const file = value as Record<string, unknown> | null;
  if (!file || typeof file !== "object" || Array.isArray(file)) throw new Error("文件里没有职责：应以 apiVersion、kind、projectId、roleId 开头。");
  const known = new Set(["apiVersion", "kind", "projectId", "roleId", "expectedVersion", "reason", "spec", ...settingKeys, "settingsVersion"]);
  const stray = Object.keys(file).filter(key => !known.has(key));
  if (stray.length) throw new Error(`文件里有职责文件不认的字段：${stray.slice(0, 4).join("、")}。`);
  if (file.apiVersion !== "evoloop/v1" || file.kind !== "Role") throw new Error("这不是职责文件：apiVersion 应是 evoloop/v1，kind 应是 Role。");
  if (file.projectId !== role.projectId) throw new Error("文件写的是另一个项目；这里只能改本项目的职责。");
  if (file.roleId !== role.id) throw new Error("文件写的是另一项职责；新职责请用职责条末尾的“提一项新职责”。");
  const reason = typeof file.reason === "string" ? file.reason.trim() : "";
  const parsed = roleProposalSchema.safeParse(file.spec);
  if (!parsed.success) {
    const label = (key: string) => fieldLabels.find(([name]) => name === key)?.[1] ?? key;
    const fields = [...new Set(parsed.error.issues.map(issue => issue.path.length ? label(String(issue.path[0])) : "spec"))].slice(0, 4);
    throw new Error(`职责书有字段不合要求：${fields.join("、")}。每项都要写；依据要有一条缺口、一条效果、一条成本，备选办法四种都要写。`);
  }
  const proposal = parsed.data;
  const checks: YamlCheck[] = [{ ok: true, text: "是一份普通 YAML，没有锚点、别名、标签或重名的键" }];
  const expected = file.expectedVersion;
  checks.push(expected === role.version ? { ok: true, text: `项目、职责对得上；版本还是第 ${role.version} 版，没人先改` }
    : { ok: false, text: `文件照抄的是第 ${String(expected)} 版，职责现在是第 ${role.version} 版：先看看别人改了什么，再按新版本重新导出` });
  checks.push(reason ? { ok: true, text: `写了修订理由：“${reason.length > 40 ? `${reason.slice(0, 40)}…` : reason}”` }
    : { ok: false, text: "还没写修订理由（reason）：接受的人要看到为什么改" });
  const inFile = Object.fromEntries(settingKeys.flatMap(key => file[key] === undefined ? [] : [[key, file[key]]]));
  if (Object.keys(inFile).length && canonical(inFile) !== canonical(facts.settings?.spec ?? {}))
    checks.push({ ok: "warn", text: "文件里的 skills、can、runtime 和现在用的不一样：这里只改职责书，这几项用 evoloop project apply 改" });
  const open = await facts.firstTaskOpen(proposal.firstTaskId);
  checks.push(open === true ? { ok: true, text: "首项任务还没关" }
    : open === false ? { ok: false, text: "首项任务已经做完或取消了：修订要换一项还没关的首项任务" }
      : { ok: "warn", text: "首项任务没读到；提交时服务会再核" });
  const now = Date.parse(facts.nowUtc), review = Date.parse(proposal.reviewAtUtc);
  checks.push(review > now && review <= now + proposal.trialDays * 86_400_000 ? { ok: true, text: "回看日在以后，也在试行天数之内" }
    : { ok: false, text: review <= now ? "回看日已经过了：修订要写一个以后的回看日" : `回看日超出了 ${proposal.trialDays} 天的试行期` });
  return {
    command: { type: "role.revise", roleId: role.id, expectedVersion: Number(expected), proposal, reason },
    checks, ready: checks.every(check => check.ok !== false),
  };
}
