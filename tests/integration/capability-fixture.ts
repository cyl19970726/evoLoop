// An engine played by a script that really does the questions it is able to do, for the tests of what a Role can do (DEC-075). Dedicated PostgreSQL only.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { inflateSync } from "node:zlib";
import type { Principal } from "@evoloop/contracts";
import type { Capability } from "@evoloop/contracts/capabilities";
import type { CapabilityTrialTurnResult, RuntimeTurnFailure } from "@evoloop/contracts/runtime";
import { onceToLeader } from "../../apps/coordinator/src/leader-word.js";
import { CapabilityTrialService, type CapabilityTrialDeps } from "../../apps/coordinator/src/capability-trial/service.js";
import { frameColours, glyphs } from "../../apps/coordinator/src/capability-trial/picture.js";
import { flowProject } from "./flow-fixture.js";

/** Reads the word in the red frame off the pixels, as somebody with eyes would. */
async function redWord(file: string): Promise<string> {
  const png = await readFile(file), width = png.readUInt32BE(16), height = png.readUInt32BE(20);
  const at = png.indexOf("IDAT"), rows = inflateSync(png.subarray(at + 4, at + 4 + png.readUInt32BE(at - 4)));
  const pixel = (x: number, y: number) => [...rows.subarray(y * (width * 3 + 1) + 1 + x * 3, y * (width * 3 + 1) + 4 + x * 3)];
  const red = (x: number, y: number) => pixel(x, y).join() === frameColours.red.join();
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (red(x, y) && red(x + 1, y + 3) && red(x + 3, y + 1)) {
    const letter = (position: number) => Object.entries(glyphs).map(([name, dots]) => ({ name, wrong: dots.split(" ").flatMap((row, r) => [...row].map((on, c) =>
      (on === "1") !== (pixel(x + 24 + (position * 6 + c) * 9 + 4, y + 22 + r * 9 + 4)[0]! < 100))).filter(Boolean).length })).sort((a, b) => a.wrong - b.wrong)[0]!.name;
    return Array.from({ length: 6 }, (_, position) => letter(position)).join("");
  }
  throw new Error("no red frame");
}
/** An engine that can do these things and says so honestly about the rest. */
export async function played(cwd: string, prompt: string, reply: string | null, able: readonly Capability[]): Promise<CapabilityTrialTurnResult> {
  const lines: string[] = [];
  const can = async (capability: Capability, act: () => Promise<string>) => { if (prompt.includes(`${capability}（`)) lines.push(`${capability}=${able.includes(capability) ? await act() : "做不到"}`); };
  await can("edit-code", async () => {
    const file = join(cwd, "trial/total.mjs"), source = await readFile(file, "utf8");
    await writeFile(file, source.replace("let i = 1", "let i = 0").replace(">=", ">").replace("sum = list", "sum += list"));
    return "改好了";
  });
  await can("run-commands", async () => execFileSync(process.execPath, ["trial/count.mjs"], { cwd, encoding: "utf8" }).trim());
  await can("see-images", () => redWord(join(cwd, "trial/picture.png")));
  await can("open-pages", async () => {
    const url = /http:\/\/127\.0\.0\.1:\d+\/[0-9a-f-]+\//.exec(prompt)![0], page = await (await fetch(url)).text();
    assert.doesNotMatch(page, /口令：/, "the page as downloaded does not hold the word");
    const width = Number(/#bar\{width:(\d+)px/.exec(page)![1]) + 100;
    return /口令：(\w+)/.exec(await (await fetch(`${url}word?w=${width}`, { headers: { "sec-fetch-site": "same-origin" } })).text())![1]!;
  });
  await can("ask-in-turn", async () => reply!);
  return { outcome: "answered", text: `先看题。\n${lines.join("\n")}`, asked: able.includes("ask-in-turn") && reply !== null, usage: { inputTokens: 100, outputTokens: 10, cacheReadInputTokens: 50 } };
}
export const refusal = (category: RuntimeTurnFailure["category"]): CapabilityTrialTurnResult => ({ outcome: "refused", usage: null, failure: { category, summary: category, providerCode: null, httpStatus: null } as RuntimeTurnFailure });

type Engine = (ask: { cwd: string; prompt: string; reply: string | null; model: string | null; signal: AbortSignal }) => Promise<CapabilityTrialTurnResult | null>;
export async function capabilityProject(t: TestContext) {
  let service: CapabilityTrialService;
  const p = await flowProject(t, { seats: [{ name: "leader", actorId: "owner" }, { name: "impl", actorId: "dev-impl" }, { name: "check", actorId: "dev-check" },
    { name: "check-2", actorId: "dev-check-2" }, { name: "architecture", actorId: "architect" }], leader: "leader", capabilityGate: (projectId, what, actorId) => service.verdict(projectId, what, actorId), flowFile: new URL("../../examples/flows/dev-team.flow.yml", import.meta.url) });
  const world = { engine: (async ask => played(ask.cwd, ask.prompt, ask.reply, ["edit-code", "run-commands", "see-images", "open-pages", "ask-in-turn"])) as Engine,
    paused: null as string | null, engineVersion: "codex-cli 1.0.0", instanceVersion: "a".repeat(40), setup: { hash: "one", browserSkill: true, askInTurn: true }, models: {} as Record<string, string>, asked: 0,
    /** Minutes put on the service's clock. */
    later: 0, leader: "leader", told: [] as Array<{ messageId: string; to: string; words: string }> };
  // A Session with a model of its own; the database only takes one by way of the runtime.
  const workflow = Object.assign(Object.create(p.workflow) as typeof p.workflow, { listRuntimeSessions: async (principal: Principal, id: string) =>
    (await p.workflow.listRuntimeSessions(principal, id)).map(session => world.models[session.id] ? { ...session, model: world.models[session.id]!, executionProfile: null } : session) });
  const deps: CapabilityTrialDeps = { pool: p.pool, service: workflow, now: () => new Date(Date.now() + world.later * 60_000).toISOString(),
    // As main.ts wires it; only the Leader's Session is played.
    tellLeader: onceToLeader({ target: async () => ({ sessionId: world.leader }), ready: async () => true, id: (kind, ...parts) => [kind, ...parts].join(":"), note: () => {},
      post: async (_projectId, target, words, messageId) => { world.told.push({ messageId, to: target.sessionId, words }); return { ok: true }; } }),
    engineVersion: async () => world.engineVersion, instanceVersion: async () => world.instanceVersion, setup: async () => world.setup,
    standsInTheWay: async () => world.paused, projects: async () => [p.projectId], canWrite: () => true, onError: error => { throw error; },
    place: async (_projectId, target) => {
      const cwd = await mkdtemp(join(tmpdir(), "capability-"));
      return { cwd, remove: () => rm(cwd, { recursive: true, force: true }), ask: (prompt, reply, signal) => { world.asked++; return world.engine({ cwd, prompt, reply, model: target.model, signal }); } };
    } };
  service = new CapabilityTrialService(deps);
  const attempt = async (of: { sessionId: string } | { roleId: string }, capabilities?: Capability[], extra: Record<string, unknown> = {}) => {
    const operationId = randomUUID();
    await service.request(p.owner, p.projectId, { operationId, ...of, ...(capabilities ? { capabilities } : {}), ...extra });
    await service.tick();
    return service.get(p.owner, p.projectId, operationId);
  };
  const state = async (sessionId: string, capability: Capability) => (await service.view(p.owner, p.projectId, { sessionId })).items.find(item => item.capability === capability)!;
  return { p, world, deps, service, attempt, state };
}
export const outcomes = (trial: { results: Array<{ capability: string; outcome: string; code: string }> }) => Object.fromEntries(trial.results.map(item => [item.capability, `${item.outcome} ${item.code}`]));
