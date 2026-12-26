// A project directory: role, team and flow files checked against each other and against what the project has applied,
// shown as one diff and applied in dependency order (Roles and their settings, then the team, then flows) under one hash.
// Identities, tokens and Sessions are not in the directory: they are created apart, and a member names a Session that
// already exists.
import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import type { Command } from "@evoloop/contracts";
import type { RoleRecord } from "@evoloop/contracts/roles";
import type { RoleSettingsRevision, RoleSettingsSpec } from "@evoloop/contracts/role-settings";
import { teamChannels, type Team } from "@evoloop/contracts/team-spec";
import { flowProblems, type FlowRevision, type FlowSpec } from "@evoloop/contracts/flow";
import { RequestInputError } from "./requests.js";
import { readManifest } from "./team-manifest.js";

type Manifest = Awaited<ReturnType<typeof readManifest>>;
export interface ProjectFile { path: string; kind: "role" | "team" | "flow"; manifest: Manifest }
export interface AppliedState {
  roles: RoleRecord[];
  roleSettings: RoleSettingsRevision[];
  team: { version: number; spec: Team | null } | null;
  flows: FlowRevision[];
}
export interface ProjectProblem { path: string; code: string; message: string }
export interface ProjectChange { path: string; kind: string; name: string; action: "create" | "update" | "unchanged"; fields: string[] }
export interface ProjectStep { path: string; label: string; command: (operationId: string) => Command }

const kindOf = (name: string): ProjectFile["kind"] | null =>
  name === "team.yml" || name.endsWith(".team.yml") ? "team" : name.endsWith(".role.yml") ? "role" : name.endsWith(".flow.yml") ? "flow" : null;

