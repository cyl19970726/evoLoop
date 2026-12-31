/** PR (canvas board 146): how far the pull request of this Session has come, what its checks found, and whether it conflicts; or the way to ask for one. */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@evoloop/ui";
import { ChevronDown, ChevronRight, ExternalLink, GitBranch, LoaderCircle } from "lucide-react";
import type { OwnSession, OwnSessionCheckLog } from "@evoloop/contracts/own-sessions";
import type { OwnSessionReviewBrief } from "@evoloop/contracts/own-session-review";
import type { SceneProps } from "../session/slot";
import { readTime } from "../../../shared/day";
import { NotDone } from "../../shell/NotDone";
import { dimmed, Why } from "../../shell/Why";
import { offersPr, prButton, requestAt, useAskedForPr, unpushedOf } from "./asked";
import { refused, useIO, type Refused } from "./io";
import { counted, failed, fixShown, passed, prShown, tellingLine, type Mark, type Tone } from "./pr-checks";
import { oldToo } from "./old-too";
import { prReview, stageOf } from "./reviewed";
import { Ring } from "./Ring";
import { useSteadyRead } from "./steady";

const tones: Record<Tone, [text: string, dot: string]> = {
  running: ["text-running", "bg-running"], yours: ["text-warning", "bg-warning"], done: ["text-(--role-green)", "bg-(--role-green)"],
  failed: ["text-destructive", "bg-destructive"], quiet: ["text-text-secondary", "border-[1.5px] border-idle"],
};
const Dot = ({ tone }: { tone: Tone }) => <i aria-hidden="true" className={`size-2 flex-none rounded-full ${tones[tone][1]}`} />;

const said: Record<NonNullable<Mark>, string> = { done: "完", now: "在看", red: "没过", yours: "等你" };

/** `said`: what the mark is read as, where its own word would not do. */
interface Step { name: string; mark: Mark; note: string; said?: string; press?: (() => void) | undefined }
function Steps({ steps }: { steps: Step[] }) {
  return (
    <ol aria-label="走到哪" className="grid grid-cols-4 pt-4">
      {steps.map(({ name, mark, note, said: word, press }, at) => {
        const inside = <>
          <Ring mark={mark} {...mark ? { label: `${name}：${word || mark === "now" && note || said[mark]}` } : {}} />
          <span className="text-small font-semibold">{name}</span>
          <span className={`min-h-4 max-w-full px-1 text-caption wrap-anywhere ${mark === "red" ? "text-destructive" : mark === "yours" ? "text-warning" : mark === "now" ? "text-running" : "text-text-secondary"}`}>{note}</span>
        </>;
        const box = "flex w-full min-w-0 flex-col items-center gap-1 text-center";
        return (
          <li key={name} className="relative min-w-0">
            {at > 0 && <i aria-hidden="true" className={`absolute right-[calc(50%+17px)] top-[9px] h-px w-[calc(100%-34px)] ${mark && steps[at - 1]!.mark === "done" ? "bg-(--role-green)" : "bg-line-strong"}`} />}
            {press ? <button type="button" onClick={press} className={`${box} rounded-md hover:[&>span]:underline`}>{inside}</button> : <div className={box}>{inside}</div>}
          </li>
        );
      })}
    </ol>
  );
}

/** A line of its own: a mark, what is so, what goes with it, and what can be pressed. */
function Line({ sign, words, under, children }: { sign: ReactNode; words: string; under?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex min-h-12 items-center gap-3 border-t border-border py-2">
      <span className="flex size-[18px] flex-none items-center justify-center">{sign}</span>
      <span className="min-w-0 flex-1 wrap-anywhere"><span className="block text-small font-semibold">{words}</span>{under && <span className="block text-caption text-text-secondary">{under}</span>}</span>
      {children}
    </div>
  );
}

const hostOf = (url: string): string => URL.canParse(url) ? new URL(url).host : "";

