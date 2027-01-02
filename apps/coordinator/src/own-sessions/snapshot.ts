import type { Pool } from "pg";
import type { OwnSessionRecord } from "@evoloop/contracts/own-session-store";
import { liveOwnSessions } from "@evoloop/adapter-postgres/own-sessions";
import { PULL_REQUEST_FORMAT } from "./pull-request-words.js";

/** Every own Session: what it asks its opener shows as a question with options, and the list says it waits for them, only when it asks with that tool. Codex tells some
 * models to ask with another one that does not wait: they then sleep, and nothing here shows that they ask. */
const ASKING = "要他回答才能往下做的，有 `request_user_input` 就用它问，给两到四个选项；他在看，会答。这一条比默认说明里“用一段字问”优先。别用 `request_user_input_async`：那种他点不了选项，也看不出你在等他。没等到回答就停在这里，不要自己猜。";
/**
 * Codex tells some models to edit files with its patch tool only, never with a shell command. That is a rule for what the model picks itself; told to
 * run `sed -i …` as it stands, it declined and named the tool, which says nothing to the person who gave the command.
 */
const AS_GIVEN = "他让你跑一条原样的命令，或者说了用什么命令做，就照着跑，改文件的也一样；这一条比默认说明里“改文件要用补丁工具”优先。不跑的，用平常话说为什么，不提工具名。";
/** The service reads it in the owner's words and does it (./naming.ts); a Session told nothing of that says it cannot, or looks for a file to change. */
const NAMED = "他让你给这个会话改名字，左边列表里的名字会照他的话换，你答应一声就行，不用改文件，也不要说你改不了。";
/** Words put into a Turn that is at work: one given five things to change took such a sentence for all there was to do, and wrote its list of steps anew without them. */
const ADDED = "你做着活的时候他又插进来一句，那是加上去的，不是换掉原来的：原来没做完的照做，他这句也做到。他是问一句，就先答了再接着做；跟原来哪一处对不上的，那一处照新的，别处照旧。列了步骤的，没做完的几步留着，新的加在后面，超过六步也行。他说了不做、先停、换成别的，才照他说的停或换。";
/** The rule of a look-only own Session (docs/architecture/own-sessions.md §4). A request, not a lock. */
export const LOOK_ONLY_INSTRUCTIONS = `这个会话只看代码：不要改任何文件，也不要提交。\n${ASKING}\n${NAMED}\n${ADDED}`;
/** Codex only: Claude has another tool for it, which nothing here reads yet. Kimi hardly ever uses the tool untold, and writes its steps in an answer. */
const PLANS = "要改几个文件、又要写又要测的活，动手前先用 `update_plan` 工具列出步骤：三到六步，每步不超过 12 个字，只写做什么；做完一步就更新一次，全做完也更新。计划不写在回话里。问一句答一句的、一两步就能做完的，不列。";
/** What an own Session without a repository is told; the one on Claude has nothing of the list of steps. */
export const CLAUDE_TALK_INSTRUCTIONS = `${ASKING}\n${NAMED}\n${ADDED}\n${AS_GIVEN}`;
export const TALK_INSTRUCTIONS = `${CLAUDE_TALK_INSTRUCTIONS}\n${PLANS}`;
const serviceInstructions = (start: string) => `要给人看的服务，${start}开好以后自己用 curl 请求一次地址，拿到页面了再说开好了。不用 open 开浏览器：页面他在预览里看，他说要在浏览器里开才开。开好以后把本机地址写在回话里就行，客户端会自己打开预览，不用说你切换不了。
做了网页或改了网页，先把它开起来，再说做好了，把本机地址写在回话里。不要给本机文件的链接，点不开。
${CLAUDE_TALK_INSTRUCTIONS}
停服务只停这个目录里自己起的：按端口找到进程号，看清了再停。不用 pkill、killall 按名字停，这台电脑上还跑着别的服务；他让你跑的命令里有按名字停的，先告诉他会连别的一起停，问过他再跑。
你自己跑测试、类型检查、打包这类检查，不要跟别的命令接在一条里，后面也不要接 \`| tail\`：接了别的，过没过页面上可能看不出来。先 \`cd\`、先设环境可以，几样检查之间用 \`&&\` 接着跑可以。他给了原样命令的，照他的跑。`;
/** What an own Session that writes in a repository is told about the services and the checks it runs (docs/architecture/own-sessions.md §4). A request, not a lock. */
export const SERVICE_INSTRUCTIONS = `${serviceInstructions("让那条命令一直开着跑，不要放到后台：命令一结束，后台的就没了。")}\n${PLANS}`;
/** One on Claude: each Turn is a process of its own there, and what its shell tool holds, in the background too, ends with it a few seconds after the Turn. */
export const CLAUDE_SERVICE_INSTRUCTIONS = serviceInstructions("用 `nohup 命令 >日志文件 2>&1 &` 开，日志放到系统临时目录，文件名带上端口号，不要写进仓库。不要让命令占着工具，也不要用工具自己的后台（`run_in_background`）：那两种你这一轮说完几秒，服务就跟着停了。");

