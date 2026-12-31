/**
 * The terminal's list of what the agent ran and what it serves (board 148): what is running, the checks, the other commands. The same thing run
 * again is one line, the latest run; the earlier ones are chosen over the output.
 */
import { useEffect, useId, useState, type ReactNode } from "react";
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@evoloop/ui";
import { ChevronDown, X } from "lucide-react";
import type { SceneCommand, SceneService } from "@evoloop/contracts/scene";
import { clockTime, type Zone } from "../../../shared/day";
import { apart, foundNothing, namedCommand, wordsOf, type Named, type Words } from "./command-name";
import { Ring } from "./Ring";

export interface Group extends Named { runs: SceneCommand[] /* the earliest first */ }

/** Newest first, by when each was last run. */
export function grouped(commands: readonly SceneCommand[]): Group[] {
  const by = new Map<string, Group>();
  for (const command of commands) {
    // One of which only the start is known is no other one's run again.
    const named = namedCommand(wordsOf(command)), key = named.cut ? command.entryId : named.key, runs = by.get(key)?.runs ?? [];
    // Taken out and put back: the map's order is that of the latest runs.
    by.delete(key);
    by.set(key, { ...named, key, runs: [...runs, command] });
  }
  return apart([...by.values()].reverse());
}

/** `none`: it looked and there was nothing of it, which is no failure. */
type Outcome = "running" | "unknown" | "failed" | "passed" | "none";
/** One with a check in it is told by how the check came out, read deeper than the line's own exit code: `npm test | tail` ends as `tail` does. */
function outcome(run: SceneCommand): Outcome {
  if (run.state === "running") return "running";
  if (run.unsure || run.state === "completed" && run.check === null) return "unknown";
  if (run.check === undefined && foundNothing(wordsOf(run), run.exitCode)) return "none";
  return run.check === false || run.state === "failed" || run.exitCode ? "failed" : "passed";
}

function lasted(from: string | null, to: string | number | null): string {
  if (!from || to === null) return "";
  const seconds = Math.max(0, Math.round(((typeof to === "number" ? to : Date.parse(to)) - Date.parse(from)) / 1000)), minutes = Math.floor(seconds / 60);
  return seconds < 60 ? `${seconds} 秒` : minutes < 10 && seconds % 60 ? `${minutes} 分 ${seconds % 60} 秒` : minutes < 60 ? `${minutes} 分钟` : `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`;
}

/** What is said of a run under its name, or beside its number. */
function result(run: SceneCommand, now: number): string {
  const how = outcome(run), took = how === "running" ? lasted(run.startedAt, now) : lasted(run.startedAt, run.endedAt);
  if (how === "running") return took || "在跑";
  if (how === "unknown") return "结果未确认";
  if (how === "none") return "没找到";
  return `${how === "passed" ? "过了" : "没过"}${took ? `，${took}` : ""}`;
}

/** The time as it is while something on screen is counting. */
function useNow(counting: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!counting) return;
    setNow(Date.now());
    const timer = setInterval(() => { if (!document.hidden) setNow(Date.now()); }, 1000);
    return () => clearInterval(timer);
  }, [counting]);
  return now;
}

const Dot = ({ tone }: { tone: string }) => <span className={`size-2 rounded-full ${tone}`} />;
const hollow = <Dot tone="border-[1.5px] border-idle" />;
/** A check has its ring; of another command only that it did not come off, or that this is not known. */
function Mark({ run, check }: { run: SceneCommand; check: boolean }) {
  const how = outcome(run);
  const sign: ReactNode = how === "running" ? <Dot tone="bg-running" /> : how === "unknown" ? hollow
    : check ? <Ring mark={how === "passed" ? "done" : "red"} size={16} /> : how === "failed" ? <X size={16} className="text-muted-foreground" /> : null;
  return <span aria-hidden="true" className="flex size-4 flex-none items-center justify-center">{sign}</span>;
}