/** What one that failed wrote, up to where it failed: asked for when it is opened, and not before. `github`: its page is on GitHub, where the log is. */
function Log({ url, github }: { url: string; github: boolean }) {
  const io = useIO(), [got, setGot] = useState<OwnSessionCheckLog | Refused | null>(null), [again, setAgain] = useState(0), [busy, setBusy] = useState(true);
  const whole = useRef<HTMLDivElement>(null), box = useRef<HTMLPreElement>(null), telling = useRef<HTMLSpanElement>(null), pressed = useRef(false);
  const lines = got && !refused(got) ? got.lines : [], told = tellingLine(lines);
  useEffect(() => {
    let gone = false;
    setBusy(true);
    void io.checkLog(url).then(value => { if (!gone) { setGot(value); setBusy(false); } });
    return () => { gone = true; };
  }, [url, again]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    if (!box.current) return;
    // It stands on the line that says what failed; where none does, on the end, which is where it failed.
    const line = telling.current;
    box.current.scrollTop = line ? box.current.scrollTop + line.getBoundingClientRect().top - box.current.getBoundingClientRect().top - 8 : box.current.scrollHeight;
    // 重试 goes away with what it brought: the keyboard goes to that, unless it has gone elsewhere meanwhile.
    const at = document.activeElement;
    if (pressed.current && (at === document.body || whole.current!.contains(at))) box.current.focus();
    pressed.current = false;
  }, [got]);
  const out = <button type="button" onClick={() => io.openExternal(url)} className="flex h-8 flex-none items-center gap-1.5 rounded-md text-small text-text-secondary hover:text-foreground">{github ? "在 GitHub 看" : "打开它的网页"}<ExternalLink size={16} aria-hidden="true" /></button>;
  return (
    <div ref={whole} className="pb-2 pl-[30px]">
      {!got ? <p role="status" className="flex min-h-24 items-center justify-center rounded-md border border-border bg-raised text-small text-text-secondary">在取</p>
        : refused(got) ? <div className="flex flex-wrap items-center gap-x-4 gap-y-2"><NotDone className="min-w-0 flex-1 basis-40 text-small">{got.message}</NotDone>
          {/* A log that is not on GitHub is not had by asking again. */}
          {github && <Button variant="secondary" size="compact" className="flex-none" aria-disabled={busy || undefined} onClick={() => { if (busy) return; pressed.current = true; setAgain(times => times + 1); }}>
            {busy && <LoaderCircle aria-hidden="true" className="animate-spin motion-reduce:animate-none" />}{busy ? "正在取" : "重试"}</Button>}{out}</div>
        : <>
          <pre ref={box} role="region" tabIndex={0} aria-label="日志" className="max-h-64 select-text overflow-auto whitespace-pre-wrap wrap-anywhere rounded-md border border-border bg-raised px-3 py-2 font-mono text-caption">
            {told < 0 ? lines.join("\n") || "日志是空的" : <>{lines.slice(0, told).map(line => `${line}\n`).join("")}<span ref={telling}>{lines[told]}</span>{lines.slice(told + 1).map(line => `\n${line}`).join("")}</>}
          </pre>
          <div className="flex justify-end">{out}</div>
        </>}
    </div>
  );
}

function Failed({ item, pr }: { item: NonNullable<OwnSession["checks"]>["items"][number]; pr: string }) {
  const [shown, setShown] = useState(false);
  return (
    <li className="border-t border-border">
      <div className="flex min-h-12 items-center gap-3 py-2">
        <Ring mark="red" />
        <span className="min-w-0 flex-1 select-text wrap-anywhere"><span className="block text-small font-semibold">{item.name}</span>{item.status === "cancelled" && <span className="block text-caption text-destructive">取消了</span>}</span>
        {item.detailsUrl && <button type="button" aria-expanded={shown} aria-label={`${shown ? "收起" : "看哪里错"}：${item.name}`} onClick={() => setShown(now => !now)} className="flex h-8 flex-none items-center gap-1.5 rounded-md text-small text-text-secondary hover:text-foreground">
          {shown ? <>收起<ChevronDown size={16} aria-hidden="true" /></> : <>看哪里错<ChevronRight size={16} aria-hidden="true" /></>}
        </button>}
      </div>
      {shown && item.detailsUrl && <Log url={item.detailsUrl} github={hostOf(item.detailsUrl) === hostOf(pr)} />}
    </li>
  );
}

