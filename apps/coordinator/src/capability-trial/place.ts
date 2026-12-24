import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { browserSkill } from "@evoloop/contracts/capabilities";
import type { RoleSkillSelection } from "@evoloop/contracts/role-skills";
import type { CapabilityTrialTurn, RuntimeCapabilityListing, RuntimeProvider } from "@evoloop/contracts/runtime";
import { claudePlanContent, codexSkillConfig, decideDiscovered, discoverSkills, materializeSkillPlan, type DiscoveredSkill, type SkillRoots } from "../session-preparation/role-skills.js";
import type { CapabilitySetup } from "./service.js";

/** The skills a Role's Sessions load on this engine, as files. Built-ins come with the engine; Codex finds personal ones by itself. */
async function roleSkills(roots: SkillRoots, selection: RoleSkillSelection, provider: RuntimeProvider): Promise<DiscoveredSkill[]> {
  const { skills } = await discoverSkills(roots);
  return skills.filter(skill => decideDiscovered(skill, selection).selected && (provider === "claude" || !skill.claudeNative && skill.source !== "personal"));
}

export async function capabilitySetup(roots: SkillRoots, selection: RoleSkillSelection, provider: RuntimeProvider, askInTurn: boolean): Promise<CapabilitySetup> {
  const has = (await roleSkills(roots, selection, provider)).some(skill => skill.name === browserSkill);
  const facts = { selection: { ...selection, add: [...selection.add].sort(), remove: [...selection.remove].sort() }, business: [...roots.businessPaths].sort(), browser: has, askInTurn };
  return { hash: createHash("sha256").update(JSON.stringify(facts)).digest("hex"), browserSkill: has, askInTurn };
}

/**
 * Empties `root` and sets it up for one round: `work` is the directory the engine starts in, with copies of the Role's skills, so nothing done
 * there reaches the originals. `root` is always the same one, because an engine may remember every directory it was ever started in.
 */
export async function prepareTrialPlace(root: string, roots: SkillRoots, selection: RoleSkillSelection, provider: RuntimeProvider,
  listCodexSkills: (cwd: string) => Promise<RuntimeCapabilityListing>): Promise<{ cwd: string; skills: CapabilityTrialTurn["skills"]; remove(): Promise<void> }> {
  await rm(root, { recursive: true, force: true });
  await mkdir(join(root, "work"), { recursive: true, mode: 0o700 });
  const cwd = await realpath(join(root, "work"));
  const copies: DiscoveredSkill[] = [];
  for (const skill of await roleSkills(roots, selection, provider)) {
    const dir = join(cwd, ".agents", "skills", skill.name);
    if (copies.some(copy => copy.dir === dir)) continue;
    await cp(skill.dir, dir, { recursive: true, dereference: true, filter: source => !/\/(node_modules|\.git|\.local)$/.test(source) });
    copies.push({ ...skill, dir, claudeNative: false });
  }
  const remove = async () => {
    const browser = copies.find(copy => copy.name === browserSkill);
    // The browser outlives the command that opened it; close the one of this directory, whether or not the agent did.
    if (browser) await new Promise<void>(done => execFile(process.execPath, [join(browser.dir, "seat-browser.mjs"), "close"], { cwd, timeout: 20_000 }, () => done()));
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  };
  try {
    if (provider === "claude") return { cwd, remove, skills: { claudePlan: await materializeSkillPlan(join(root, "plugins"), claudePlanContent(copies, selection, "explicit")) } };
    const listed = await listCodexSkills(cwd).then(value => value.skills, () => null);
    const config = codexSkillConfig({ selection, listed, discovered: listed ? [] : (await discoverSkills({ ...roots, cwd: null })).skills,
      businessDirs: new Set(copies.filter(copy => copy.source === "evoloop").map(copy => copy.dir)) });
    return { cwd, remove, skills: config ? { codexConfig: config } : {} };
  } catch (error) { await remove(); throw error; }
}