const row = (on: boolean) => `flex w-full items-center gap-2 rounded-md px-2 text-left ${on ? "bg-selected" : "hover:bg-selected"}`;
const clock = (text: string) => <span className="flex-none text-label tabular-nums text-muted-foreground">{text}</span>;
/** Beside a name in the list: where the list is narrow the name has the room, and the time is in the run's own number above the output. */
const beside = (text: string) => <span className="flex-none text-label tabular-nums text-muted-foreground @max-[560px]:hidden">{text}</span>;

/** `aside`: said after the note, greyer than it where it is red. */
function Big({ on, sign, name, mono, note, aside, red, time, onClick }: { on: boolean; sign: ReactNode; name: string; mono?: boolean; note: string; aside?: string | null; red?: boolean; time: string; onClick(): void }) {
  return (
    <button type="button" aria-pressed={on} title={name} onClick={onClick} className={`${row(on)} h-12 flex-none`}>
      {sign}
      <span className="min-w-0 flex-1">
        <span className={`block truncate ${mono ? "font-mono text-caption" : "text-small"} ${on ? "font-semibold" : ""}`}>{name}</span>
        {/* With something said after it, the note stays whole and that is what is cut. */}
        {aside ? <span title={`${note}，${aside}`} className="flex min-w-0 text-label"><span className={`flex-none ${red ? "text-destructive" : "text-text-secondary"}`}>{note}</span><span className="min-w-0 truncate text-text-secondary">，{aside}</span></span>
          : <span className={`block truncate text-label ${red ? "text-destructive" : "text-text-secondary"}`}>{note}</span>}
      </span>
      {beside(time)}
    </button>
  );
}

const Section = ({ name, children }: { name: string; children: ReactNode }) => (
  <div role="group" aria-label={name} className="flex flex-col">
    <h3 className="px-2 pb-1 pt-3 text-label text-text-secondary">{name}</h3>
    {children}
  </div>
);

/** How many of the commands without a check are shown before the rest are asked for. */
const few = 5;

export function CommandList({ groups, services, chosen, zone, choose, open, old }: { groups: Group[]; services: readonly SceneService[]; chosen: string | undefined; zone: Zone
  /** The run the old code was tried against, and what is said of it. */
  old: { entryId: string; words: string } | null
  choose(key: string): void; open(port: number): void }) {
  const [all, setAll] = useState(false);
  const last = (group: Group) => group.runs.at(-1)!;
  const running = groups.filter(group => last(group).state === "running");
  const checks = groups.filter(group => last(group).state !== "running" && last(group).check !== undefined);
  const others = groups.filter(group => last(group).state !== "running" && last(group).check === undefined);
  // The one looked at does not go out of sight for what came after it.
  const listed = all ? others : others.filter((group, at) => at < few || group.key === chosen);
  const now = useNow(running.length > 0 || services.length > 0);
  const big = (group: Group) => {
    const run = last(group), how = outcome(run);
    return <Big key={group.key} on={chosen === group.key} name={group.name} mono={group.mono} sign={<Mark run={run} check />} note={old?.entryId === run.entryId ? "没过" : result(run, now)} aside={old?.entryId === run.entryId ? old.words : null} red={how === "failed"}
      time={clockTime(run.startedAt ?? "", run.startedAt ? zone : null)} onClick={() => choose(group.key)} />;
  };
  return (
    <>
      {(running.length > 0 || services.length > 0) && <Section name="在跑">
        {running.map(big)}
        {services.map(service => <Big key={`${service.pid}:${service.port}`} on={false} name={service.name} sign={<span aria-hidden="true" className="flex size-4 flex-none items-center justify-center"><Dot tone="bg-running" /></span>}
          note={`端口 ${service.port}，${lasted(service.since, now)}`} time={clockTime(service.since, zone)} onClick={() => open(service.port)} />)}
      </Section>}
      {checks.length > 0 && <Section name="检查">{checks.map(big)}</Section>}
      {others.length > 0 && <Section name="别的命令">
        {listed.map(group => {
          const run = last(group), how = outcome(run), said = how === "failed" ? "没成" : how === "unknown" ? "结果未确认" : how === "none" ? "没找到" : "";
          return (
            <button key={group.key} type="button" aria-pressed={chosen === group.key} title={group.name} onClick={() => choose(group.key)} className={`${row(chosen === group.key)} h-8 flex-none`}>
              <Mark run={run} check={false} />
              <span className={`min-w-0 flex-1 truncate ${group.mono ? "font-mono text-caption" : "text-small"} ${chosen === group.key ? "font-semibold" : "text-text-secondary"}`}>{group.name}</span>
              {said && <span className="flex-none text-label text-muted-foreground">{said}</span>}
              {beside(clockTime(run.startedAt ?? "", run.startedAt ? zone : null))}
            </button>
          );
        })}
        {others.length > listed.length && <button type="button" onClick={() => setAll(true)} className={`${row(false)} h-8 flex-none text-small text-text-secondary`}>
          <span className="size-4 flex-none" />还有 {others.length - listed.length} 条<ChevronDown size={16} aria-hidden="true" /></button>}
      </Section>}
    </>
  );
}