/** By its name and address, which two can share: a key each all the same, so that none is left behind. */
function keyed<Item extends { name: string; detailsUrl: string | null }>(items: Item[]): Array<[string, Item]> {
  const seen = new Map<string, number>();
  return items.map(item => { const of = `${item.name}\n${item.detailsUrl ?? ""}`, at = seen.get(of) ?? 0; seen.set(of, at + 1); return [`${of}\n${at}`, item]; });
}

function Checks({ checks, pr }: { checks: NonNullable<OwnSession["checks"]>; pr: string }) {
  const [shown, setShown] = useState(false);
  const n = counted(checks), good = checks.items.filter(passed), unlisted = checks.more > 0 && n.passed === null;
  const look = (item: typeof checks.items[number]) => failed(item) ? "bg-destructive" : passed(item) ? "bg-(--role-green)" : "bg-running";
  const word = { failure: "没过", cancelled: "取消了", pending: "在跑", success: "过了", skipped: "跳过了" };
  const parts = [n.failed && `${n.atLeast ? "至少 " : ""}${n.failed} 项没过`, n.pending && !unlisted && `${n.pending} 项在跑`, n.passed && `${n.passed} 项过了`].filter(Boolean).join("，");
  return (
    <>
      <div className="flex items-center gap-4 border-t border-border py-4">
        <div role="img" aria-label={`${n.total} 项检查：${parts}`} className="flex min-w-0 flex-1 flex-wrap gap-1">
          {checks.items.map((item, at) => <i key={at} title={`${item.name}，${word[item.status]}`} data-check={item.status} className={`size-3 rounded-[2px] ${look(item)}`} />)}
        </div>
        {unlisted ? <span className="flex-none text-caption text-text-secondary">还有 {checks.more} 项没列</span>
          : n.pending > 0 && <span className="flex-none text-caption tabular-nums text-text-secondary">{n.passed} / {n.total}</span>}
      </div>
      {n.failed > 0 && <ul aria-label="没过的检查">
        {keyed(checks.items.filter(failed)).map(([key, item]) => <Failed key={key} item={item} pr={pr} />)}
      </ul>}
      {!!n.passed && <>
        <button type="button" aria-expanded={shown} onClick={() => setShown(now => !now)} className="flex min-h-12 w-full items-center gap-3 border-t border-border py-2 text-left">
          <Ring mark="done" /><span className="flex-1 text-small font-semibold">过了 {n.passed} 项</span>
          {shown ? <ChevronDown size={16} aria-hidden="true" className="text-text-secondary" /> : <ChevronRight size={16} aria-hidden="true" className="text-text-secondary" />}
        </button>
        {shown && <ul aria-label="过了的检查" className="pb-3 pl-[30px] text-small text-text-secondary">
          {good.map((item, at) => <li key={at} className="flex items-baseline gap-3 py-0.5"><span className="min-w-0 flex-1 select-text wrap-anywhere">{item.name}</span>{item.status === "skipped" && <span className="flex-none">跳过了</span>}</li>)}
          {checks.more > 0 && <li className="py-0.5">还有 {checks.more} 项没列</li>}
        </ul>}
      </>}
    </>
  );
}