/** Every `*.role.yml`, `team.yml` (or `*.team.yml`) and `*.flow.yml` under the directory; other files are refused. */
export async function readProjectDirectory(dir: string): Promise<{ projectId: string; files: ProjectFile[] }> {
  const files: ProjectFile[] = [];
  const walk = async (at: string, depth: number): Promise<void> => {
    if (depth > 3) throw new RequestInputError("Keep the project directory at most three levels deep.");
    for (const entry of (await readdir(at, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) { await walk(path, depth + 1); continue; }
      if (entry.name.toLowerCase().endsWith(".md")) continue;
      const kind = entry.isFile() ? kindOf(entry.name) : null;
      if (!kind) throw new RequestInputError(`${relative(dir, path)}: name files *.role.yml, team.yml or *.flow.yml; nothing else belongs here.`);
      if (files.length >= 200) throw new RequestInputError("A project directory holds at most 200 files.");
      files.push({ path: relative(dir, path), kind, manifest: await readManifest(path, kind) });
    }
  };
  await walk(dir, 0);
  const projects = new Set(files.map(f => f.manifest.projectId));
  if (!files.length) throw new RequestInputError("The directory has no role, team or flow file.");
  if (projects.size !== 1) throw new RequestInputError("Every file of a project directory names the same projectId.");
  if (files.filter(f => f.kind === "team").length > 1) throw new RequestInputError("A project directory has one team file.");
  return { projectId: [...projects][0]!, files };
}

const canonical = (value: unknown): string => JSON.stringify(value, (_, v) =>
  v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
const changedFields = (before: Record<string, unknown> | null | undefined, after: Record<string, unknown>) =>
  [...new Set([...Object.keys(before ?? {}), ...Object.keys(after)])].filter(k => canonical(before?.[k]) !== canonical(after[k])).sort();

type RoleIntent = { roleId: string; proposal: Record<string, unknown>; reason?: string };
const roleIntent = (f: ProjectFile) => f.manifest.intent as RoleIntent;
const teamOf = (files: ProjectFile[]) => files.find(f => f.kind === "team");

/**
 * What the files ask of each other and of the applied project: every member's Role exists (in the directory or the
 * project); every Flow step names a member bound to a Session; no two Flows claim a task kind; the notice target is a
 * member; and, where channels are declared, every member with a Session can receive work (a channel, a line its squad
 * brings, a Flow step or the notices).
 */
export function projectProblems(files: ProjectFile[], applied: AppliedState): ProjectProblem[] {
  const problems: ProjectProblem[] = [];
  const roleIds = new Set([...applied.roles.filter(r => !["retired", "rejected"].includes(r.state)).map(r => r.id),
    ...files.filter(f => f.kind === "role").map(f => roleIntent(f).roleId)]);
  const seen = new Map<string, string>();
  for (const f of files.filter(f => f.kind === "role")) {
    const id = roleIntent(f).roleId;
    if (seen.has(id)) problems.push({ path: f.path, code: "ROLE_DUPLICATE", message: `Role ${id} is also written in ${seen.get(id)}` });
    seen.set(id, f.path);
  }
  const teamFile = teamOf(files);
  const team = teamFile ? (teamFile.manifest.intent as { spec: Team }).spec : applied.team?.spec ?? null;
  const teamPath = teamFile?.path ?? "(applied team)";
  for (const m of team?.members ?? [])
    if (!roleIds.has(m.roleId)) problems.push({ path: teamPath, code: "ROLE_UNKNOWN", message: `member ${m.name}: Role ${m.roleId} is neither in the directory nor in the project` });
  const flowFiles = files.filter(f => f.kind === "flow");
  const dirNames = new Set(flowFiles.map(f => (f.manifest.intent as { name: string }).name));
  const others: FlowRevision[] = [...applied.flows.filter(f => !dirNames.has(f.name))];
  const names = new Map<string, string>();
  for (const f of flowFiles) {
    const { name, spec } = f.manifest.intent as { name: string; spec: FlowSpec };
    if (names.has(name)) problems.push({ path: f.path, code: "FLOW_DUPLICATE", message: `Flow ${name} is also written in ${names.get(name)}` });
    names.set(name, f.path);
    for (const p of flowProblems(name, spec, team, others)) problems.push({ path: f.path, code: p.code, message: `${p.path}: ${p.message}` });
    others.push({ projectId: f.manifest.projectId, name, version: 0, spec, teamVersion: null, actorId: "", reason: "", at: "" });
  }
  if (team?.channels) {
    const reached = new Set<string>();
    for (const c of teamChannels(team)) ("between" in c ? c.between : [c.to]).forEach(n => reached.add(n));
    if (team.notices) reached.add(team.notices.to);
    for (const f of flowFiles) for (const c of (f.manifest.intent as { spec: FlowSpec }).spec.checks) c.to.forEach(n => reached.add(n));
    for (const m of team.members) if (m.sessionId && !reached.has(m.name))
      problems.push({ path: teamPath, code: "MEMBER_UNREACHABLE", message: `member ${m.name} is in no channel, Flow step or notices: nothing can reach its Session` });
  }
  return problems;
}

/** The changes against what is applied, and the commands that make them, in dependency order. */
export function projectPlan(files: ProjectFile[], applied: AppliedState, options: { createOperationId?: string } = {}) {
  const changes: ProjectChange[] = [], steps: ProjectStep[] = [];
  const rolesById = new Map(applied.roles.map(r => [r.id, r]));
  const settingsById = new Map(applied.roleSettings.map(s => [s.roleId, s]));
  const roleFiles = files.filter(f => f.kind === "role");
  // The first Role of an empty project is bootstrapped (no firstTaskId), so it goes first.
  roleFiles.sort((a, b) => Number("firstTaskId" in roleIntent(a).proposal) - Number("firstTaskId" in roleIntent(b).proposal));
  for (const f of roleFiles) {
    const intent = roleIntent(f), current = rolesById.get(intent.roleId);
    const title = String(intent.proposal.title ?? intent.roleId);
    const fields = changedFields(current?.proposal as Record<string, unknown> | undefined, intent.proposal);
    changes.push({ path: f.path, kind: "Role", name: title, action: !current ? "create" : fields.length ? "update" : "unchanged", fields });
    if (!current) {
      const bootstrap = !("firstTaskId" in intent.proposal);
      if (bootstrap && applied.roles.length)
        throw new RequestInputError(`${f.path}: a Role without firstTaskId can only be the first Role of an empty project.`);
      if (bootstrap && !options.createOperationId)
        throw new RequestInputError(`${f.path}: the project has no Role yet; pass --create-operation with the project's project.create operation ID.`);
      steps.push({ path: f.path, label: bootstrap ? "role.bootstrap" : "role.propose", command: operationId => f.manifest.command(operationId,
        bootstrap ? { projectCreateOperationId: options.createOperationId } : {}) });
    } else if (fields.length) {
      // The project's bootstrapped first Role (the Leader) has no first Task, so its revisions do not name one either.
      if (!(intent.proposal as { firstTaskId?: string }).firstTaskId && (current.proposal as { firstTaskId?: string } | undefined)?.firstTaskId)
        throw new RequestInputError(`${f.path}: revising a Role needs a firstTaskId in its proposal.`);
      const p = intent.proposal as { firstTaskId?: string; templateKey?: string; roleClass?: string };
      if (!p.firstTaskId && (p.templateKey !== "lead" || p.roleClass !== "system"))
        throw new RequestInputError(`${f.path}: a Role revision without a firstTaskId keeps templateKey lead and roleClass system.`);
      steps.push({ path: f.path, label: "role.revise", command: operationId => f.manifest.command(operationId,
        { type: "role.revise", expectedVersion: current.version, reason: intent.reason ?? "Applied from the project directory" }) });
    }
    const settings = f.manifest.settingsIntent as { spec: RoleSettingsSpec } | undefined, now = settingsById.get(intent.roleId);
    if (settings) {
      const sFields = changedFields(now?.spec as Record<string, unknown> | null | undefined, settings.spec as Record<string, unknown>);
      changes.push({ path: f.path, kind: "RoleSettings", name: title, action: !now?.spec ? "create" : sFields.length ? "update" : "unchanged", fields: sFields });
      if (sFields.length) steps.push({ path: f.path, label: "role.settings.configure",
        command: operationId => f.manifest.settingsCommand!(operationId, { expectedVersion: now?.version ?? 0 }) });
    }
  }
  const teamFile = teamOf(files);
  if (teamFile) {
    const spec = (teamFile.manifest.intent as { spec: Team }).spec;
    const fields = changedFields(applied.team?.spec as Record<string, unknown> | null | undefined, spec as Record<string, unknown>);
    changes.push({ path: teamFile.path, kind: "Team", name: "team", action: !applied.team?.spec ? "create" : fields.length ? "update" : "unchanged", fields });
    if (fields.length) steps.push({ path: teamFile.path, label: "team.configure",
      command: operationId => teamFile.manifest.command(operationId, { expectedVersion: applied.team?.version ?? 0 }) });
  }
  for (const f of files.filter(f => f.kind === "flow")) {
    const { name, spec } = f.manifest.intent as { name: string; spec: FlowSpec };
    const current = applied.flows.find(x => x.name === name);
    const fields = changedFields(current?.spec as Record<string, unknown> | null | undefined, spec as Record<string, unknown>);
    changes.push({ path: f.path, kind: "Flow", name, action: !current?.spec ? "create" : fields.length ? "update" : "unchanged", fields });
    if (fields.length) steps.push({ path: f.path, label: "flow.configure",
      command: operationId => f.manifest.command(operationId, { expectedVersion: current?.version ?? 0 }) });
  }
  return { changes, steps };
}

/**
 * One hash over the files' bytes and the applied versions the plan was made against: a changed file or a change in the
 * project since the plan (another revision of a Role, its settings, the team or a Flow) makes apply refuse.
 */
export function projectHash(files: ProjectFile[], applied: AppliedState): string {
  const h = createHash("sha256");
  for (const f of [...files].sort((a, b) => a.path.localeCompare(b.path))) h.update(`${f.path}\0${f.manifest.hash}\n`);
  h.update(canonical({ roles: applied.roles.map(r => [r.id, r.version, r.state]).sort(), settings: applied.roleSettings.map(s => [s.roleId, s.version]).sort(),
    team: applied.team?.version ?? 0, flows: applied.flows.map(f => [f.name, f.version]).sort() }));
  return h.digest("hex");
}