/** Which run of the same thing is looked at. */
export function Runs({ group, run, zone, choose }: { group: Group; run: SceneCommand; zone: Zone; choose(entry: string): void }) {
  const [open, setOpen] = useState(false);
  const now = useNow(open && group.runs.at(-1)!.state === "running");
  if (group.runs.length < 2) return null;
  const check = group.runs.some(each => each.check !== undefined), number = group.runs.findIndex(each => each.entryId === run.entryId) + 1;
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="compact" className="flex-none font-normal">第 {number} 遍<ChevronDown aria-hidden="true" /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-80 w-[296px] overflow-y-auto">
        {group.runs.map((each, at) => ({ each, at })).reverse().map(({ each, at }) => (
          <DropdownMenuItem key={each.entryId} onSelect={() => choose(each.entryId)} className={each.entryId === run.entryId ? "bg-selected" : ""}>
            <Mark run={each} check={check} />
            <span className="flex-none">第 {at + 1} 遍</span>
            <span className={`min-w-0 flex-1 truncate text-label ${outcome(each) === "failed" ? "text-destructive" : "text-muted-foreground"}`}>{result(each, now)}</span>
            {clock(clockTime(each.startedAt ?? "", each.startedAt ? zone : null))}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The tests that failed here and on the old code too, the first of them shown before the rest are asked for. */
export function OldToo({ words, names, count }: { words: string; names: readonly string[]; count: number }) {
  const [all, setAll] = useState(false);
  const listed = all ? names : names.slice(0, few);
  return (
    <div className="max-h-40 flex-none overflow-y-auto border-b border-border px-4 py-1.5 text-label text-text-secondary">
      <p>{words}</p>
      <ul aria-label="旧代码上也没过的">{listed.map((name, at) => <li key={at} title={name} className="truncate font-mono">{name}</li>)}</ul>
      {names.length > listed.length && <button type="button" onClick={() => setAll(true)} className="flex min-h-8 items-center gap-1 rounded-sm hover:text-foreground">
        还有 {names.length - listed.length} 条<ChevronDown size={16} aria-hidden="true" /></button>}
      {count > names.length && listed.length === names.length && <p>另有 {count - names.length} 条没列出来</p>}
    </div>
  );
}

/** The words as typed: one line, the whole of it on a press. Words marked in it are only marked. */
export function Typed({ words: { text, cut } }: { words: Words }) {
  const [whole, setWhole] = useState(false), words = useId();
  return (
    <button type="button" aria-expanded={whole} aria-label={whole ? "只看一行原话" : "看全原话"} aria-describedby={words} onClick={() => { if (!window.getSelection()?.toString()) setWhole(!whole); }}
      className="flex w-full flex-none items-start gap-2 border-b border-border px-4 py-1.5 text-left text-text-secondary hover:text-foreground">
      <span id={words} className={`min-w-0 flex-1 select-text font-mono text-caption leading-6 ${whole ? "max-h-40 overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere]" : "truncate"}`}>{text}{cut ? "…" : ""}</span>
      <span className="flex h-6 flex-none items-center"><ChevronDown size={16} aria-hidden="true" className={whole ? "rotate-180" : ""} /></span>
    </button>
  );
}
