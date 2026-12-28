import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Principal } from "@evoloop/contracts";
import { defaultRoleSkillSelection } from "@evoloop/contracts/role-skills";
import type { WorkflowService } from "@evoloop/core";
import { buildServer } from "../src/server.js";
import { teamSkills, type TeamSkillsDeps } from "../src/session-preparation/team-skills.js";

const projectId = "00000000-0000-4000-8000-000000000001", role = (n: number) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, "0")}`;
const principal: Principal = { actorId: "reader", projectIds: [projectId], permissions: ["task"], decisions: false };
const text = (name: string) => `---\nname: ${name}\ndescription: ${name} skill\n---\n\nBody.\n`;
const skill = async (dir: string, name: string) => { await mkdir(join(dir, name), { recursive: true }); await writeFile(join(dir, name, "SKILL.md"), text(name)); };
const path = (name: string) => `.agents/skills/${name}/SKILL.md`;

async function layout() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "evoloop-team-skills-"))), business = join(root, "evoloop"), repo = join(root, "repo"), home = join(root, "home");
  for (const name of ["evoloop-workflow", "shop-lookup"]) await skill(join(business, ".agents/skills"), name);
  await mkdir(join(repo, ".git"), { recursive: true }); await skill(join(repo, ".agents/skills"), "repo-own"); await skill(join(home, ".agents/skills"), "mine");
  return { root, business, repo, home, cleanup: () => rm(root, { recursive: true, force: true }) };
}
interface Given { provider?: string; state?: string; paths?: string[]; add?: string[]; remove?: string[]; cwd?: string }
function deps(l: Awaited<ReturnType<typeof layout>>, roles: Record<string, Given>, asked: string[] = []): TeamSkillsDeps {
  const ids = Object.keys(roles).sort();
  return { home: l.home, fresh: async () => {}, skillRoots: async (_project, id) => ({ businessRoot: l.business, businessPaths: roles[id]!.paths ?? [path("evoloop-workflow")] }), service: {
    // Two at a time: a project has more of them than one page holds.
    listRoles: async (_p: Principal, _project: string, _limit: number, after?: string) => { const from = after ? ids.indexOf(after) + 1 : 0, items = ids.slice(from, from + 2); return { items: items.map(id => ({ id, state: roles[id]!.state ?? "active" })), nextCursor: from + 2 < ids.length ? items.at(-1)! : null }; },
    listRoleRuntimeRevisions: async (_p: Principal, _project: string, id: string) => { asked.push(id); const { provider = "claude", add, remove } = roles[id]!; return add || remove ? [{ provider, skills: { ...defaultRoleSkillSelection(), add: add ?? [], remove: remove ?? [] } }] : []; },
    listRuntimeSessions: async () => ids.filter(id => roles[id]!.cwd).flatMap(id => [{ id: `old-${id}`, roleId: id, cwd: l.home, state: "closed", updatedAt: "2026-01-02T00:00:00.000Z", authorizationScope: "project" }, { id: `s-${id}`, roleId: id, cwd: roles[id]!.cwd, state: "ready", updatedAt: "2026-01-01T00:00:00.000Z", authorizationScope: "project" }]),
  } as unknown as WorkflowService };
}

test("of every usable Role, the skills given to it by name and those that are not there, from the files alone", async () => {
  const l = await layout();
  try {
    const view = await teamSkills(deps(l, {
      [role(1)]: {}, [role(2)]: { paths: [path("evoloop-workflow"), path("shop-lookup"), path("shop-refund")] }, [role(3)]: { state: "retired" },
      [role(4)]: { add: ["mine", "personal:gone", "project:repo-own", "project:not-there", "pdf"], cwd: l.repo }, [role(5)]: { paths: [], add: ["project:repo-own"] },
    }), principal, projectId);
    assert.deepEqual(view.items.map(item => [item.roleId, item.skills.map(one => `${one.source}:${one.name}`), item.missing]), [
      [role(1), ["evoloop:evoloop-workflow"], []],
      [role(2), ["evoloop:evoloop-workflow", "evoloop:shop-lookup"], ["shop-refund"]],
      // What comes with an engine is not in the files: `pdf` may be one of those, and is not said to be missing.
      [role(4), ["evoloop:evoloop-workflow", "project:repo-own", "personal:mine"], ["gone", "not-there"]],
      // It has no Session yet: where its project skills would be is not known.
      [role(5), [], []],
    ]);
    assert.deepEqual(view.items[0]!.skills[0], { name: "evoloop-workflow", source: "evoloop", description: "evoloop-workflow skill", contentHash: createHash("sha256").update(text("evoloop-workflow")).digest("hex") });
    assert.equal(view.commit, null, "not a repository: which version it is cannot be told");
    assert.equal(JSON.stringify(view).includes(l.root), false, "no directory of this computer is in it");
  } finally { await l.cleanup(); }
});

test("every skill the settings name, and which of three it is: not to be used, there or not, or not known to be there", async () => {
  const l = await layout();
  try {
    const mentioned = async (given: Given) => (await teamSkills(deps(l, { [role(1)]: given }), principal, projectId)).items[0]!.mentioned!.map(one => `${one.source ?? "?"}:${one.name} ${one.state}`);
    // Nothing chosen: only the one every Role has. What comes with its work directory by itself was not named by anybody.
    assert.deepEqual(await mentioned({ cwd: l.repo }), ["evoloop:evoloop-workflow there"]);
    assert.deepEqual(await mentioned({ paths: [path("evoloop-workflow"), path("shop-refund")], cwd: l.repo,
      add: ["mine", "personal:gone", "project:not-there", "pdf", "builtin:docx", "tools:lint"], remove: ["repo-own", "personal:old", "xlsx"] }),
      ["evoloop:evoloop-workflow there", "personal:mine there", "evoloop:shop-refund missing", "personal:gone missing", "project:not-there missing",
        // These may come with the engine; `tools:` is no source, but part of the name.
        "?:pdf unsure", "builtin:docx unsure", "?:tools:lint unsure", "?:repo-own off", "personal:old off", "?:xlsx off"]);
    // Without a Session it is not known where its project skills would be.
    assert.deepEqual(await mentioned({ paths: [], add: ["project:repo-own"] }), ["project:repo-own unsure"]);
    // A name that only begins like a source says nothing of where it is from; one named twice is told once.
    assert.deepEqual(await mentioned({ paths: [path("shop-refund")], add: ["builtins", "evoloop:shop-refund"], remove: ["projects"] }), ["evoloop:shop-refund missing", "?:builtins unsure", "?:projects off"]);
    // One that evoLoop gives it stays, whatever is written: it is not said to be unused.
    assert.deepEqual(await mentioned({ remove: ["evoloop-workflow", "evoloop:evoloop-workflow", "personal:evoloop-workflow"] }), ["evoloop:evoloop-workflow there", "personal:evoloop-workflow off"]);
  } finally { await l.cleanup(); }
});

test("with the version it is, so that the whole of a skill can be read at it", async () => {
  const l = await layout();
  try {
    const git = (...args: string[]) => execFileSync("git", ["-C", l.business, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { encoding: "utf8" }).trim();
    git("init", "-q"); git("add", "."); git("commit", "-qm", "one");
    assert.equal((await teamSkills(deps(l, { [role(1)]: {} }), principal, projectId)).commit, git("rev-parse", "HEAD"));
  } finally { await l.cleanup(); }
});

test("over HTTP: for who is signed in, and said not to be there where the service has it not", async () => {
  const token = "r".repeat(32), credentials = [{ token, actorId: "reader", projectIds: [projectId], permissions: [] as Array<"task"> }], service = new Proxy({}, { get: () => async () => null }) as WorkflowService;
  const headers = { authorization: `Bearer ${token}` }, url = `/api/projects/${projectId}/role-skills`, seen: unknown[] = [];
  const bare = await buildServer({ service, credentials }), app = await buildServer({ service, credentials, teamSkills: async (who, project) => { seen.push(who.actorId, project); return { commit: null, items: [] }; } });
  try {
    assert.equal((await bare.inject({ url, headers })).json().code, "CAPABILITY_UNAVAILABLE");
    assert.deepEqual((await app.inject({ url, headers })).json(), { commit: null, items: [] }); assert.deepEqual(seen, ["reader", projectId]);
    assert.equal((await app.inject({ url })).statusCode, 401);
  } finally { await bare.close(); await app.close(); }
});

test("by the settings as they are now, not as they were read some seconds before", async () => {
  const l = await layout(), roles: Record<string, Given> = { [role(1)]: { paths: [path("evoloop-workflow")] } };
  try {
    const view = await teamSkills({ ...deps(l, roles), fresh: async () => { roles[role(1)] = { paths: [path("shop-lookup")] }; } }, principal, projectId);
    assert.deepEqual(view.items[0]!.skills.map(one => one.name), ["shop-lookup"]);
  } finally { await l.cleanup(); }
});

test("what is only where Claude looks is not there for one that runs on Codex", async () => {
  const l = await layout(); await skill(join(l.home, ".claude/skills"), "only-claude");
  try {
    const add = ["personal:only-claude", "mine"], view = await teamSkills(deps(l, { [role(1)]: { paths: [], add, provider: "codex" }, [role(2)]: { paths: [], add, provider: "claude" } }), principal, projectId);
    assert.deepEqual(view.items.map(item => [item.skills.map(one => one.name).sort(), item.missing]), [[["mine"], ["only-claude"]], [["mine", "only-claude"], []]]);
  } finally { await l.cleanup(); }
});
