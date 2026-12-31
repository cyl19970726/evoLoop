import { createHash, randomUUID } from "node:crypto";
import { existsSync, watch, type FSWatcher } from "node:fs";
import { readFile, readdir, realpath, rm, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { hasPermission, mayAccessSession, type Principal } from "@evoloop/contracts";
import { DomainError } from "@evoloop/contracts/ports";
import { RuntimeLocalBusyError } from "@evoloop/contracts/runtime";
import type { SceneChanges, SceneCheck, SceneCommand, SceneProcesses, SceneRange, SceneRestored, SceneRestoreRequest, SceneRunning, SceneService as SceneServiceEntry, SceneTree, SceneTreeEntry, SceneUndo, SceneUndoDone, SceneUndone, SceneUndoRequest } from "@evoloop/contracts/scene";
import type { TurnDiffFile } from "@evoloop/contracts/turn-diffs";
import { Doings, type Step } from "./doings.js";
import { onlyIn, placed, withCheck, type CheckKey, type OpenCheck } from "./check-record.js";
import { checkOf, copiesIn, innerCommand, shellOf, type SettledIn } from "./checks.js";
import { failuresIn } from "./failures.js";
import { keptOf, LivingCommands, livingOf } from "./living.js";
import { TOLD_LATE_MS, Unclear, leftRunning, listServices, startedUpAt, type LeftRunning } from "./processes.js";
import { fields } from "./git.js";
import { diffFiles, listTree } from "./read.js";
import { readPlain } from "./plain-files.js";
import { unlistedWords } from "./walk.js";
import { Whereabouts } from "./where.js";
import type { TurnStarts } from "./runtime.js";
import { Shadow, type Snapshot } from "./shadow.js";
import { endOf, startOf, TurnMarks, type TurnRecord } from "./turns.js";
import { plan, planTurn, RESTORE_MS, undosIn, UndoJournal, type Plan, type UndoRecord } from "./undo.js";

/** An own Session's working tree and what its branch is compared with. */
/** `base`: the branch its own is compared with; null for the default one of `origin`. */
export interface OwnScene { worktree: string; base: string | null }
export interface SceneDeps {
  /** Where the private copies are kept: outside every repository. */
  root: string;
  session(projectId: string, sessionId: string): Promise<{ cwd: string } | null>;
  /** From memory, because it is asked before every start of a Turn. Null: not a Session the owner opened, or one without a working tree. */
  own(projectId: string, sessionId: string): OwnScene | null;
  isOwner(projectId: string, actorId: string): Promise<boolean>;
  canWrite(): boolean;
  /** The one admission for starting a Turn; null while somebody else holds it. */
  lock(projectId: string, sessionId: string): (() => void) | null;
  /** Work is open in this Session, also what this process has not seen start. `unknown`: nobody can say whether it still runs. */
  busy(projectId: string, sessionId: string): Promise<"working" | "unknown" | null>;
  /** The other open Sessions that were given one of these directories, or are named. */
  others(projectId: string, sessionId: string, dirs: string[], sessionIds: string[]): Promise<Array<{ projectId: string; sessionId: string; cwd: string }>>;
  /** The directories of all Sessions the owners opened: nobody else's Session leads there. */
  ownDirectories(): string[];
  /** The latest Turn of a team Session as its runtime reported it. */
  turnDiff(principal: Principal, projectId: string, sessionId: string): Promise<{ files: TurnDiffFile[]; truncated: boolean } | { reason: string }>;
  commands(principal: Principal, projectId: string, sessionId: string): Promise<SceneCommand[]>;
  /** When the latest Turn of this Session was, in milliseconds; `to` null while nobody wrote down that it ended. */
  latestTurn?(projectId: string, sessionId: string, before: number): Promise<{ from: number; to: number | null } | null>;
  /** The shells of this Session's open terminals. */
  terminalPids?(sessionId: string): number[];
  redact(text: string): string;
  now(): string;
  note(words: string): void;
}
export type SceneChanged = { projectId: string; sessionId: string; what: Array<"changes" | "files" | "processes"> };
/** Which directory stands there: another one made in its place is not the same. Null: none. */
const madeAs = (dir: string) => stat(dir, { bigint: true }).then(at => at.isDirectory() ? `${at.dev}:${at.ino}:${at.birthtimeNs}` : null, () => null);
/** Where a line began, null when that is not known, and whether `set -e` holds there. */
interface RanIn { cwd: string | null; errexit: boolean }
const NOT_TOLD: RanIn = { cwd: null, errexit: true };
/** `file`: null where nothing can be said of it. */
interface Failed { file: string | null; key: string; name: string; error: string }
interface Place { /** Where the Session put another state of the code, inside the working tree but none of it, or beside it. Not known of before the service was started. `made`: which directory it is, for another one may stand there later. */ copies: Array<{ dir: string; made: string }>;
  /** Which tests failed on such a copy, and with which words; and those that failed on the code, of the latest tree a check ran on. Not known of before the service was started either. */
  onOld: Map<string, Map<string, string>>; failed: { tree: string; of: Array<{ check: CheckKey; itemId: string; tests: Failed[] }> };
  /** The commit that copy is of; and how many runs are still to be read: until then nothing is said of them. */
  oldCode: string | null; reading: number; read: Promise<void>; worktree: string; dir: string; shadow: Shadow; marks: TurnMarks; journal: UndoJournal;
  /** An undo that was cut off could not be finished: since when, how often it was tried, and why. */
  stuck: { since: number; times: number; why: string } | null;
  /** Why it could not be told last time whether something of the agent's still runs. */
  unclear: string | null;
  /** Why the undos could not be told last time. */
  untold: string | null }
interface Look { projectId: string; sessionId: string; place: Place | null; at: number; watcher: FSWatcher | null; timer: NodeJS.Timeout | null; comparing: boolean; again: boolean; last: number; rest: number; seen: string | null; services: string | null;
  /** Services looked at sooner than every SERVICES_MS (a terminal at work): when, and the one timer for all of it. */
  soon: number[]; soonTimer: NodeJS.Timeout | null; checking: boolean }

const LOOK_MS = 30 * 60_000, SETTLE_MS = 300, SPACE_MS = 1_000, SERVICES_MS = 10_000, IDLE_COPY_MS = 24 * 60 * 60_000;
/** After a terminal says the owner is at work, its Session's services are looked at after these; once more when done. */
export const TERMINAL_AT_WORK_LOOKS = [1_000, 3_000, 6_000, 10_000], TERMINAL_DONE_LOOKS = [300];
/** How long a start waits for an undo that was cut off, and how long that may keep a Session from working. */
const FINISH_MS = 4_000, STUCK_MS = 30_000, STUCK_TIMES = 3;
/** How many of a Session's ended lines are told to the list: as many as its page shows. */
const LINES_KEPT = 50;
/** `since` of a process is told in whole seconds: it began at most this much later. */
const STARTED_WITHIN_MS = 1_000;
/** What a test run wrote to a file is read up to this size. */
const REPORT_BYTES = 8 * 1024 * 1024;
/** After this long somebody who was told "not known" is told to look again. */
const AGAIN_MS = 2_500;
const NO_REPOSITORY = "这个会话的工作目录不是一个 Git 工作树，看不了改动";
const stateOf = (now: Snapshot) => `${now.tree} ${now.head} ${now.branch} ${JSON.stringify(now.unsaved)}`;
const stuckWords = (why: string) => `上一次撤销还没收完（${why}）。收完之前不开新的一轮，会自动再试`;
const words = (error: unknown) => error instanceof Error ? error.message.slice(0, 200) : "unknown";

type Ran = ReadonlyArray<readonly [number, number | null]>;
type HelperCommands = (projectId: string, sessionId: string) => Promise<Ran>;
/** Whether one of these commands ran in that stretch. */
const ranIn = (ran: Ran, from: number, to: number) => ran.some(([start, end]) => to >= start && from <= (end ?? Date.now()));
const ownersToo = <T extends LeftRunning & { theirs: boolean }>({ theirs, ...one }: T) => ({ ...one, owners: one.loose && (one.holds || theirs) });
const HELPERS_AT_WORK = "它开的帮手还在干";
/** `tree`: the Session has a working tree of its own, also while `own` cannot tell which. */
type Holder = Pick<TurnStarts, "mine" | "held"> & { tree(projectId: string, sessionId: string): boolean; /** What the model has to know ahead of the Turn that begins now, said once. */ told(sessionId: string): string | null };
export class SceneService implements TurnStarts {
  private readonly places = new Map<string, Place>();
  private readonly looks = new Map<string, Look>();
  private readonly listeners = new Set<(event: SceneChanged) => void>();
  private poll: NodeJS.Timeout | null = null;
  /** Closed: no timer is set again (a look under way when it closed included). */
  private closed = false;
  private readonly where: Whereabouts;
  private readonly living: LivingCommands;
  constructor(private readonly deps: SceneDeps) {
    this.living = new LivingCommands(join(deps.root, "living"));
    this.where = new Whereabouts({ root: deps.root, session: deps.session, ownDirectories: deps.ownDirectories, note: deps.note,
      moved: (projectId, sessionId) => { const look = this.looks.get(`${projectId}:${sessionId}`); if (look) this.leave(look); } });
  }

  // --- what the runtimes and the other parts of the service call ---

  own(projectId: string, sessionId: string): boolean { return this.deps.own(projectId, sessionId) !== null; }
  private holder: Holder = { mine: () => false, tree: () => false, held: async () => null, told: () => null };
  /** Who knows whether the commands of a stopped Turn are gone, and which Sessions are the owner's own, with a repository or without: made after the runtimes are (own-sessions/service.ts). */
  holdStarts(holder: Holder): void { this.holder = holder; }
  mine(projectId: string, sessionId: string): boolean { return this.holder.mine(projectId, sessionId); }
  held(projectId: string, sessionId: string): Promise<string | null> { return this.holder.held(projectId, sessionId); }
  told(sessionId: string): string | null { return this.holder.told(sessionId); }
  /** Commands of the agent's were stopped: whoever has the page open reads again what still runs. */
  commandsStopped(projectId: string, sessionId: string): void { this.emit(projectId, sessionId, ["changes", "processes"]); }
  async before(projectId: string, sessionId: string, operationId: string): Promise<void> {
    const own = this.deps.own(projectId, sessionId);
    if (!own || !this.deps.canWrite()) return;
    const place = this.place(own.worktree);
    // Files half undone when the service stopped are put right before anybody works on them: two would write at the same time otherwise.
    let timer: NodeJS.Timeout | undefined;
    if (!place.journal.settled) await Promise.race([this.settle(place), new Promise<void>(done => { timer = setTimeout(done, FINISH_MS); })]); clearTimeout(timer);
    if (!place.journal.settled) throw new RuntimeLocalBusyError("turn/start", "上一次撤销还没收完，收完就开始");
    try {
      await place.marks.begin(operationId);
    } catch (error) { this.deps.note(`the start of a Turn was not copied: ${words(error)}`); }
  }
  /** Finishes an undo that was cut off. A disk that is full or a file that takes no writing may pass; after a while the Session goes on without it. */
  private async settle(place: Place): Promise<void> {
    if (place.journal.settled) return;
    const { stuck } = place, letGo = !!stuck && stuck.times >= STUCK_TIMES && Date.now() - stuck.since > STUCK_MS;
    try { await place.marks.serial(() => place.journal.finish(letGo)); place.stuck = null; if (letGo) this.deps.note(`an undo was left unfinished: ${stuck.why}`); }
    catch (error) {
      const now = place.stuck ?? { since: Date.now(), times: 0, why: "" }; place.stuck = { ...now, times: now.times + 1, why: words(error) };
      this.deps.note(`an undo that was cut off is still open: ${words(error)}`);
    }
  }
  after(projectId: string, sessionId: string, operationId: string, turnId: string): void { void this.ownPlace(projectId, sessionId)?.marks.bound(operationId, turnId).then(() => this.emit(projectId, sessionId, ["changes"])); }
  notStarted(projectId: string, sessionId: string, operationId: string): void { void this.ownPlace(projectId, sessionId)?.marks.dropped(operationId); }
  /** A Turn of any Session as the runtime reports it. */
  onTurn(projectId: string, sessionId: string, turnId: string, running: boolean): void {
    const place = this.ownPlace(projectId, sessionId);
    if (!running) this.doings(projectId, sessionId)?.endOf(turnId, Date.now());
    if (!place) { if (!running && this.doings(projectId, sessionId)) this.remember(projectId, sessionId); return; }
    if (!running) for (const [id, open] of this.checksOpen) if (open.sessionId === sessionId && open.turnId === turnId) { this.checksOpen.delete(id); if (!open.passedBy) this.keepCheck(projectId, sessionId, open.command, null, open.ran); }
    if (running) place.marks.seen(turnId); else this.remember(projectId, sessionId, place.marks.ended(turnId).then(() => this.emit(projectId, sessionId, ["changes", "files"])));
  }
  /** For each own Session the look at the end of its latest Turn, one after another. */
  private readonly remembering = new Map<string, Promise<void>>();
  /** What still runs of the agent's is kept by itself, before the steps that tell it are forgotten. While it cannot be told, what was known stays, and the steps as well. */
  private remember(projectId: string, sessionId: string, after: Promise<unknown> = Promise.resolve()): void {
    const key = `${projectId}:${sessionId}`;
    this.remembering.set(key, Promise.all([after, this.remembering.get(key)]).then(async () => {
      if (this.closed || !this.deps.canWrite()) return;
      const at = Date.now(), { all, there } = await this.left(projectId, sessionId, true); if (!there) return;
      await this.living.keep(projectId, sessionId, livingOf(all)); this.doings(projectId, sessionId)?.looked(at);
    }).catch(error => this.deps.note(`what a Turn left running was not kept: ${words(error)}`)));
  }
  /** One thing the agent does, and the files its engine says it changed: what tells its changes from the owner's. */
  onStep(projectId: string, sessionId: string, step: Omit<Step, "at">): void { this.doings(projectId, sessionId)?.step({ ...step, at: Date.now() }); }
  /** What an own Session's agent does and when. One without a repository has no copies either: its steps are known for as long as this service runs. */
  private doings(projectId: string, sessionId: string): Doings | null {
    const place = this.ownPlace(projectId, sessionId); if (place) return place.marks.doings;
    if (!this.mine(projectId, sessionId) || this.holder.tree(projectId, sessionId)) return null;
    let doings = this.talks.get(sessionId); if (!doings) this.talks.set(sessionId, doings = new Doings(""));
    return doings;
  }
  private readonly talks = new Map<string, Doings>();
  /** When each terminal of an own Session was at work. */
  private readonly terminals = new Map<string, Array<{ id: string; from: number; to: number | null }>>();
  /** When this process began. */
  private readonly since = Date.now() - process.uptime() * 1_000;
  private readonly booted = startedUpAt();
  onFiles(projectId: string, sessionId: string, turnId: string, paths: string[]): void { this.ownPlace(projectId, sessionId)?.marks.doings.files(turnId, paths, Date.now()); }
  /** A Turn of any Session began; the files it changed and the directories of its commands tell which working tree a Session is at work in (`where.ts`). */
  onTurnBegun(projectId: string, sessionId: string, turnId: string): void { if (this.follows(projectId, sessionId)) this.where.begun(projectId, sessionId, turnId); }
  /** `by`: the command that changed them, somewhere between its begin and its end. */
  onFilesAt(projectId: string, sessionId: string, turnId: string, paths: string[], by?: string): void { if (this.follows(projectId, sessionId)) this.where.files(projectId, sessionId, turnId, paths, by); }
  onCommandAt(projectId: string, sessionId: string, turnId: string, itemId: string, cwd: string): void { if (this.follows(projectId, sessionId)) this.where.command(projectId, sessionId, turnId, itemId, cwd); }
  /** An own Session has the working tree the service made for it. */
  private follows(projectId: string, sessionId: string): boolean { return this.deps.canWrite() && !this.deps.own(projectId, sessionId); }
  /**
   * The directory a Session is at work in; `cwd`: the one it was given. The only place that decides it: what is read here and the ports the preview
   * lets through must be of the same directory.
   */
  async directory(projectId: string, sessionId: string, cwd: string): Promise<string> { return this.deps.own(projectId, sessionId)?.worktree ?? this.where.of(projectId, sessionId, cwd); }
  /** Another open Session is at work in this directory too. */
  private async shared(projectId: string, sessionId: string, cwd: string): Promise<boolean> {
    const real = (path: string) => realpath(path).catch(() => path), here = await real(cwd);
    for (const other of await this.deps.others(projectId, sessionId, [...new Set([cwd, here])], await this.where.seenIn(here)))
      if (await real(await this.directory(other.projectId, other.sessionId, other.cwd)) === here) return true;
    return false;
  }
  /**
   * The checks that run, by their item, in the order they began: Codex does not tell the end of one that ran as its Turn was stopped. `passedBy`: one that
   * began later has ended. That is the latest then: `npm run build && npm run preview`, left running, says nothing of the `npm test` after it.
   */
  private readonly checksOpen = new Map<string, { sessionId: string; turnId: string; command: string; ran: RanIn; passedBy: boolean; begun: number }>();
  /** How each command's line came out as it ended, by item within a Session; the oldest go once there are more than the list shows. */
  private readonly linesDone = new Map<string, Map<string, boolean | null>>();
  onCommandBegun(projectId: string, sessionId: string, turnId: string, itemId: string, command: string, ran: RanIn = NOT_TOLD): void {
    if (this.ownPlace(projectId, sessionId) && checkOf(innerCommand(command), 0)) this.checksOpen.set(`${sessionId}:${itemId}`, { sessionId, turnId, command, ran, passedBy: false, begun: Date.now() });
  }
  onCommandEnded(projectId: string, sessionId: string, itemId: string): void { this.checksOpen.delete(`${sessionId}:${itemId}`); this.emit(projectId, sessionId, ["processes"]); }
  /**
   * A command of any Session ended. One whose end nobody saw, or that a signal stopped, says nothing over a check that began later and has ended; one that
   * ran to its end is the latest check, also where its code does not tell how it came out.
   */
  onCommand(projectId: string, sessionId: string, command: string, exitCode: number | null, itemId = "", ran: RanIn = NOT_TOLD, output: string | null = null): void {
    const id = `${sessionId}:${itemId}`, own = this.checksOpen.get(id), stopped = exitCode === null || (exitCode < 0 || exitCode > 128) && checkOf(innerCommand(command), exitCode, true, null, output)?.line == null;
    const ended = checkOf(innerCommand(command), exitCode ?? 0, ran.errexit, shellOf(command), output, exitCode !== null);
    // Of a check the page says nothing once it is done (its entry keeps no output): how the line came out as it ended is told to the list from here.
    if (ended && itemId) {
      const key = `${projectId}:${sessionId}`, lines = this.linesDone.get(key) ?? new Map<string, boolean | null>();
      lines.set(itemId, ended.line);
      while (lines.size > LINES_KEPT) lines.delete(lines.keys().next().value!);
      this.linesDone.set(key, lines);
    }
    if (exitCode === 0) this.keepCopies(projectId, sessionId, command, ran.cwd);
    if ((own ? !stopped || !own.passedBy : exitCode !== null) && this.keepCheck(projectId, sessionId, command, exitCode, ran, output, own?.begun ?? null, itemId))
      for (const [other, open] of this.checksOpen) if (other === id) break; else if (open.sessionId === sessionId) open.passedBy = true;
    this.onCommandEnded(projectId, sessionId, itemId);
  }
  private keepCopies(projectId: string, sessionId: string, command: string, cwd: string | null): void {
    const place = this.ownPlace(projectId, sessionId), made = place ? copiesIn(innerCommand(command), shellOf(command)).filter(one => cwd !== null || isAbsolute(one.to) || isAbsolute(one.path)) : [];
    if (!place || !made.length) return;
    void place.marks.serial(async () => {
      const root = await realpath(place.worktree);
      for (const written of [...new Set(made.map(({ path, to }) => resolve(cwd ?? "/", to, path)))].slice(0, 20)) {
        const real = await realpath(written).catch(() => null), way = real && relative(root, real);
        // Around the working tree, or a part of it: then what is in there is the code.
        if (!real || !way || /^(?:\.\.\/?)+$/.test(way) || !way.startsWith("../") && (await place.shadow.theirs(["check-ignore", "-q", "-z", "--stdin"], { input: `${way}\0`, answers: [0, 1] })).code !== 0) continue;
        const now = await madeAs(real); if (now) place.copies = [...place.copies.filter(one => one.dir !== real), { dir: real, made: now }].slice(-50);
      }
    }).catch(error => this.deps.note(`a copy of the code was not noticed: ${words(error)}`));
  }
  /** A check is kept with the working tree it ran on, and with those before it on the same one that did not pass. One known to have run elsewhere tells nothing of it. */
  private keepCheck(projectId: string, sessionId: string, command: string, exitCode: number | null, { cwd, errexit }: RanIn, output: string | null = null, begun: number | null = null, itemId = ""): boolean {
    const place = this.ownPlace(projectId, sessionId), base = this.deps.own(projectId, sessionId)?.base ?? null, shell = shellOf(command), check = checkOf(innerCommand(command), exitCode ?? 0, errexit, shell, output, exitCode !== null), told = check?.passed ?? null;
    if (!place || !check) return false;
    const checks = [...check.ran, ...check.others], runs = checks.filter(one => one.tests);
    // At once: the next command may write to the same file.
    const text = runs.length === 1 && runs[0]!.tests!.report !== undefined ? this.reportOf(place.worktree, cwd, runs[0]!, begun, Date.now()).catch(() => null) : Promise.resolve(output);
    let kept: { tree: string; now: string[]; copies: string[] } | null = null; place.reading++;
    const recorded = place.marks.serial(async () => {
      // Which tree it ran on, not a copy of it.
      const { tree, now } = await place.shadow.look(async view => { const { tree } = await view.snapshot(), paths = await this.testFiles(place, cwd, runs).catch(() => []);
        return { tree, now: paths.length ? await view.run(["--literal-pathspecs", "ls-tree", "-z", "--full-tree", tree, "--", ...paths]).then(({ text }) => fields(text), () => []) : [] }; }), last = await this.checkRecord(place);
      const { redact } = this.deps, real = (path: string) => realpath(path).catch(() => null);
      const roots = [place.worktree, await real(place.worktree)], here = ({ whole, dir }: CheckKey) => !whole || roots.some(root => root !== null && (dir === root || dir.startsWith(`${root}/`)));
      // The verdict is tied to its own check before any are dropped: filtering by place must not shift them onto their neighbours.
      const copies: string[] = []; for (const { dir, made } of place.copies) if (await madeAs(dir) === made) copies.push(dir);
      kept = { tree, now, copies };
      let open = 0;
      const ours = async (all: typeof check.ran) => {
        const left: Array<CheckKey & { passed: boolean | null }> = [];
        for (const one of all) {
          const key = await placed({ ...one, name: redact(one.name) }, cwd, one.passed === true, real);
          if (here(key) && !await onlyIn(copies, key, one.given ?? null, roots.filter(root => root !== null), real)) left.push({ ...key, passed: one.passed }); else if (one.passed !== true) open++;
        }
        return left;
      };
      const others = await ours(check.others); open = 0; const ran = await ours(check.ran);
      if (!ran.length && !others.length) return;
      // It may be the one elsewhere that did not pass.
      const unclear = told === false && open > 0, passed = unclear ? null : told;
      // Where all that the code spoke for ran elsewhere, that is not what is named.
      const command = !ran.length ? others.at(-1)!.name : open > 0 && ran.every(one => one.passed === true) ? ran.map(one => one.name).join(" && ") : redact(check.name);
      const said = withCheck(last?.tree === tree ? last.open : [], { command, passed, others, ran: unclear ? ran.map(one => one.passed === false ? { ...one, passed: null } : one) : ran });
      const none = (await place.shadow.run(["mktree"], { input: "" })).text.trim();
      await place.shadow.setRef("refs/check", await place.shadow.commit(none, { tree, ...said }));
    }).then(() => this.emit(projectId, sessionId, ["processes"]), error => this.deps.note(`a check was not kept: ${words(error)}`));
    // Beside the queue, for a copy of a Turn waits there.
    place.read = Promise.all([place.read, recorded]).then(async () => { if (kept) await this.keepFailures(place, { ...kept, base, cwd, itemId, text: await text, checks }); else { place.failed.of = []; place.onOld.clear(); } })
      .catch(error => { place.failed.of = []; place.onOld.clear(); this.deps.note(`which tests failed was not kept: ${words(error)}`); }).finally(() => { place.reading--; this.emit(projectId, sessionId, ["processes"]); });
    return true;
  }
  /** The files the one test run of a line names, as they are called in the code. */
  private async testFiles(place: Place, cwd: string | null, runs: SettledIn[]): Promise<string[]> {
    const [one] = runs, real = (path: string) => realpath(path).catch(() => null), root = await real(place.worktree); if (!one || runs.length > 1 || !root) return [];
    const { whole, dir } = await placed(one, cwd, false, real), found = whole ? await Promise.all(one.tests!.files.slice(0, 200).map(file => real(resolve(dir, file)))) : [];
    return found.flatMap(at => at?.startsWith(`${root}/`) ? [relative(root, at)] : []);
  }
  /**
   * Which tests failed, on the code or on a copy of what the Session began with, for what is said of both (`alsoOnOld`). Only of those that stand in a file the
   * line names, and that is as it was then: a new or changed one has to fail there. Whatever a run may have settled is forgotten first, all of it where it is
   * not known what ran. `now`: those files in the code it ran on, as `ls-tree` tells them.
   */
  private async keepFailures(place: Place, { base, tree, now, copies, cwd, itemId, text, checks }: { base: string | null; tree: string; now: string[]; copies: readonly string[]; cwd: string | null; itemId: string; text: string | null; checks: SettledIn[] }): Promise<void> {
    if (place.failed.tree !== tree) place.failed = { tree, of: [] };
    const forget = () => { place.failed.of = []; place.onOld.clear(); }, real = (path: string) => realpath(path).catch(() => null), root = await real(place.worktree), timeoutMs = 15_000;
    // Where its branch comes from, as `range=branch` has it. Another one is other old code.
    const first = base && (await place.shadow.theirs(["merge-base", "HEAD", base], { answers: [0, 1, 128], timeoutMs })).text.trim() || null;
    if (place.oldCode !== first) { place.onOld.clear(); place.oldCode = first; }
    if (!root || !first) return forget();
    const all: Array<{ check: CheckKey; old: boolean; one: SettledIn }> = [];
    for (const one of checks) { const check = await placed({ ...one, name: this.deps.redact(one.name) }, cwd, one.passed === true, real); all.push({ check, one, old: await onlyIn(copies, check, one.given ?? null, [root], real) }); }
    if (all.some(({ check }) => !check.whole)) return forget();
    place.failed.of = place.failed.of.filter(({ check }) => !all.some(({ old, check: { name, dir } }) => !old && check.name === name && check.dir === dir));
    // Of what a line tells it is only known whose it is where one test run stands in it; on the code, where nothing else does.
    const runs = all.filter(({ one }) => one.tests), [run] = runs, old = all.some(one => one.old);
    if (!run || runs.length > 1 || (old ? !run.old : all.length > 1)) { if (old && (run || checks.some(({ name }) => /test/i.test(name)))) place.onOld.clear(); return; }
    const { check, one } = run, of = async (file: string) => { const at = await real(resolve(check.dir, file)), from = at && (old ? copies : [root]).filter(dir => at.startsWith(`${dir}/`)).sort((a, b) => b.length - a.length)[0]; return from && (old || !copies.some(dir => at.startsWith(`${dir}/`))) ? { from, path: relative(from, at) } : null; };
    const named = await Promise.all(one.tests!.files.slice(0, 200).map(of)), from = named[0]?.from;
    if (old && (named.length < one.tests!.files.length || named.some(it => !it || it.from !== from))) { place.onOld.clear(); return; }
    const paths = new Set(named.flatMap(it => it?.path ?? [])); if (old) for (const path of paths) place.onOld.delete(path);
    const failures = one.passed !== true && text ? failuresIn(text) : null; if (!failures || !from) return;
    const same = old ? await this.asAtFirst(place, first, [...paths], from, timeoutMs) : await this.sameAsAtFirst(place, first, [...paths], now, timeoutMs), tests: Failed[] = [];
    for (const { file, at, path, error } of failures) { const it = await of(file); tests.push({ file: it && paths.has(it.path) && same.has(it.path) ? it.path : null, key: JSON.stringify([at, ...path]), name: path.at(-1)!, error }); }
    if (!old) { place.failed.of = [...place.failed.of, { check, itemId, tests }].slice(-100); return; }
    for (const { file, key, error } of tests) if (file) place.onOld.set(file, (place.onOld.get(file) ?? new Map<string, string>()).set(key, error));
    while (place.onOld.size > 200) place.onOld.delete(place.onOld.keys().next().value!);
  }
  /** What a run wrote to a file instead of telling it: only one inside the Session's directory, that nobody wrote to before that run began or after it `ended`. */
  private async reportOf(worktree: string, cwd: string | null, one: SettledIn, begun: number | null, ended: number): Promise<string | null> {
    const real = (path: string) => realpath(path).catch(() => null), [root, { whole, dir }] = await Promise.all([real(worktree), placed(one, cwd, false, real)]), at = whole ? await real(resolve(dir, one.tests!.report!)) : null;
    if (!root || !at?.startsWith(`${root}/`) || begun === null) return null;
    const fine = async () => { const info = await stat(at); return info.isFile() && info.mtimeMs >= begun && info.mtimeMs <= ended && info.size <= REPORT_BYTES; };
    if (!await fine()) return null;
    const text = (await readPlain(at)).bytes.toString("utf8"); return await fine() ? text : null;
  }
  /** Which of these files the code has as they were in the commit the Session began at. */
  private async sameAsAtFirst(place: Place, first: string, paths: string[], now: string[], timeoutMs: number): Promise<ReadonlySet<string>> {
    const then = new Set(fields((await place.shadow.theirs(["--literal-pathspecs", "ls-tree", "-z", "--full-tree", first, "--", ...paths], { timeoutMs })).text));
    return new Set(now.filter(line => then.has(line)).map(line => line.slice(line.indexOf("\t") + 1)));
  }
  /**
   * Which of these files a copy has as they were then; none where anything else in it is not as it was: changed, gone, or there besides. What Git leaves out does
   * not count, nor do packages put there to run it.
   */
  private async asAtFirst(place: Place, first: string, paths: string[], copy: string, timeoutMs: number): Promise<ReadonlySet<string>> {
    return new Set(await place.shadow.look(view => view.scratch(async index => {
      const options = { cwd: copy, timeoutMs, env: { GIT_WORK_TREE: copy, ...index } };
      await view.plain(["read-tree", first], options); await view.plain(["update-index", "-q", "--refresh"], { ...options, answers: [0, 1] });
      if ((await view.plain(["diff-files", "-z", "--name-only", "--ignore-submodules=all"], options)).text) return [];
      if (fields((await view.plain(["ls-files", "-z", "--others", "--exclude-standard"], options)).text).some(path => path.split("/").at(-1) !== "node_modules")) return [];
      return fields((await view.plain(["ls-files", "-z", "--", ...paths.map(path => `:(top,literal)${path}`)], options)).text);
    })));
  }
  /** Of a check that did not pass: that all of the tests that failed fail on the old code too. */
  private alsoOnOld(place: Place, { tree, passed, open }: { tree: string; passed: boolean | null; open: OpenCheck[] }): Pick<SceneCheck, "failedOnOldToo"> {
    if (passed !== false || place.reading || place.failed.tree !== tree) return {};
    const all = new Map<string, string>(), runs: NonNullable<SceneCheck["failedOnOldToo"]>["runs"] = [], told = (of: ReadonlyMap<string, string>) => ({ count: of.size, names: [...of.values()].slice(0, 20) });
    for (const { ran } of open) {
      const [one] = ran, known = one && ran.length === 1 ? place.failed.of.find(({ check }) => check.name === one.name && one.whole && check.dir === one.dir) : undefined, own = new Map<string, string>();
      if (!known) return {};
      for (const { file, key, name, error } of known.tests) { if (!file || place.onOld.get(file)?.get(key) !== error) return {}; own.set(`${file} ${key}`, this.deps.redact(name).slice(0, 500)); }
      for (const [key, name] of own) all.set(key, name);
      if (known.itemId && !runs.some(({ nativeItemId }) => nativeItemId === known.itemId)) runs.push({ nativeItemId: known.itemId, ...told(own) });
    }
    return all.size ? { failedOnOldToo: { ...told(all), runs } } : {};
  }
  /** Before a line is given to the shell (`active`), and when the shell waits for the next one. What changes in between is the owner's. */
  async terminalActive(projectId: string, sessionId: string, terminalId: string, active: boolean): Promise<void> {
    // A server started in a terminal (or stopped with Ctrl-C) shows within seconds, not at the next round.
    this.servicesSoon(projectId, sessionId, active ? TERMINAL_AT_WORK_LOOKS : TERMINAL_DONE_LOOKS);
    if (this.deps.own(projectId, sessionId) || this.mine(projectId, sessionId)) {
      const spans = this.terminals.get(sessionId) ?? [], open = spans.find(span => span.id === terminalId && span.to === null);
      if (active && !open) this.terminals.set(sessionId, [...spans, { id: terminalId, from: Date.now(), to: null }].slice(-500)); else if (!active && open) open.to = Date.now();
    }
    await this.ownPlace(projectId, sessionId)?.marks.terminal(terminalId, active);
  }
  /** Reads a new working tree once, so that its first Turn does not have to. Never throws. */
  async warm(worktree: string): Promise<void> {
    if (!this.deps.canWrite()) return;
    try { const place = this.place(worktree); await place.marks.serial(() => place.marks.copy()); } catch (error) { this.deps.note(`a working tree was not read beforehand: ${words(error)}`); }
  }
  /** The Session has ended: its copies go at once. */
  async forget(worktree: string): Promise<void> {
    const place = this.place(worktree); this.places.delete(worktree); await place.read;
    await place.marks.serial(() => place.shadow.remove()).catch(error => this.deps.note(`copies were not removed: ${words(error)}`));
  }
  /** The latest check of an own Session; null when there is none on record. Throws when there may be one and it cannot be read. */
  async latestCheck(projectId: string, sessionId: string): Promise<SceneCheck | null> {
    const place = this.ownPlace(projectId, sessionId);
    if (!place || !this.deps.canWrite()) return null;
    const kept = await this.checkRecord(place);
    if (!kept) return null;
    const now = await place.shadow.look(view => view.snapshot());
    return { command: kept.command, passed: kept.passed, staleSinceChange: now.tree !== kept.tree, ...now.tree === kept.tree ? this.alsoOnOld(place, kept) : {} };
  }
  /** How the listed command's line came out as it ended; null where the service began after it ended: the list says then what the page says. */
  lineDone(projectId: string, sessionId: string, itemId: string | null): boolean | null {
    return itemId === null ? null : this.linesDone.get(`${projectId}:${sessionId}`)?.get(itemId) ?? null;
  }
  /** Null where there is none, or one that cannot be read. Throws where it cannot be got at: it may tell of one that did not pass. */
  private async checkRecord(place: Place): Promise<{ tree: string; command: string; passed: boolean | null; open: OpenCheck[] } | null> {
    const ref = (await place.shadow.refs("refs/check")).at(0);
    if (!ref) return null;
    // 128: Git is there and says that what the name stands for is broken.
    const { code, text } = await place.shadow.run(["log", "-1", "--format=%B", ref.commit], { answers: [0, 128] }); if (code) return null;
    try {
      const kept = JSON.parse(text) as { tree: string; command: string; passed: boolean | null; open?: OpenCheck[] }, { command, passed } = kept;
      // An earlier version kept only the latest, and not where it ran.
      return { ...kept, open: kept.open ?? (passed === true ? [] : [{ command, passed, ran: command.split(" && ").map(name => ({ name, dir: "", whole: false })) }]) };
    } catch { return null; }
  }
  /** What listens on a port from inside the Session's working directory. Throws where that cannot be found out. */
  async services(projectId: string, sessionId: string): Promise<SceneServiceEntry[]> {
    const own = this.deps.own(projectId, sessionId), session = own ? null : await this.deps.session(projectId, sessionId), cwd = own?.worktree ?? (session && await this.directory(projectId, sessionId, session.cwd));
    if (!cwd) return [];
    const found = await listServices(cwd, { terminalPids: this.deps.terminalPids?.(sessionId) ?? [] });
    if (found === null) throw new Error("this machine has no way to tell what is listening");
    return found;
  }
  async servesPort(projectId: string, sessionId: string, port: number): Promise<boolean> { return (await this.services(projectId, sessionId).catch(() => [])).some(service => service.port === port); }
  /** A runtime went away: how its Turns ended is not known unless it says so later. */
  runtimeLost(): void { for (const place of this.places.values()) place.marks.lost(); }
  /** Uncommitted changes and the tree they were counted on, for the dialog that ends a Session and for lists. */
  async uncommitted(worktree: string): Promise<{ tree: string; files: number; added: number; removed: number }> {
    const place = this.place(worktree); await place.marks.serial(async () => undefined);
    return place.shadow.look(async view => { const now = await view.snapshot(), all = await diffFiles(view, await this.headTree(place, now), now.tree); return { tree: now.tree, files: all.total, added: all.added, removed: all.removed }; });
  }

  // --- reads ---

  async changes(principal: Principal, projectId: string, sessionId: string, range: SceneRange): Promise<SceneChanges> {
    const { cwd, own } = await this.see(principal, projectId, sessionId), asOf = this.deps.now();
    const nothing = (unavailable: string, undo: SceneUndo = { available: false, reason: unavailable, restore: null }): SceneChanges => ({ range, base: null, branch: null, files: [], truncated: false, asOf, tree: null, unavailable, undo });
    const place = await this.repository(cwd);
    if (!place) return nothing(NO_REPOSITORY);
    // After what is being written now: the end of a Turn, or an undo.
    if (own) await this.settle(place); const turn = own ? await place.marks.serial(() => place.marks.latest()) : null;
    return place.shadow.look(async view => {
      const now = await view.snapshot();
      this.look(projectId, sessionId, cwd, place, now);
      const state = await this.undoState(projectId, sessionId, own, place, view, turn, now);
      const undos = own ? await this.undos(place) : [];
      const unread = [...now.unsaved.filter(file => file.unread).map(file => file.path), ...(turn && startOf(turn)?.closed || []).map(dir => `${dir.path}/`)].sort();
      const base = { range, branch: now.branch, asOf, tree: now.tree, unavailable: null, ...range === "turn" && turn?.turnId ? { turnId: turn.turnId } : {}, ...unread.length ? { unread } : {}, undo: state.undo, ...undos.length ? { undos } : {} };
      if (range === "uncommitted") { const { files, truncated } = await diffFiles(view, await this.headTree(place, now), now.tree); return { ...base, base: now.head, files, truncated }; }
      if (range === "branch") {
        const name = own?.base ?? ((await place.shadow.theirs(["symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD"], { answers: [0, 1] })).text.trim() || null);
        const from = name && now.head ? (await place.shadow.theirs(["merge-base", now.head, name], { answers: [0, 1, 128] })).text.trim() : "";
        if (!from) return { ...base, base: name, files: [], truncated: false, unavailable: "找不到这条分支是从哪里开始的" };
        const { files, truncated } = await diffFiles(view, (await place.shadow.theirs(["rev-parse", `${from}^{tree}`])).text.trim(), now.tree);
        return { ...base, base: name, files, truncated };
      }
      if (!own) {
        const shared = await this.shared(projectId, sessionId, cwd), diff = await this.deps.turnDiff(principal, projectId, sessionId);
        return "reason" in diff ? { ...base, base: null, files: [], truncated: false, unavailable: shared ? "有几个会话共用这个目录，分不清这一轮是谁改的" : diff.reason } : { ...base, base: null, ...diff };
      }
      const start = turn && startOf(turn), end = turn && endOf(turn);
      if (!start) return { ...base, base: null, files: [], truncated: false, unavailable: turn ? "这一轮开始前没存成，说不出它改了什么" : "还没有跑过一轮" };
      if (!end && !place.marks.running()) return { ...base, base: null, files: [], truncated: false, unavailable: "这一轮中途断过，结束时的样子没存到，说不出它改了什么" };
      const to = end?.tree ?? now.tree;
      // What has been undone is no longer a change of this Turn.
      const left = state.undone ? new Set((await view.changes(start.tree, to)).map(c => c.path).filter(path => !state.undone!.has(path))) : undefined;
      const { files, truncated } = await diffFiles(view, start.tree, to, left);
      return { ...base, base: null, files, truncated };
    });
  }
  async tree(principal: Principal, projectId: string, sessionId: string, path: string): Promise<SceneTree> {
    const { cwd } = await this.see(principal, projectId, sessionId), place = await this.repository(cwd);
    const root = path === "" ? { root: cwd } : {};
    if (!place) return { ...await listTree(cwd, path, null), ...root };
    const changed = await place.shadow.look(async view => {
      const now = await view.snapshot(); this.look(projectId, sessionId, cwd, place, now);
      return new Map((await view.changes(await this.headTree(place, now), now.tree)).map(c => [c.path, !c.before ? "added" : !c.after ? "deleted" : "modified"] as [string, SceneTreeEntry["change"]]));
    });
    return { ...await listTree(cwd, path, changed), ...root };
  }
  async processes(principal: Principal, projectId: string, sessionId: string): Promise<SceneProcesses> {
    const { cwd, own } = await this.see(principal, projectId, sessionId), shared = !own && await this.shared(projectId, sessionId, cwd);
    this.look(projectId, sessionId, cwd, null, null);
    const [commands, services, check] = await Promise.all([this.deps.commands(principal, projectId, sessionId), shared ? [] : listServices(cwd, { terminalPids: this.deps.terminalPids?.(sessionId) ?? [] }), this.latestCheck(projectId, sessionId).catch(error => { this.deps.note(`the latest check could not be read: ${words(error)}`); return null; })]);
    // What the reader has: a change after it is news (also at the first look after this read). Somebody else may be looking too: what this
    // reader found differs from what was last told, so the others are told first.
    const look = this.looks.get(`${projectId}:${sessionId}`);
    if (look && services) {
      const seen = JSON.stringify(services.map(s => [s.pid, s.port]));
      if (look.services !== null && look.services !== seen) this.emit(projectId, sessionId, ["processes"]);
      look.services = seen;
    }
    return { commands, services: services ?? [], check, asOf: this.deps.now(), unavailable: shared ? "有几个会话共用这个目录，分不清是谁开的" : services === null ? "这台机器上查不到谁在监听端口（没有 lsof）" : null };
  }

  // --- undo ---

  async undo(principal: Principal, projectId: string, sessionId: string, request: SceneUndoRequest): Promise<SceneUndone> {
    return this.alone(principal, projectId, sessionId, async (place, own) => {
      const same = (await place.journal.list()).find(record => record.operationId === request.operationId);
      if (same) {
        if (same.kind !== "undo" || same.turnId !== request.turnId) throw new DomainError("OPERATION_REUSED", "这个操作编号已经用在另一件事上了");
        return { undoId: same.operationId, undone: same.changes.map(c => c.path), kept: same.kept, ...same.excluded?.length ? { excluded: same.excluded } : {}, tree: same.result };
      }
      const turn = await place.marks.latest(), now = await this.unchanged(place, request.expectedTree), state = await this.undoState(projectId, sessionId, own, place, place.shadow, turn, now);
      if (!turn || turn.turnId !== request.turnId) throw new DomainError("SCENE_CHANGED", "已经不是最近的一轮了，请重新看一遍");
      if (!state.undo.available) throw new DomainError("UNDO_UNAVAILABLE", state.undo.reason);
      const mixed = new Set(state.plan!.kept.filter(k => k.why === "mixed").map(k => k.path));
      if (request.include?.some(path => !mixed.has(path))) throw new DomainError("INVALID_COMMAND", "点名要退的文件不在分不清的那几个里");
      const offered = new Set(state.undo.paths), named = new Set(request.include);
      if (request.exclude?.some(path => named.has(path))) throw new DomainError("INVALID_COMMAND", "同一个文件不能又要退又要留");
      if (request.exclude?.some(path => !offered.has(path))) throw new DomainError("INVALID_COMMAND", "点名要留的文件不在会退的那几个里");
      const todo = named.size || request.exclude?.length ? await planTurn(place.shadow, turn, now, request.include, request.exclude) : state.plan!;
      if (todo.excluded.some(path => named.has(path))) throw new DomainError("INVALID_COMMAND", "改了名的文件，新旧两个名字要一起退或者一起留");
      if (!todo.changes.length) throw new DomainError(todo.excluded.length ? "INVALID_COMMAND" : "UNDO_UNAVAILABLE", todo.excluded.length ? "要退的文件全勾掉了，没有可以退的" : "没有可以退的改动");
      await place.journal.perform({ ...todo, kind: "undo", operationId: request.operationId, turnOperationId: turn.operationId, turnId: request.turnId, at: this.deps.now(), done: false });
      return { undoId: request.operationId, undone: todo.changes.map(c => c.path), kept: todo.kept, ...todo.excluded.length ? { excluded: todo.excluded } : {}, tree: todo.result };
    });
  }
  async restore(principal: Principal, projectId: string, sessionId: string, undoId: string, request: SceneRestoreRequest): Promise<SceneRestored> {
    return this.alone(principal, projectId, sessionId, async place => {
      const all = await place.journal.list(), same = all.find(record => record.operationId === request.operationId);
      if (same) {
        if (same.kind !== "restore" || same.of !== undoId) throw new DomainError("OPERATION_REUSED", "这个操作编号已经用在另一件事上了");
        return { restored: same.changes.map(c => c.path), tree: same.result };
      }
      const last = all.find(record => record.operationId === undoId && record.kind === "undo");
      if (!last || Date.now() - Date.parse(last.at) > RESTORE_MS) throw new DomainError("UNDO_UNAVAILABLE", "这次撤销已经过了 7 天，或者没有这次撤销，拿不回来了");
      if (all.some(record => record.kind === "restore" && record.of === undoId)) throw new DomainError("UNDO_UNAVAILABLE", "这次撤销已经恢复过了");
      const busy = place.marks.running() ? "working" : await this.deps.busy(projectId, sessionId);
      if (!busy && this.helpersAtWork(projectId, sessionId)) throw new DomainError("UNDO_UNAVAILABLE", HELPERS_AT_WORK);
      const { reason } = busy ? { reason: null } : await this.atWork(projectId, sessionId, place); if (reason) throw new DomainError("UNDO_UNAVAILABLE", reason);
      if (busy) throw new DomainError("UNDO_UNAVAILABLE", busy === "working" ? "这一轮还在跑，停下来以后才能恢复" : "服务还没核清这一轮停没停，核清以后才能恢复");
      const now = await this.unchanged(place, request.expectedTree), without = new Set([...now.altered, ...now.unsaved.map(file => file.path)]);
      const back = await plan(place.shadow, last.result, last.changes.filter(c => !without.has(c.path)), now.tree);
      if (!back.changes.length) throw new DomainError("UNDO_UNAVAILABLE", "撤销以后同样的地方都又改过了，没有可以恢复的");
      await place.journal.perform({ now: now.tree, moved: [], excluded: [], result: back.result, changes: back.changes, kept: [...back.later.map(path => ({ path, why: "later" as const })), ...last.changes.filter(c => without.has(c.path)).map(({ path }) => ({ path, why: "unsaved" as const }))], kind: "restore", of: undoId,
        operationId: request.operationId, turnOperationId: last.turnOperationId, turnId: last.turnId, at: this.deps.now(), done: false });
      return { restored: back.changes.map(c => c.path), tree: back.result };
    });
  }
  /** Holds the admission for a Turn's start from the first look to the last file, so that none starts in between. */
  private async alone<T>(principal: Principal, projectId: string, sessionId: string, work: (place: Place, own: OwnScene) => Promise<T>): Promise<T> {
    const { own } = await this.see(principal, projectId, sessionId);
    if (!own || !await this.deps.isOwner(projectId, principal.actorId)) throw new DomainError("FORBIDDEN", "只有项目所有者能撤销，而且只能在自己开的会话里");
    if (!this.deps.canWrite()) throw new DomainError("FORBIDDEN", "这个服务现在不能写，稍后再试");
    const release = this.deps.lock(projectId, sessionId);
    if (!release) throw new DomainError("SESSION_INPUT_BUSY", "这个会话正在开始新的一轮，停下来以后再撤销");
    try {
      const place = this.place(own.worktree);
      await this.settle(place);
      if (place.stuck) throw new DomainError("UNDO_UNAVAILABLE", stuckWords(place.stuck.why));
      return await place.marks.serial(() => work(place, own));
    } finally { release(); this.emit(projectId, sessionId, ["changes", "files"]); }
  }
  private async unchanged(place: Place, expected: string): Promise<Snapshot> {
    const now = await place.marks.copy();
    if (now.tree !== expected) throw new DomainError("SCENE_CHANGED", "看过之后文件又变了，请重新看一遍");
    return now;
  }
  /**
   * The same list for whoever stops them: after a stop, or before the worktree goes or the Session ends on its content; throws when it cannot be told yet.
   * `owners`: it may as well be the owner's. It hangs on nothing any more and holds terminals (tmux), or began while a terminal of this Session was at work.
   */
  async leftRunning(projectId: string, sessionId: string): Promise<Array<LeftRunning & { owners: boolean }>> {
    const { all, settling } = await this.left(projectId, sessionId);
    const told = all.map(ownersToo);
    if (settling && !told.some(one => one.port === null && !one.owners)) throw new Unclear("a step was cut off just now");
    return told;
  }
  /**
   * Of these, but for services on a port and what may be the owner's, what surely was begun by a helper with a command from before then: neither the
   * Session itself nor a helper's command since can have begun it. Throws while something is so new that this cannot be told.
   */
  async leftByHelpers(projectId: string, sessionId: string, before: number): Promise<LeftRunning[]> {
    const { all } = await this.left(projectId, sessionId), ran = await this.helperCommands(projectId, sessionId), doings = this.doings(projectId, sessionId), now = Date.now();
    const asked = ran.filter(([start]) => start <= before), since = ran.filter(([start]) => start > before);
    // When a process began is told to the second, and what began it a little later than that.
    const theirs = all.map(ownersToo).filter(one => one.port === null && !one.owners).map(one => { const from = Date.parse(one.group[0]!.since); return { one, from, to: from + STARTED_WITHIN_MS + TOLD_LATE_MS }; })
      .filter(({ from, to }) => ranIn(asked, from, to) && !ranIn(since, from, to) && doings && !doings.itself(from, to)), sure = theirs.filter(({ to }) => to < now).map(({ one }) => one);
    if (!sure.length && (theirs.length || asked.some(([, end]) => end !== null && end > now))) throw new Unclear("a helper was stopped just now");
    return sure;
  }
  private helperCommands: HelperCommands = async () => [];
  private helpersAtWork: (projectId: string, sessionId: string) => boolean = () => false;
  /** Who knows when the commands of the helpers a Session's engine opened ran: those are no steps of its own Turns; and whether one is at work now. Made after the runtimes are. */
  followHelpers(commands: HelperCommands, atWork: (projectId: string, sessionId: string) => boolean = () => false): void { this.helperCommands = commands; this.helpersAtWork = atWork; }
  /** The first of them is at work, or none is any more: whether there is an undo goes by that. */
  helpersChanged(projectId: string, sessionId: string): void { this.emit(projectId, sessionId, ["changes"]); }
  /** Whether something that began in this stretch may have been begun by a helper. `cut`: one was cut off so shortly ago that what it began may not show yet. */
  private async helped(projectId: string, sessionId: string): Promise<{ helped(from: number, to: number): boolean; cut: boolean }> {
    const ran = await this.helperCommands(projectId, sessionId);
    return { helped: (from, to) => ranIn(ran, from, to), cut: ran.some(one => one[1] !== null && one[1] > Date.now()) };
  }
  /** `settling`: a step was cut off so shortly ago that what it began may not show yet. `theirs`: it began while a terminal of this Session was at work. `there`: so is the directory.
   * `over`: asked at the end of a Turn and not by somebody. The records of earlier Turns are not read for that: they are looked at before they go (`turns.ts`),
   * and an undo, which goes by all that was read of them, would be refused more often. */
  private async left(projectId: string, sessionId: string, over = false): Promise<{ all: Array<LeftRunning & { theirs: boolean }>; settling: boolean; there: boolean }> {
    const [{ helped, cut }, kept] = await Promise.all([this.helped(projectId, sessionId), this.living.of(projectId, sessionId)]), spans = this.terminals.get(sessionId) ?? [];
    const known = (pid: number, since: string) => !!keptOf(kept, pid, since), told = (all: LeftRunning[]) => all.map(one => {
      const { pid, since } = one.group[0]!, from = Date.parse(since), to = from + STARTED_WITHIN_MS;
      return { ...one, theirs: !!keptOf(kept, pid, since)?.owners || spans.some(span => to >= span.from && from <= (span.to ?? Date.now())) };
    });
    const place = this.ownPlace(projectId, sessionId), terminalPids = this.deps.terminalPids?.(sessionId) ?? [];
    if (!place) {
      // Nothing seen is not nothing left: its steps are on record, and the record is out of reach.
      if (this.holder.tree(projectId, sessionId)) throw new Unclear("the Session's record cannot be read now");
      const cwd = (await this.deps.session(projectId, sessionId))?.cwd, turn = await this.deps.latestTurn?.(projectId, sessionId, this.since) ?? null, doings = this.doings(projectId, sessionId);
      if (!cwd || !existsSync(cwd)) return { all: [], settling: false, there: false };
      // Of the time before this service began no step is known: of the Turn it cut off, or that was the latest then, all of it counts, and nothing after the start.
      // Nothing of it does when the machine was started since: what it began is gone, and what runs from before this service is the owner's.
      const before = turn && turn.from < this.since && !(turn.from < this.booted) ? { from: turn.from, to: Math.min(turn.to ?? this.since, this.since) } : null, settling = cut || !!doings?.settling(Date.now());
      const all = await leftRunning(cwd, { terminalPids, nested: true, known, startedIn: (from, to) => !!doings?.ever(from, to) || helped(from, to) || !!before && to >= before.from && from <= before.to });
      return { all: told(all), settling, there: true };
    }
    // With the working tree removed its record of the steps is gone too, and a command cannot be told from the owner's own any more.
    if (!existsSync(place.worktree)) return { all: [], settling: false, there: false };
    const settling = cut || place.marks.doings.settling(Date.now()), stepAt = over ? () => false : await place.marks.stepAt();
    const all = await leftRunning(place.worktree, { terminalPids, nested: true, known, startedIn: (from, to) => stepAt(from, to) || place.marks.doings.ever(from, to) || helped(from, to) });
    return { all: told(all), settling, there: true };
  }
  /** What the agent's commands left running here, except that a port is open: such a service is said and does not stop an undo. */
  private async atWork(projectId: string, sessionId: string, place: Place): Promise<{ services: SceneRunning[]; reason: string | null }> {
    let all: LeftRunning[]; const { helped, cut } = await this.helped(projectId, sessionId), settling = cut || place.marks.doings.settling(Date.now());
    try {
      const stepAt = await place.marks.stepAt();
      all = await leftRunning(place.worktree, { terminalPids: this.deps.terminalPids?.(sessionId) ?? [], startedIn: (from, to) => stepAt(from, to) || helped(from, to) });
      if (settling && !all.some(one => one.port === null)) throw new Unclear("a step was cut off just now");
      place.unclear = null;
    } catch (error) {
      // Not known is not the same as nothing: said as such, and looked at again.
      const why = words(error); if (place.unclear !== why && !settling) this.deps.note(`what still runs could not be told: ${why}`); place.unclear = why;
      this.lookAgain(projectId, sessionId);
      return { services: [], reason: "没看清它开的命令停没停，先不给撤销，过一会儿再看" };
    }
    const others = all.filter(one => one.port === null), names = others.slice(0, 3).map(one => `${one.name}（进程 ${one.pid}）`).join("、");
    return { services: all.filter(one => one.port !== null).map(({ pid, name, since, port }) => ({ pid, name, since, port })), reason: others.length ? `它开的命令还在跑：${names}${others.length > 3 ? `等 ${others.length} 个` : ""}。停掉以后才能撤销或恢复，不然会一边退一边被改` : null };
  }
  private readonly again = new Map<string, NodeJS.Timeout>();
  /** Tells whoever has the page open to read it once more. */
  private lookAgain(projectId: string, sessionId: string): void {
    const key = `${projectId} ${sessionId}`; if (this.again.has(key)) return;
    this.again.set(key, setTimeout(() => { this.again.delete(key); this.emit(projectId, sessionId, ["changes"]); }, AGAIN_MS).unref());
  }
  /** The undos told along with the changes. One that cannot be read is no reason to show no changes. */
  private async undos(place: Place): Promise<SceneUndoDone[]> {
    try { const all = undosIn(await place.journal.list(), Date.now()); place.untold = null; return all; }
    catch (error) { const why = words(error); if (place.untold !== why) this.deps.note(`the undos were not read: ${why}`); place.untold = why; return []; }
  }
  private async undoState(projectId: string, sessionId: string, own: OwnScene | null, place: Place, shadow: Shadow, turn: TurnRecord | null, now: Snapshot): Promise<{ undo: SceneUndo; plan: Plan | null; undone: Set<string> | null }> {
    const no = (reason: string, last?: UndoRecord, undone = false) => ({ undo: { available: false as const, reason, restore: last ? { undoId: last.operationId, at: last.at, files: last.changes.length } : null }, plan: null,
      undone: last && undone ? new Set(last.changes.map(c => c.path)) : null });
    if (!own) return no("只有自己开的会话能撤销");
    if (!turn) return no("还没有跑过一轮");
    if (place.stuck) return no(stuckWords(place.stuck.why));
    const busy = place.marks.running() ? "working" : await this.deps.busy(projectId, sessionId);
    if (busy) return no(busy === "working" ? "这一轮还在跑，停下来以后才能撤销" : "服务还没核清这一轮停没停，核清以后才能撤销");
    if (this.helpersAtWork(projectId, sessionId)) return no(HELPERS_AT_WORK);
    const start = startOf(turn), end = endOf(turn), journal = await place.journal.list(), latest = journal.at(-1);
    // Talk alone does not end the offer to take an undo back: it stays while the files are just as that undo left them, whatever Turns came after it.
    const still = latest?.kind === "undo" && latest.done && latest.result === now.tree && Date.now() - Date.parse(latest.at) <= RESTORE_MS ? latest : undefined;
    const last = journal.filter(record => record.turnOperationId === turn.operationId).at(-1);
    if (last?.kind === "undo") return no("这一轮已经撤销了", last, true);
    if (!start) return no("这一轮开始前没存成，退不回去", still);
    if (!end || !turn.turnId) return no("这一轮中途断过，结束时的样子没存到，退不回去", still);
    if (now.head !== start.head || now.branch !== start.branch || turn.marks.some(mark => mark.head !== start.head)) return no("这一轮已经提交过，或者换了分支，不能再撤销", still);
    const todo = await planTurn(shadow, turn, now);
    if (!todo.changes.length && !todo.kept.length) return no("这一轮没有改文件", still);
    const { services, reason } = await this.atWork(projectId, sessionId, place); if (reason) return no(reason);
    if (!todo.changes.length && !todo.kept.some(k => k.why === "mixed")) return no(todo.unlisted ? `${unlistedWords(todo.unlisted)}。这一轮没有能退的` : "这一轮改的文件后来又改过，或者开轮前没存下来，没有能退的");
    return { undo: { available: true, turnId: turn.turnId, files: todo.changes.length, paths: todo.changes.map(c => c.path), kept: todo.kept, running: services, ...todo.moved.length ? { moved: todo.moved } : {}, ...todo.unlisted ? { unlisted: unlistedWords(todo.unlisted) } : {} }, plan: todo, undone: null };
  }

  // --- places ---

  private ownPlace(projectId: string, sessionId: string): Place | null { const own = this.deps.own(projectId, sessionId); return own ? this.place(own.worktree) : null; }
  private place(worktree: string): Place {
    let place = this.places.get(worktree);
    if (!place) {
      const dir = join(this.deps.root, createHash("sha256").update(worktree).digest("hex").slice(0, 32)), shadow = new Shadow(worktree, dir);
      place = { worktree, dir, shadow, marks: new TurnMarks(shadow, { now: this.deps.now, note: this.deps.note }), journal: new UndoJournal(shadow), copies: [], onOld: new Map(), failed: { tree: "", of: [] }, oldCode: null, reading: 0, read: Promise.resolve(), stuck: null, unclear: null, untold: null };
      this.places.set(worktree, place);
    }
    return place;
  }
  /** Null: not the top of a Git working tree. */
  private async repository(cwd: string): Promise<Place | null> {
    if (!this.deps.canWrite()) throw new DomainError("RUNTIME_UNAVAILABLE", "这个服务现在不能写，稍后再看改动");
    const top = await new Shadow(cwd, this.deps.root).theirs(["rev-parse", "--path-format=absolute", "--show-toplevel"], { answers: [0, 128] }).catch(() => null), real = await realpath(cwd).catch(() => null);
    if (!top || top.code !== 0 || !real || await realpath(top.text.trim()) !== real) return null;
    return this.place(cwd);
  }
  private async headTree(place: Place, now: Snapshot): Promise<string> {
    return now.head ? (await place.shadow.theirs(["rev-parse", `${now.head}^{tree}`])).text.trim() : (await place.shadow.run(["mktree"], { input: "" })).text.trim();
  }
  private async see(principal: Principal, projectId: string, sessionId: string): Promise<{ cwd: string; own: OwnScene | null }> {
    if (!hasPermission(principal, projectId, "session") || !mayAccessSession(principal, projectId, sessionId)) throw new DomainError("FORBIDDEN", "看会话现场需要这个会话的权限");
    const session = await this.deps.session(projectId, sessionId), own = this.deps.own(projectId, sessionId);
    if (!session) throw new DomainError("NOT_FOUND", "没有这个会话");
    return { cwd: await this.directory(projectId, sessionId, session.cwd), own };
  }
  /** Copies nobody needs: their working tree is gone, or they were made for a look at a Session without Turns of its own. */
  async sweep(): Promise<void> {
    await this.where.sweep(); await this.living.sweep().catch(error => this.deps.note(`what is kept of commands was not swept: ${words(error)}`));
    for (const name of await readdir(this.deps.root).catch(() => [])) {
      const dir = join(this.deps.root, name);
      if (name.endsWith(".gone")) { await rm(dir, { recursive: true, force: true }); continue; }
      const worktree = await readFile(join(dir, "worktree"), "utf8").catch(() => null);
      if (worktree === null) continue;
      const there = await stat(worktree).then(() => true, () => false), place = this.place(worktree);
      if (there) await place.marks.serial(async () => { if (place.journal.settled) await place.journal.expire(Date.now()); }).catch(() => undefined);
      if (there && ((await place.shadow.refs("refs/turns/").catch(() => [null])).length || Date.now() - (await stat(dir)).mtimeMs < IDLE_COPY_MS)) continue;
      await this.forget(worktree);
    }
  }
  /** Undos the last run of the service left half done. */
  async resume(): Promise<void> {
    for (const name of await readdir(this.deps.root).catch(() => [])) {
      const worktree = await readFile(join(this.deps.root, name, "worktree"), "utf8").catch(() => null);
      if (worktree === null || !await stat(worktree).then(() => true, () => false)) continue;
      await this.settle(this.place(worktree));
    }
  }

  // --- telling clients to read again ---

  subscribe(listener: (event: SceneChanged) => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  /** Only while somebody looks: a client that never read this scene has nothing to read again. */
  private emit(projectId: string, sessionId: string, what: SceneChanged["what"]): void {
    if (Date.now() - (this.looks.get(`${projectId}:${sessionId}`)?.at ?? 0) > LOOK_MS) return;
    for (const listener of [...this.listeners]) listener({ projectId, sessionId, what });
  }
  /** The Session is at work in another directory than the one looked at: whoever looks reads all of it again. */
  private leave(look: Look): void { look.watcher?.close(); look.watcher = null; look.place = null; look.seen = null; look.services = null; this.emit(look.projectId, look.sessionId, ["changes", "files", "processes"]); }
  /** Somebody read this scene, in `cwd`: its working tree is watched for a while. Nobody looking, nothing watched. */
  private look(projectId: string, sessionId: string, cwd: string, place: Place | null, now: Snapshot | null): void {
    const key = `${projectId}:${sessionId}`, look: Look = this.looks.get(key) ?? { projectId, sessionId, place: null, at: 0, watcher: null, timer: null, comparing: false, again: false, last: 0, rest: SPACE_MS, seen: null, services: null, soon: [], soonTimer: null, checking: false };
    look.at = Date.now(); this.looks.set(key, look);
    if (look.place && look.place.worktree !== cwd) this.leave(look);
    if (now) look.seen = stateOf(now); // What the reader has: a change after it is news.
    if (place && !look.watcher) {
      look.place = place;
      try {
        look.watcher = watch(place.worktree, { recursive: true, persistent: false }, () => this.stir(look));
        look.watcher.on("error", () => { look.watcher?.close(); look.watcher = null; });
      } catch { look.watcher = null; }
    }
    if (!this.poll) { this.poll = setInterval(() => void this.rounds(), SERVICES_MS); this.poll.unref(); }
  }
  private stir(look: Look): void {
    if (!this.listeners.size) return;
    // It may have been written after the comparison under way read the file.
    if (look.comparing) { look.again = true; return; }
    if (look.timer) return;
    // After things have settled, and not again at once: a build writes thousands of files.
    look.timer = setTimeout(() => {
      look.timer = null; look.comparing = true; look.again = false;
      void this.compare(look).finally(() => { look.comparing = false; if (look.again && this.looks.get(`${look.projectId}:${look.sessionId}`) === look) this.stir(look); });
    }, Math.max(SETTLE_MS, look.last + look.rest - Date.now())); look.timer.unref();
  }
  private async compare(look: Look): Promise<void> {
    if (!look.place || !this.deps.canWrite()) return;
    const place = look.place, from = Date.now(), now = await place.marks.serial(async () => undefined).then(() => place.shadow.look(view => view.snapshot())).catch(() => null);
    // A tree that takes long to read is read less often.
    look.last = Date.now(); look.rest = Math.max(SPACE_MS, 5 * (look.last - from));
    if (look.place !== place) return; // It is at work somewhere else by now.
    // The working tree it was at work in is gone: whoever looks reads again, and gets the Session's own directory.
    if (!now && !this.deps.own(look.projectId, look.sessionId) && !existsSync(place.worktree)) this.leave(look);
    if (!now) return;
    const seen = stateOf(now);
    // Ignored files, or a file written with what it had: nothing to read again.
    if (seen !== look.seen) { look.seen = seen; this.emit(look.projectId, look.sessionId, ["changes", "files"]); }
  }
  private async rounds(): Promise<void> {
    for (const [key, look] of this.looks) {
      if (Date.now() - look.at > LOOK_MS) { look.watcher?.close(); if (look.timer) clearTimeout(look.timer); if (look.soonTimer) clearTimeout(look.soonTimer); this.looks.delete(key); continue; }
      if (!this.listeners.size) continue;
      const cwd = look.place?.worktree ?? this.deps.own(look.projectId, look.sessionId)?.worktree;
      // A commit changes no file in the working tree.
      if (look.place) this.stir(look);
      if (cwd) await this.lookAtServices(look, cwd);
    }
    if (!this.looks.size && this.poll) { clearInterval(this.poll); this.poll = null; }
  }
  /** This Session's services looked at; a change is news to whoever looks. One look at a time per Session. */
  private async lookAtServices(look: Look, cwd: string): Promise<void> {
    if (look.checking) return;
    look.checking = true;
    try {
      const services = await listServices(cwd, { terminalPids: this.deps.terminalPids?.(look.sessionId) ?? [] }).catch(() => null);
      if (!services) return;
      const seen = JSON.stringify(services.map(s => [s.pid, s.port]));
      if (look.services !== null && look.services !== seen) this.emit(look.projectId, look.sessionId, ["processes"]);
      look.services = seen;
    } finally { look.checking = false; }
  }
  /**
   * Services looked at after each of `after` (ms from now), for a Session somebody is looking at; nobody looking, nothing done. Several
   * terminals at work at once share one timer and one look at each moment (those within a quarter second of each other are one).
   */
  private servicesSoon(projectId: string, sessionId: string, after: number[]): void {
    const look = this.looks.get(`${projectId}:${sessionId}`);
    if (this.closed || !look || Date.now() - look.at > LOOK_MS || !this.listeners.size) return;
    const now = Date.now();
    look.soon = [...look.soon, ...after.map(ms => now + ms)].sort((a, b) => a - b).filter((at, i, all) => i === 0 || at - all[i - 1]! >= 250);
    this.soonNext(look);
  }
  private soonNext(look: Look): void {
    if (look.soonTimer) { clearTimeout(look.soonTimer); look.soonTimer = null; }
    if (this.closed) { look.soon = []; return; }
    const next = look.soon[0];
    if (next === undefined) return;
    look.soonTimer = setTimeout(() => {
      look.soonTimer = null;
      look.soon = look.soon.filter(at => at > Date.now() + 100);
      const cwd = look.place?.worktree ?? this.deps.own(look.projectId, look.sessionId)?.worktree;
      void (cwd && this.looks.get(`${look.projectId}:${look.sessionId}`) === look ? this.lookAtServices(look, cwd) : Promise.resolve()).finally(() => this.soonNext(look));
    }, Math.max(0, next - Date.now()));
    look.soonTimer.unref();
  }
  close(): void {
    this.closed = true;
    if (this.poll) clearInterval(this.poll); this.poll = null;
    for (const timer of this.again.values()) clearTimeout(timer); this.again.clear();
    for (const look of this.looks.values()) { look.watcher?.close(); if (look.timer) clearTimeout(look.timer); if (look.soonTimer) clearTimeout(look.soonTimer); look.soonTimer = null; look.soon = []; }
    this.looks.clear(); this.listeners.clear();
  }
}
