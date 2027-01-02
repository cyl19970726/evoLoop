/** Another AI looks at the changes (canvas board 146): who is asked, how it stands over the files, and each place it named. */
import { useEffect, useRef, useState } from "react";
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@evoloop/ui";
import { ArrowDown, ChevronDown, ChevronRight, LoaderCircle } from "lucide-react";
import type { OwnSession } from "@evoloop/contracts/own-sessions";
import type { OwnSessionReviewFinding, OwnSessionReviewer } from "@evoloop/contracts/own-session-review";
import { NotDone } from "../../shell/NotDone";
import { dimmed, Why } from "../../shell/Why";
import { cameTo, lookedAt, nextAfter, restSaid, roundSaid, spent, stageOf, type Reviewing, type Trouble } from "./reviewed";
import { doing, type Watched } from "./review-steps";
import { Ring } from "./Ring";

const turning = <LoaderCircle aria-hidden="true" className="animate-spin motion-reduce:animate-none" />;

/** Asks, and beside it who: picking one asks nobody yet. `words` null: nobody can be asked, and that is said on it. */
export function Ask({ review, own, who, words, white, at, over, choice = true }: { review: Reviewing; own: OwnSession; who: OwnSessionReviewer | null; words: string; white: boolean; at: Trouble["at"]; /** The review a pick is made over. */ over?: string; choice?: boolean }) {
  const variant = white ? "primary" : "secondary", asking = review.busy === "ask", many = choice && !!review.data && review.data.reviewers.length > 1;
  const why = review.blocked ?? (who ? null : "没有能来审的模型。");
  return (
    <span className="inline-flex max-w-full">
      <Why words={asking ? null : why}>
        <Button variant={variant} size="compact" className={`${dimmed} min-w-0 shrink ${many ? "rounded-r-none pr-1.5" : ""}`} aria-disabled={!!why || !!review.busy || undefined} onClick={() => { if (!why && !review.busy && who) review.ask(who.model, at); }}>
          {asking && turning}<span className="truncate">{asking ? "正在请" : words}</span>
        </Button>
      </Why>
      {many && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant={variant} size="compact" aria-label="换谁来审" className={`rounded-l-none pl-1 pr-2 ${why ? "opacity-50" : ""}`}><ChevronDown aria-hidden="true" /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-[288px]">
            {review.data!.reviewers.map(one => (
              <DropdownMenuItem key={one.model} aria-current={one.model === who?.model || undefined} onSelect={() => review.choose(one.model, over)} className={`min-h-8 ${one.model === who?.model ? "bg-selected" : ""}`}>
                <span className="min-w-0 flex-1 truncate">{one.name}</span>
                <span className="flex-none text-caption text-text-secondary">{one.same ? one.model === own.model?.model ? "写的就是它" : "跟写的是一家" : one.default ? "建议，换一家看" : ""}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </span>
  );
}

export const AskTrouble = ({ trouble, className }: { trouble: Trouble; className: string }) => <NotDone unknown={trouble.unanswered} className={className}>{trouble.message}</NotDone>;

/** Counts on by itself. */
function Spent({ since }: { since: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 10_000); return () => clearInterval(timer); }, []);
  return <span className="flex-none text-caption text-text-secondary">{spent(since, now)}</span>;
}
const Dot = ({ look }: { look: string }) => <i aria-hidden="true" className={`size-2 rounded-full ${look}`} />;

/** Over the files and the lines. `something`: there are changes to look at. */
export function ReviewBar({ review, own, something, go, at, watch }: { review: Reviewing; own: OwnSession; something: boolean; /** To the next place found; null: none can be gone to. */ go: (() => void) | null
  /** Which one was last gone to, of how many. */ at: { nth: number; of: number } | null;
  /** How the last one was gone about, opened and shut by the second line; null: it was not kept. */ watch?: { open: boolean; press(): void } | null }) {
  const { brief, last, data, trouble } = review, stage = stageOf(brief), name = brief?.by.name;
  // Somebody picked over this one stands before what would be offered by itself.
  const over = !!last && review.picked === last.id;
  const said = trouble?.at === "bar" ? <AskTrouble trouble={trouble} className="w-full text-small" /> : null;
  const line = (sign: React.ReactNode, words: React.ReactNode, second: string | null, red: boolean, right: React.ReactNode, rest: React.ReactNode = null, under = second || (watch ? "看它怎么审的" : null)) => (
    <div role="group" aria-label="审得怎样" className="flex-none border-b border-border bg-raised">
      <div className="flex min-h-14 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5">
        <span className="flex w-[18px] flex-none items-center justify-center">{sign}</span>
        <span role="status" className="min-w-0 flex-1 basis-32 select-text wrap-anywhere"><span className="block text-small font-semibold">{words}</span>{under && (watch
          ? <button type="button" aria-expanded={watch.open} aria-live="off" onClick={watch.press} className={`-mx-1 flex max-w-full items-center gap-0.5 rounded-sm px-1 text-left text-caption font-normal hover:bg-selected ${red ? "text-destructive" : "text-text-secondary"}`}>
            <span className="min-w-0 wrap-anywhere">{under}</span>{watch.open ? <ChevronDown size={14} aria-hidden="true" className="flex-none" /> : <ChevronRight size={14} aria-hidden="true" className="flex-none" />}</button>
          : <span className={`block text-caption ${red ? "text-destructive" : "text-text-secondary"}`}>{under}</span>)}</span>
        {right && <span className="ml-auto flex max-w-full flex-none items-center gap-3">{right}</span>}
        {said}
      </div>
      {rest}
    </div>
  );
  if (stage === "none") {
    if (!data && review.unread && something) return line(<Dot look="border-[1.5px] border-idle" />, "没读到能请谁审", null, false, <Button variant="secondary" size="compact" onClick={review.again}>重试</Button>);
    if (!data || !review.onlyOwn || !something) return null;
    const who = review.pick!;
    return line(<Dot look="bg-idle" />, "没有别家能审", `${who.name} ${who.model === own.model?.model ? "审自己写的" : "跟写的是一家"}，容易漏掉同一处`, false, <Ask review={review} own={own} who={who} words={`还是请 ${who.name} 审`} white={false} at="bar" />);
  }
  // Not read this time: what the list of Sessions says of it is still so.
  const retry = review.unread && <Button variant="secondary" size="compact" onClick={review.again}>重试</Button>;
  // What it found has gone back to the Session: its changing the files is not a change to be asked about.
  if (brief!.fixing && stage !== "under_way") return line(<Dot look="bg-running" />, "在改，改完自动再审", roundSaid(brief!.round) || null, false, retry || null);
  if (stage === "under_way") return line(<Dot look={brief!.state === "looking" ? "bg-running" : "border-[1.5px] border-idle"} />, brief!.state === "looking" ? `${name} 在审` : `等 ${name} 来审`, doing((last as Watched | null)?.doing) ?? (brief!.fixing ? roundSaid(brief!.round) || null : null), false,
    <><Spent since={brief!.startedAt} />{last && <Button variant="secondary" size="compact" className={dimmed} aria-disabled={!!review.busy || undefined} onClick={() => { if (!review.busy) review.stop(); }}>{review.busy === "stop" ? <>{turning}正在停</> : "停下"}</Button>}{retry}</>);
  if (stage === "failed" || stage === "stopped") {
    const next = last && data && nextAfter(last, data.reviewers, review.pick), who = over ? review.pick : next?.who ?? null;
    const words = !who ? "再审一次" : over ? `请 ${who.name} 审` : next!.other ? `换 ${who.name} 审` : "再审一次";
    return line(stage === "failed" ? <Ring mark="red" /> : <Dot look="bg-idle" />, stage === "failed" ? `${name} 没审成` : "停了，没审完", last?.problem ?? (watch && last && lookedAt(last) || null), stage === "failed",
      last ? <Ask review={review} own={own} who={who} words={words} white={!review.onlyOwn} at="bar" over={last.id} /> : retry);
  }
  const untried = (stage === "clear" || stage === "unsure") && last?.untried.length ? last.untried : null;
  const missed = untried && <div className="flex min-h-12 items-baseline gap-3 border-t border-border px-4 py-3 text-small"><span className="flex-none text-text-secondary">没试到的</span>
    <ul aria-label="没试到的" className="max-h-28 min-w-0 flex-1 select-text overflow-y-auto">{untried.map((one, at) => <li key={at} className="wrap-anywhere">{one}</li>)}</ul></div>;
  const came = brief!.found ? `${name} 审完，${cameTo(brief!)}` : `${name} ${cameTo(brief!)}`;
  // What is still to be had changed or left: not set aside, and where the service tells, not yet handed back.
  const places = review.done?.findings.filter(one => !one.skipped) ?? [], unsent = places.filter(one => !one.sent).map(one => one.id);
  // All of it handed back after the third look: that was the owner's decision, and it is made. Before the third, one handed back can have come to nothing
  // without a word of it (only all of them are looked at again), so they can be asked again.
  const decided = brief!.rest === "limit" && !!places.length && !unsent.length;
  const rest = !brief!.open ? null : decided ? "让它改了" : brief!.rest ? restSaid[brief!.rest] : null;
  if (stage === "changed" || stage === "unsure") {
    const who = over ? review.pick : data?.reviewers.find(one => one.model === last?.by.model) ?? review.pick;
    const again = (words: string) => last ? <Ask review={review} own={own} who={who} words={words} white={!review.onlyOwn} at="bar" choice={false} /> : retry;
    return stage === "changed" ? line(<Dot look="bg-idle" />, `审过以后，又改了 ${brief!.changedSince} 个文件`, rest, false, again("审新改的"))
      : line(<Dot look="bg-idle" />, came, [last && lookedAt(last), "审过以后改没改，现在比不出"].filter(Boolean).join("；"), false, again("再审一次"), missed);
  }
  // To have it changed: only by a service that can, which tells of that on what it found.
  const can = stage === "found" && review.done?.fixing !== undefined && !!places.length && !decided;
  const why = own.state !== "open" ? own.state === "kept" ? "这个会话先留着了，接回来再让它改。" : "这个会话现在不能接着干。" : own.activity === "working" ? "它还在干活，停下来再让它改。" : null;
  const limit = brief!.rest === "limit" && unsent.length > 0;
  const press = (words: string, white: boolean, act: () => void, still: string | null) => (
    <Why words={still}><Button variant={white ? "primary" : "secondary"} size="compact" className={`${dimmed} min-w-0`} aria-disabled={!!still || !!review.busy || undefined} onClick={() => { if (!still && !review.busy) act(); }}>
      <span className="truncate">{words}</span></Button></Why>
  );
  // Three looks and still something: what is left is the owner's to decide, one way or the other.
  const change = !can ? null : limit ? <>{press("不改了", false, () => review.skip(unsent, true), null)}{press(`照 ${name} 说的改`, true, () => review.fix(unsent), why)}</>
    : press("都让它改", true, () => review.fix(), why);
  // How many were found is pressed to go to them, one after another.
  const found = go && stage === "found" && places.length
    ? <button type="button" onClick={go} className="-mx-1 flex max-w-full items-center gap-1.5 rounded-sm px-1 text-left hover:bg-selected focus-visible:bg-selected">
      <span className="min-w-0 wrap-anywhere">{came}</span>
      {at && at.of === places.length && at.of > 1 && <span className="flex-none text-caption font-normal tabular-nums text-text-secondary">{at.nth}/{at.of}</span>}
      <ArrowDown size={16} aria-hidden="true" className="flex-none text-text-secondary" />
    </button> : came;
  return line(can && limit ? <Dot look="bg-warning" /> : <Ring mark={stage === "found" ? "red" : "done"} />, found, (can && limit ? rest : [rest, last && lookedAt(last)].filter(Boolean).join("；")) || null, false,
    change || retry ? <>{change}{retry}</> : null, missed);
}

/** One place it named, under its line. `tall`: how much room it takes, which only drawing it tells. */
export function Finding({ finding, where, still, busy, lit, skip, fix, fixing, watch, tall }: { finding: OwnSessionReviewFinding; /** Said of one that is not under its line. */ where: string; /** Why nothing can be set aside now. */ still: string | null; /** A press is on its way: no other is taken. */ busy: boolean; /** It was just gone to. */ lit: boolean; skip(skip: boolean): void
  /** Has this one changed; null: the service cannot. */ fix: (() => void) | null; /** All that was found is being changed. */ fixing: boolean;
  /** Goes to the step it was tried in; null: which one cannot be told, or it was not kept. */ watch?: (() => void) | null; tall(height: number): void }) {
  const box = useRef<HTMLDivElement>(null), latest = useRef(tall);
  latest.current = tall;
  useEffect(() => {
    const element = box.current!, observer = new ResizeObserver(() => latest.current(element.offsetHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  // The button pressed goes away with the press: the one that takes it back has the keyboard then. A place handed back keeps it on the card,
  // where a second Enter does nothing: the button left there would set aside what was just sent.
  const held = useRef<"skip" | "fix" | null>(null), pressed = (what: "skip" | "fix", act: () => void) => { if (still || busy) return; held.current = box.current?.contains(document.activeElement) ? what : null; act(); };
  const press = (next: boolean) => pressed("skip", () => skip(next));
  useEffect(() => {
    const what = held.current;
    if (!what) return;
    held.current = null;
    // Gone elsewhere meanwhile, to the chat's box, it is left there.
    const at = document.activeElement;
    if (at === document.body || box.current!.contains(at)) box.current!.querySelector<HTMLElement>(what === "fix" ? "[data-card]" : "button")?.focus();
  }, [finding.skipped, finding.sent]);
  // Answered without a change, as by a refusal: nothing is waited for any more.
  useEffect(() => { if (!busy) held.current = null; }, [busy]);
  const off = !!still || busy || undefined;
  return (
    <div ref={box} data-finding={finding.id} className="sticky left-0 w-[100cqw] whitespace-normal py-2 pl-3 pr-4 font-sans">
      {finding.skipped ? (
        <Why words={still}><button type="button" aria-label={`反悔：${finding.says}`} title={finding.says} aria-disabled={off} onClick={() => press(false)}
          className={`flex h-8 w-full items-center gap-3 rounded-md px-3.5 text-left text-small text-text-secondary hover:bg-selected ${dimmed}`}>
          <span className="flex-none">不用改</span><span className="min-w-0 flex-1 truncate">{finding.says}</span><span className="flex-none">反悔</span>
        </button></Why>
      ) : (
        <div role="group" aria-label={finding.says} tabIndex={-1} data-card="" data-lit={lit || undefined} className={`rounded-lg border border-line-strong px-3.5 py-3 transition-colors motion-reduce:transition-none ${lit ? "bg-selected" : "bg-raised"}`}>
          <div className="flex items-start gap-3">
            <span className="mt-px flex-none"><Ring mark="red" /></span>
            <span className="min-w-0 flex-1 select-text wrap-anywhere">
              <span className="block text-small font-semibold">{finding.says}</span>
              {watch && finding.how !== null
                ? <button type="button" onClick={watch} className="-mx-1 mt-1 flex max-w-full items-center gap-0.5 rounded-sm px-1 text-left text-caption text-text-secondary hover:bg-selected hover:text-foreground">
                  <span className="min-w-0 wrap-anywhere">试过：{finding.how}</span><ChevronRight size={14} aria-hidden="true" className="flex-none" /></button>
                : <span className="mt-1 block text-caption text-text-secondary">{finding.how === null ? "读出来的，没试" : `试过：${finding.how}`}</span>}
              {where && <span className="block text-caption text-text-secondary">{where}</span>}
            </span>
          </div>
          <div className="ml-[18px] mt-2 flex flex-wrap items-center gap-2 pl-3">
            {/* While it is looked at again nothing is being changed. */}
            {fix && (finding.sent ? <span className="text-caption text-text-secondary">{fixing && !still ? "在改" : "让它改了"}</span>
              : !fixing && <Why words={still}><Button variant="secondary" size="compact" className={dimmed} aria-disabled={off} onClick={() => pressed("fix", fix)}>让它改</Button></Why>)}
            {/* What is being changed is waited for, not set aside (board 146). */}
            {/* Alone in its row, its words line up with the ones over it. */}
            {!(fixing && finding.sent) && <Why words={still}><Button variant="ghost" size="compact" className={!fix || fixing && !finding.sent ? `-ml-3 ${dimmed}` : dimmed} aria-disabled={off} onClick={() => press(true)}>不用改</Button></Why>}
          </div>
        </div>
      )}
    </div>
  );
}
