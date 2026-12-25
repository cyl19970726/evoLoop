/**
 * What one more open connection costs the client: the small project of a stand in front, with and without the large one behind it.
 *   node --import tsx apps/desktop/scripts/cost.ts <directory of a stand that was just made> [seconds to rest per run]
 * CPU is that of all the client's processes together, in ms per minute; memory is what they hold by macOS's own count (`footprint`).
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Page, wait } from "./page";

const stand = resolve(process.argv[2]!), rest = Number(process.argv[3] ?? 60) * 1000;
const read = <T,>(name: string): T => JSON.parse(readFileSync(join(stand, name), "utf8")) as T;
const { origin, projects } = read<{ origin: string; projects: string[] }>("stand.json"), tokens = read<Array<{ token: string; projectIds: string[] }>>("tokens.json"), agents = read<Array<{ sessionId: string; projectId: string }>>("agents.json");
const both = tokens[0]!.token, small = tokens.find(item => item.projectIds.length === 1 && item.projectIds[0] === projects[1])!.token;
const middle = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

interface Use { cpu: number; pids: number[] }
const use = (page: Page) => page.inMain<Use>("(all => ({ cpu: all.reduce((sum, item) => sum + item.cpu.cumulativeCPUUsage, 0), pids: all.map(item => item.pid) }))(electron.app.getAppMetrics())");
const held = (pid: number): number => Number(/phys_footprint: ([\d.]+) MB/.exec(execFileSync("/usr/bin/footprint", ["-f", "bytes", "-p", String(pid)], { encoding: "utf8" }).replace(/phys_footprint: (\d+) B/g, (_, bytes: string) => `phys_footprint: ${(Number(bytes) / 1048576).toFixed(1)} MB`))?.[1]);
/** Several agents of the large project answer at once; the client is not looking at any of them. */
const talk = async () => { for (const { sessionId, projectId } of agents.slice(1, 6)) await fetch(`${origin}/api/commands`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${both}` },
  body: JSON.stringify({ type: "session.message.post", projectId, operationId: randomUUID(), messageId: randomUUID(), target: { kind: "owned", sessionId }, content: "说一遍" }) }); };

async function run(token: string): Promise<{ memory: number; main: number; idle: number; busy: number }> {
  const data = mkdtempSync(join(tmpdir(), "evoloop-look-")), page = await Page.open(data);
  try {
    await page.until("登录 evoLoop");
    await page.type("input:not([type=password])", origin); await page.type("input[type=password]", token); await page.press("登录");
    if (token === both) { await page.until("客服"); await page.press("示例项目"); await page.until("连接另一个服务"); await wait(300); await page.press("另一个项目"); }
    await page.until("另一个项目"); await wait(15_000);
    const rate = async (during?: () => Promise<void>) => { const before = await use(page), from = performance.now(); await during?.(); await wait(rest); const after = await use(page); return (after.cpu - before.cpu) * 1000 / ((performance.now() - from) / 60_000); };
    const idle = await rate(), { pids } = await use(page), sizes = pids.map(held), busy = await rate(talk);
    return { memory: sizes.reduce((sum, size) => sum + size, 0), main: held(page.process.pid!), idle, busy };
  } finally { await page.close(); rmSync(data, { recursive: true, force: true }); }
}
const results = { "只连小项目": [] as Awaited<ReturnType<typeof run>>[], "后面多连大项目": [] as Awaited<ReturnType<typeof run>>[] };
for (let round = 0; round < 3; round += 1) { results["只连小项目"].push(await run(small)); results["后面多连大项目"].push(await run(both)); }
for (const [name, runs] of Object.entries(results)) {
  const say = (of: keyof (typeof runs)[number], digits = 0) => `${middle(runs.map(item => item[of])).toFixed(digits)}（${runs.map(item => item[of].toFixed(digits)).join("、")}）`;
  console.log(`${name}：全部进程 ${say("memory")} MB，主进程 ${say("main")} MB；闲着每分钟用 CPU ${say("idle")} ms；大项目里五个智能体在说话时 ${say("busy")} ms`);
}