export function Pr({ sessionId, own, reviewed, toChanges, end }: { sessionId: string; own: OwnSession; /** How the last review stands, as far as it is known here. */ reviewed: OwnSessionReviewBrief | undefined; /** To all that the branch changes. */ toChanges: () => void; end?: SceneProps["end"] }) {
  const io = useIO(), zone = io.useZone();
  const [busy, setBusy] = useState(false), [trouble, setTrouble] = useState<Refused | null>(null);
  const [asking, setAsking] = useState(false), [unasked, setUnasked] = useState<Refused | null>(null);
  const [sent, asked, pressed] = useAskedForPr(sessionId, own);
  const read = useSteadyRead("scene.changes", { range: "branch" }), branch = read.data;
  const pr = own.pullRequest, button = prButton(own, sent, pressed);
  const check = useSteadyRead("scene.processes", {}).data?.check ?? null;
  const { checks } = own, request = pr ? requestAt(own, sent, button.again) : null;
  // Nothing of it is left on this machine, as far as that is known, and nobody is at it, another AI looking it over included.
  const settled = (own.activity === "idle" || own.activity === "closed") && !own.helpersAtWork && own.changes?.files === 0 && stageOf(reviewed) !== "under_way" && !reviewed?.fixing && (!request || request.at === "in");
  const [stopping, setStopping] = useState(false);
  const fix = fixShown(own, stopping && own.activity === "working"), put = own.pullRequestFix;
  // What was asked for goes on its way: not taken again until the Session says something new of it, or nothing has come of it for a while.
  const [fixSent, setFixSent] = useState<string | null>(null), [fixAnswered, setFixAnswered] = useState(false), whole = useRef<HTMLElement>(null), held = useRef(false);
  const standing = JSON.stringify(put ?? null), waiting = fixSent === standing;
  useEffect(() => { if (fixSent !== null && !waiting) setFixSent(null); }, [fixSent, waiting]);
  useEffect(() => { if (!waiting || !fixAnswered) return; const later = setTimeout(() => setFixSent(null), 15_000); return () => clearTimeout(later); }, [waiting, fixAnswered]);
  useEffect(() => { if (stopping && own.activity !== "working" && put?.state === "over") setStopping(false); }, [stopping, own.activity, put?.state]);
  // A button pressed goes away with what comes of it: the keyboard stays in the page, unless it has gone elsewhere meanwhile.
  const hold = () => { held.current = !!whole.current?.contains(document.activeElement); };
  useEffect(() => {
    if (!held.current || document.activeElement !== document.body) return;
    held.current = false;
    whole.current?.focus();
  }, [fix?.going, fix?.offer]);
  const view = pr ? prShown(pr.state, checks, settled && !fix?.going) : null, retriable = view?.line === "unread" || view?.line === "not_yet";
  // Read since by itself: what came of pressing 重试 is over, and does not come back with a later failure to read.
  // A refusal that arrives after that read is over too.
  useEffect(() => { if (!retriable && unasked) setUnasked(null); }, [retriable, unasked]);
  const ask = async () => {
    setBusy(true); setTrouble(null);
    const result = await io.pullRequest();
    setBusy(false);
    if (refused(result)) setTrouble(result); else asked(own);
  };
  const again = async () => {
    setAsking(true); setUnasked(null);
    setUnasked(await io.checks());
    setAsking(false);
  };
  const putRight = async (what: "checks" | "conflict") => {
    hold(); setFixSent(standing); setFixAnswered(false); setTrouble(null); setStopping(false);
    const result = await io.fixPullRequest(what);
    setFixAnswered(true);
    if (result) { setFixSent(null); setTrouble(result); }
  };
  const noMore = async () => {
    hold(); setTrouble(null); setStopping(true);
    const result = await io.stopPullRequestFix();
    if (result) { setStopping(false); setTrouble(result); }
  };
  const press = <Button variant="primary" size="compact" disabled={busy || button.off} onClick={() => void ask()}>{button.words}</Button>;
  // Why it was asked for and is not there, or not brought up to date: said here too, where the button to try again is.
  // Not while it is being tried again: that reason is of the try before.
  const lost = own.pullRequestFailed, why = lost && !(button.off && sent) && <NotDone unknown={!lost.known} className="pb-2 text-small">{lost.what === "open" ? "没开成 PR：" : "没推到 PR 上："}{lost.says}</NotDone>;
  if (!pr || !view) {
    // Not read is said as such: it is not "no files".
    const files = branch && !branch.unavailable ? ` · ${branch.files.length} 个文件` : branch || read.error ? " · 改动没读到" : "";
    return (
      <section aria-label="PR" className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <p className="pt-1 font-mono text-label text-text-secondary">{own.branch}{files}{check?.passed === false ? " · 检查没过" : ""}{oldToo(check) && `，${oldToo(check)}`}</p>
        <div className="pt-3">{why}{press}</div>
        {trouble && <NotDone unknown={trouble.unanswered} className="pt-2 text-small">{trouble.message}</NotDone>}
      </section>
    );
  }
  const open = pr.state === "open", ended = own.state === "ended";
  // What was committed and is not on it would be counted here with what is.
  const elsewhere = open && !checks?.pushed;
  // What the branch changes is what the pull request does only with nothing beside it: uncommitted, on its way there, or said not to have got there.
  const files = branch && !branch.unavailable && !branch.truncated && branch.files.length && !own.changes?.files && !elsewhere && (!request || request.at === "in") ? branch.files : null;
  const sum = (of: "added" | "removed") => files?.reduce((all, file) => all + (file[of] ?? 0), 0) ?? 0;
  const added = sum("added"), removed = sum("removed");
  const seen = checks?.at ? readTime(checks.at, zone) : "", listed = open && checks?.at ? checks : null;
  // That one is over; what was changed since goes into another.
  const offered = !ended && offersPr(own, sent, pressed !== undefined, button.again);
  // What it committed and did not push: what GitHub says is of the version before, so that is pushed before anything is put right.
  const behind = (own.state === "open" || own.state === "kept") && unpushedOf(own);
  const retry = <Button variant="secondary" size="compact" className="flex-none" aria-disabled={asking || undefined} onClick={() => { if (!asking) void again(); }}>
    {asking && <LoaderCircle aria-hidden="true" className="animate-spin motion-reduce:animate-none" />}{asking ? "正在读" : "重试"}</Button>;
  // While it is at it that is how the pull request stands, whatever GitHub still says of the commit before.
  const now = fix?.going && put?.state === "changing" ? { words: put.what === "conflict" ? "在解决冲突" : "在修", tone: "running" as const }
    : fix?.yours ? { words: "等你", tone: "yours" as const } : view;
  // Which run of the checks these are, where they are the ones of what it pushed.
  const run = open && put?.what === "checks" && put.head && put.head === checks?.head ? `第 ${put.round} 遍` : "";
  return (
    <section ref={whole} tabIndex={-1} aria-label="PR" className="@container flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 pt-5 @min-[480px]:px-6">
        <header className="pb-4">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
            <h2 className="min-w-0 select-text text-heading font-semibold wrap-anywhere">{own.title || own.branch}</h2>
            <span className="flex-none font-mono text-caption text-text-secondary">PR #{pr.number}</span>
            <p role="status" className="ml-auto flex flex-none items-center gap-2 text-small"><Dot tone={now!.tone} /><span className={tones[now!.tone][0]}>{now!.words === "都过了" && reviewed?.open ? "检查都过了" : now!.words}</span></p>
          </div>
          <Steps steps={[{ name: "做", mark: "done", note: files ? `${files.length} 个文件` : "" }, { name: "审", ...prReview(reviewed), press: ended ? undefined : toChanges },
            { name: "检查", mark: view.marks[0], note: [run, view.notes[0]].filter(Boolean).join("，") }, { name: "合进主线", mark: view.marks[1], note: view.notes[1] }]} />
        </header>
        {checks?.conflict === "conflict" && open && <p className="border-t border-border py-3 text-small">别人先合进去的，和这边改到了同一处。</p>}
        {behind && !button.off && <Line sign={<Dot tone="quiet" />} words="新改的还没推上去" />}
        {fix?.words && <Line sign={<Dot tone={fix.going ? "running" : "yours"} />} words={fix.words} under={fix.under}>
          {fix.going && <Button variant="secondary" size="compact" className="flex-none" onClick={() => void noMore()}>停下</Button>}
        </Line>}
        {view.line === "none_yet" && <Line sign={<Ring mark={null} />} words="检查还没开始" />}
        {view.line === "conflict_unknown" && <Line sign={<Dot tone="running" />} words="在看有没有冲突" under={`${counted(checks!).total} 项都过了`} />}
        {view.line === "unsaid" && <Line sign={<Dot tone="quiet" />} words="没读到检查" />}
        {view.line === "not_yet" && <Line sign={<Dot tone="quiet" />} words="还没读到检查">{retry}</Line>}
        {view.line === "unread" && <Line sign={<Dot tone="quiet" />} words="没读到检查" under={seen && `看到的是 ${seen} 的`}>{retry}</Line>}
        {unasked && retriable && <NotDone unknown={unasked.unanswered} className="pb-3 text-small">{unasked.message}</NotDone>}
        {!!listed?.items.length && <Checks checks={listed} pr={pr.url} />}
        <div className="flex min-h-12 flex-wrap items-center gap-x-3 border-t border-border py-2 text-small">
          <GitBranch size={16} aria-hidden="true" className="ml-px flex-none text-text-secondary" />
          <span className="flex-1 whitespace-nowrap font-semibold">{files ? `${files.length} 个文件` : !branch && !read.error || branch && !branch.unavailable ? "改动" : "改动没读到"}</span>
          {!!(added || removed) && <span className="flex flex-none gap-3 font-mono text-caption">
            {!!added && <span className="text-(--role-green)">+{added}</span>}
            {!!removed && <span className="text-destructive">−{removed}</span>}
          </span>}
          {!ended && <button type="button" onClick={toChanges} className="flex h-8 flex-none items-center gap-1.5 rounded-md text-text-secondary hover:text-foreground">看改动<ChevronRight size={16} aria-hidden="true" /></button>}
        </div>
      </div>
      <div className="flex-none border-t border-border px-4 py-3 @min-[480px]:px-6">
        {why}
        {trouble && <NotDone unknown={trouble.unanswered} className="pb-2 text-small">{trouble.message}</NotDone>}
        <div className="flex flex-wrap justify-end gap-2">
          {/* White only when another has looked and there is nothing left to see to. */}
          <Button variant={view.words === "等你" && stageOf(reviewed) === "clear" && !offered && !behind ? "primary" : "secondary"} size="compact" onClick={() => io.openExternal(pr.url)}>在 GitHub 打开</Button>
          {/* Merged, what is left to do is to end the Session. */}
          {pr.state === "merged" && end && <Button variant={offered ? "secondary" : "primary"} size="compact" onClick={end}>结束会话</Button>}
          {offered && press}
          {behind && <Button variant="primary" size="compact" disabled={busy || button.off} onClick={() => void ask()}>{button.off ? button.words : "更新 PR"}</Button>}
          {/* One white button: a pull request still to be asked for has it. */}
          {fix?.offer && !behind && <Why words={fix.still}><Button variant={offered ? "secondary" : "primary"} size="compact" className={dimmed} aria-disabled={!!fix.still || waiting || undefined}
            onClick={() => { if (!fix.still && !waiting) void putRight(fix.offer!); }}>{fix.offer === "conflict" ? "让它解决冲突" : "让它去修"}</Button></Why>}
        </div>
      </div>
    </section>
  );
}