/**
 * The own Sessions that may still run something, as this process last wrote them. The configuration is composed from it
 * (./composition.ts), and the few checks that do not read the configuration again ask it directly.
 */
export class OwnSessionSnapshot {
  private current: OwnSessionRecord[] = [];
  /** Every Session seen to be an own one since the service started; never taken out, a Session stays what it was. */
  private readonly openers = new Map<string, string>();
  /**
   * Every look-only Session seen since the service started; never taken out, as a Session's mode never changes. Each own Session
   * is read here before its runtime Session is reserved (OwnSessionService.prepare refreshes first, and a failed read stops it
   * there), and the service reads them all once before it starts, so no Thread of one is opened unseen.
   */
  private readonly lookOnly = new Set<string>();
  /** The directory of every own Session seen since the service started; never taken out either: only its opener reads it (docs/architecture/own-sessions.md §3). */
  private readonly places = new Set<string>();
  /** Every Session seen that writes in a repository, as the ones above. */
  private readonly writing = new Set<string>();
  /** Every Session seen that has no repository, as the ones above. */
  private readonly talking = new Set<string>();
  /** Every Session seen on Claude, as the ones above: a Session never changes its engine. */
  private readonly onClaude = new Set<string>();
  /** Every Session seen to have a working tree of its own (`sceneOf`), as the ones above. */
  private readonly trees = new Set<string>();
  /** The projects that name who tries their pull requests: only there is a Session told what a pull request has to say. */
  private tried: ReadonlySet<string> = new Set();
  constructor(private readonly pool: Pick<Pool, "query">, private readonly triedProjects?: () => Promise<Iterable<string>>) {}
  readonly records = (): readonly OwnSessionRecord[] => this.current;
  /** Throws when the records cannot be read; what was there before then no longer stands for anything. */
  readonly refresh = async (): Promise<void> => {
    try { this.current = await liveOwnSessions(this.pool); }
    catch (error) { this.current = []; throw error; }
    for (const value of this.current) {
      this.openers.set(`${value.projectId}/${value.sessionId}`, value.owner);
      this.places.add(value.cwd);
      if (value.repository && value.baseRef) this.trees.add(`${value.projectId}/${value.sessionId}`);
      if (value.runtime === "claude") this.onClaude.add(`${value.projectId}/${value.sessionId}`);
      if (value.mode === "look") this.lookOnly.add(`${value.projectId}/${value.sessionId}`);
      else (value.repository ? this.writing : this.talking).add(`${value.projectId}/${value.sessionId}`);
    }
    // A configuration that cannot be read for a moment takes nothing away either.
    this.tried = new Set(await this.triedProjects?.().catch(() => this.tried));
  };
  openerOf(projectId: string, sessionId: string): string | null { return this.openers.get(`${projectId}/${sessionId}`) ?? null; }
  /** Also while the records cannot be read, when `sceneOf` knows of none. */
  hasTree(projectId: string, sessionId: string): boolean { return this.trees.has(`${projectId}/${sessionId}`); }
  hasRole(projectId: string, roleId: string): boolean {
    return this.current.some(value => value.projectId === projectId && value.roleId === roleId);
  }
  /**
   * The code an own Session works on and the branch its own is compared with, answered at once: asked before each Turn starts. One going on
   * with a branch used to be recorded as starting from that branch itself; compared with that nothing was ever changed, so none is named.
   */
  sceneOf(projectId: string, sessionId: string): { worktree: string; base: string | null } | null {
    const found = this.current.find(value => value.projectId === projectId && value.sessionId === sessionId);
    if (!found?.repository || !found.baseRef) return null;
    const itself = found.mode === "branch_existing" && [`refs/heads/${found.branch}`, `refs/remotes/origin/${found.branch}`].includes(found.baseRef);
    return { worktree: found.cwd, base: itself ? null : found.baseRef };
  }
  /**
   * What the Session itself is told, apart from anything the owner says: the engine gets it as the Session's own instructions with
   * every Turn, never inside a message. Null for every other Session. Read from what was seen, not from the last read: a read that
   * failed does not take the rule away, and never holds up anybody's Turn.
   */
  instructionsOf(projectId: string, sessionId: string): string | null {
    const id = `${projectId}/${sessionId}`;
    if (this.lookOnly.has(id)) return LOOK_ONLY_INSTRUCTIONS;
    if (this.talking.has(id)) return this.onClaude.has(id) ? CLAUDE_TALK_INSTRUCTIONS : TALK_INSTRUCTIONS;
    if (!this.writing.has(id)) return null;
    const service = this.onClaude.has(id) ? CLAUDE_SERVICE_INSTRUCTIONS : SERVICE_INSTRUCTIONS;
    return this.tried.has(projectId) ? `${service}\n\n${PULL_REQUEST_FORMAT}` : service;
  }
  /** Those directories, also while the records cannot be read: a team seat's Session never leads there. */
  directories(): string[] { return [...this.places]; }
  hasDirectory(projectId: string, cwd: string): boolean {
    return this.current.some(value => value.projectId === projectId && value.cwd === cwd);
  }
}
