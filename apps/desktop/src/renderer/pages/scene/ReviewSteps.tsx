/**
 * How a review was gone about (canvas board 158), in place of the files and lines: what it said and did, in order, with the same parts for its steps as a
 * conversation. The one under way grows at its foot; a place it named is pressed to go to the step it was tried or read in.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@evoloop/ui";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { OwnSessionReview, OwnSessionReviewFinding, OwnSessionReviewRound, OwnSessionReviewState, OwnSessionReviewStep, OwnSessionReviewStepWhole } from "@evoloop/contracts/own-session-review";
import { clockTime, type Zone } from "../../../shared/day";
import { NotDone } from "../../shell/NotDone";
import { StepsOf, type StepActions } from "../agent/context";
import { Markdown } from "../agent/Markdown";
import { Group, StepRow } from "../agent/Steps";
import { listedFiles, type Detail, type Step } from "../agent/rows";
import "../agent/agent.css";
import { refused, useIO, type Read, type Refused } from "./io";
import type { Reviewing } from "./reviewed";
import { blocksOf, doing, passLines, passSaid, stepIn, stoppedAt, type Gathered } from "./review-steps";
import { Ring } from "./Ring";

export interface ProcessProps {
  /** All the passes, oldest first; empty from a service that does not say. */
  passes: readonly OwnSessionReviewRound[];
  /** The one shown, and which in its row it is, where that is said. */
  id: string;
  round?: number | undefined;
  choose(id: string): void;
  close(): void;
  state: OwnSessionReviewState;
  findings: readonly OwnSessionReviewFinding[];
  /** Null: not read yet. */
  items: readonly OwnSessionReviewStep[] | null;
  error: string | null;
  again(): void;
  readStep(n: number): Promise<OwnSessionReviewStepWhole | Refused>;
  zone: Zone;
  /** A place to be gone to; a new one each time it is asked for. */
  jump: { finding: string } | null;
  toCode(finding: OwnSessionReviewFinding): void;
}

/** One pass of a Session's reviews. `steps` is read by whoever puts it here, who says of the one at work what it is doing. */
export function WatchedReview({ review, pass, steps, jump, choose, close, toCode }: Pick<ProcessProps, "jump" | "choose" | "close" | "toCode"> & { review: Reviewing; pass: string; steps: Read<Gathered> }) {
  const io = useIO(), zone = io.useZone();
  const passes = review.data?.rounds ?? [];
  // The last one and the one whose places count are read with the Session's reviews, which also tells what was set aside since; another one by itself.
  const held = review.last?.id === pass ? review.last : review.done?.id === pass ? review.done : null;
  const earlier = io.useReviewRound(held ? null : pass);
  // What was read of this pass stays while it is read anew, as when a newer one takes its place: what the reader opened stays open.
  const had = useRef<{ pass: string; review: OwnSessionReview | null; items: readonly OwnSessionReviewStep[] | null }>({ pass, review: null, items: null });
  if (had.current.pass !== pass) had.current = { pass, review: null, items: null };
  had.current.review = held ?? earlier.data ?? had.current.review;
  had.current.items = steps.data?.steps ?? had.current.items;
  const now = had.current.review;
  const known = now?.state ?? passes.find(one => one.id === pass)?.state ?? "done";
  return <Process passes={passes} id={pass} round={now?.round} choose={choose} close={close} jump={jump} toCode={toCode} zone={zone} state={known} findings={now?.findings ?? []}
    // An earlier one that was not read says so: its steps with no places beside them would pass for one that found none.
    items={now ? had.current.items : null} error={steps.error ?? (now ? null : earlier.error)} again={() => { steps.again(); earlier.again(); }} readStep={n => io.reviewStep(pass, n)} />;
}

export function Process(props: ProcessProps) {
  const { passes, id, choose, close, findings, items, error, again, zone, toCode } = props;
  const [jump, setJump] = useState(props.jump);
  useEffect(() => { if (props.jump) setJump(props.jump); }, [props.jump]);
  const nth = props.round ?? passes.find(one => one.id === id)?.round;
  const label = nth ? `第 ${nth} 遍` : "";
  const press = (finding: OwnSessionReviewFinding) => { if (typeof finding.step === "number") setJump({ finding: finding.id }); else toCode(finding); };
  const picked = jump?.finding ?? null;
  return (
    <section aria-label="它怎么审的" className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-none items-center gap-2 border-b border-border px-4 py-2">
        {!!findings.length && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="secondary" size="compact" className="@min-[640px]/half:hidden">{findings.length} 处毛病<ChevronDown aria-hidden="true" /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="max-h-[320px] w-[320px] overflow-y-auto">
              {findings.map(finding => (
                <DropdownMenuItem key={finding.id} onSelect={() => press(finding)} className="items-start gap-2.5">
                  <span className="mt-px flex-none"><Ring mark="red" size={16} /></span>
                  <span className="min-w-0 flex-1"><span className="block wrap-anywhere">{finding.says}</span><span className="block text-caption text-text-secondary">{tried(finding)}</span></span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {passes.length > 1 ? <Passes passes={passes} id={id} choose={choose} label={label} zone={zone} /> : <span className="text-small font-semibold">{label}</span>}
        <Button variant="secondary" size="compact" className="ml-auto" data-shut="" onClick={close}>收起</Button>
      </div>
      <div className="flex min-h-0 flex-1">
        {!!findings.length && (
          <ul aria-label="几处毛病" className="hidden w-[248px] flex-none overflow-y-auto border-r border-border p-2 @min-[640px]/half:block">
            {findings.map(finding => (
              <li key={finding.id}>
                <button type="button" aria-current={picked === finding.id || undefined} onClick={() => press(finding)}
                  className={`flex w-full items-start gap-2.5 rounded-md px-2 py-2 text-left hover:bg-selected ${picked === finding.id ? "bg-selected" : ""}`}>
                  <span className="mt-px flex-none"><Ring mark="red" size={16} /></span>
                  <span className="min-w-0 flex-1 wrap-anywhere">
                    <span className={`block text-small ${picked === finding.id ? "font-semibold" : ""}`}>{finding.says}</span>
                    <span className="block text-caption text-text-secondary">{tried(finding)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {items ? <Steps key={id} {...props} items={items} jump={jump} />
          : <div className="min-w-0 flex-1 px-4 py-3">{error ? <NotDone className="text-small">{error}<button type="button" className="rounded-sm px-1 text-foreground hover:underline" onClick={again}>重试</button></NotDone>
            : <p role="status" className="text-small text-text-secondary">正在读</p>}</div>}
      </div>
    </section>
  );
}

const tried = (finding: OwnSessionReviewFinding) => finding.skipped ? "不用改" : finding.how === null ? "读出来的，没试" : "试出来的";

/** One line a pass, the latest first. One whose going was not kept says so and cannot be opened. */
function Passes({ passes, id, choose, label, zone }: { passes: readonly OwnSessionReviewRound[]; id: string; choose(id: string): void; label: string; zone: Zone }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button variant="ghost" size="compact" className="-ml-3 text-small font-semibold text-foreground">{label}<ChevronDown aria-hidden="true" /></Button></DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-[320px] w-[320px] overflow-y-auto">
        {passLines(passes, zone).map(row => "line" in row ? (
          <div key={`line:${row.line}`} role="separator" className="flex items-center gap-3 px-2 py-1 text-caption text-muted-foreground"><span className="h-px flex-1 bg-border" />{row.line}<span className="h-px flex-1 bg-border" /></div>
        ) : (
          <DropdownMenuItem key={row.pass.id} disabled={!row.pass.kept} aria-current={row.pass.id === id || undefined} onSelect={() => choose(row.pass.id)} className={`min-h-8 gap-3 ${row.pass.id === id ? "bg-selected" : ""}`}>
            <span className="flex-none">第 {row.pass.round} 遍</span>
            <span className="min-w-0 flex-1 truncate">{row.pass.by.name}，{passSaid(row.pass)}</span>
            <span className="flex-none text-caption tabular-nums text-text-secondary">{row.pass.kept ? clockTime(row.pass.endedAt ?? row.pass.startedAt, zone) : "过程没存"}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Within this of the foot, what is added is followed. */
const atFoot = 24;

function Steps({ items, findings, state, zone, readStep, jump, toCode }: ProcessProps & { items: readonly OwnSessionReviewStep[] }) {
  const looking = state === "waiting" || state === "looking";
  const blocks = useMemo(() => blocksOf(items, findings, zone), [items, findings, zone]);
  const stopped = stoppedAt(items, state);
  // What stands open of itself: the group at work; where it broke off, the group it broke off in. One seen at work stays open when it is done.
  const held = useRef<string | null>(null);
  const groups = blocks.filter(block => block.type === "group"), tail = blocks.filter(block => block.type !== "finding").at(-1);
  if (looking) held.current = tail?.type === "group" ? tail.key : null;
  const auto = stopped ? groups.find(group => group.steps.some(step => step.id === stopped))?.key ?? null : held.current;

  /** What the person pressed, over what stands of itself. */
  const [pressed, setPressed] = useState<ReadonlyMap<string, boolean>>(new Map());
  const isOpen = (key: string) => pressed.get(key) ?? key === auto;
  const [details, setDetails] = useState<ReadonlyMap<string, Detail>>(new Map());
  // What one was given and gave back is asked for by its number in the review.
  const numbers = useMemo(() => new Map(items.flatMap(item => { const step = stepIn(item); return step ? [[step.id, item.n] as const] : []; })), [items]);
  const numberOf = useRef(numbers);
  numberOf.current = numbers;
  /** How each step stood when it was read: one read at work is read again once it is over. */
  const readAt = useRef(new Map<string, Step["state"]>());
  const read = useCallback((step: Step) => {
    readAt.current.set(step.id, step.state);
    const put = (detail: Detail) => setDetails(before => new Map(before).set(step.id, detail));
    const failed = (message: string) => put({ state: "failed", input: null, output: null, error: null, message });
    put({ state: "loading", input: null, output: null, error: null, message: null });
    void readStep(numberOf.current.get(step.id)!).then(answer => {
      if (refused(answer)) return failed(answer.message);
      const { entry } = answer, detail = entry.kind === "tool" ? entry.detail : undefined;
      if (!detail) return failed("这一步的结果没有留下来。");
      // Of a long output the end is kept.
      const output = detail.output !== null && (entry as { truncated?: boolean }).truncated ? `…\n${detail.output}` : detail.output;
      put({ state: "ready", message: null, input: detail.input, output, error: detail.error });
    });
  }, [readStep]);
  useEffect(() => {
    for (const item of items) { const step = stepIn(item); if (step?.kind === "tool" && readAt.current.has(step.id) && readAt.current.get(step.id) !== step.state) read(step); }
  }, [items, read]);
  const autoNow = useRef(auto);
  autoNow.current = auto;
  const actions = useMemo<StepActions>(() => ({
    copy: true,
    toggle: id => setPressed(before => new Map(before).set(id, !(before.get(id) ?? id === autoNow.current))),
    readDetail: (_key, step) => { if (step.kind === "tool") read(step); },
  }), [read]);

  const box = useRef<HTMLDivElement>(null), follow = useRef(looking);
  // One opened at work stands at the foot while it does not fill the room, and stays there when it is done; one opened after begins at the top.
  const [atWork] = useState(looking);
  useLayoutEffect(() => { if (looking && follow.current) box.current!.scrollTop = box.current!.scrollHeight; }, [items, looking]);
  // One that was broken off is opened where it stands.
  useLayoutEffect(() => { if (stopped) box.current!.scrollTop = box.current!.scrollHeight; }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const scrolled = () => {
    const element = box.current!;
    follow.current = element.scrollHeight - element.scrollTop - element.clientHeight <= atFoot;
    // Read further up, what is being read does not shut under the reader when the next group begins.
    const now = autoNow.current;
    if (!follow.current && now && !pressed.has(now)) setPressed(before => before.has(now) ? before : new Map(before).set(now, true));
  };

  const [lit, setLit] = useState<string | null>(null);
  const gone = useRef<object | null>(null);
  useEffect(() => {
    if (!jump || gone.current === jump) return;
    const finding = findings.find(one => one.id === jump.finding), at = finding?.step, group = typeof at === "number" ? groups.find(one => one.numbers.includes(at)) : undefined;
    // Not among the steps yet: it is gone to once they are read.
    if (!group) return;
    gone.current = jump;
    follow.current = false;
    const step = group.steps[group.numbers.indexOf(at!)]!, files = listedFiles(step)?.length, unfolds = step.kind === "reasoning" || !!files || step.detailAvailable;
    // One with nothing to unfold is only lit: opened, it would wait for what is never asked for, with no way to shut it.
    setPressed(before => { const next = new Map(before).set(group.key, true); return unfolds ? next.set(`step:${step.id}`, true) : next; });
    if (step.kind === "tool" && !files && step.detailAvailable && !details.has(step.id)) read(step);
    setLit(step.id);
  }, [jump, blocks]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!lit) return;
    // By this box alone: scrollIntoView would move everything around it as well.
    const list = box.current!, row = list.querySelector(`[data-step="${CSS.escape(lit)}"]`);
    if (row) list.scrollTo({ top: list.scrollTop + row.getBoundingClientRect().top - list.getBoundingClientRect().top - list.clientHeight / 3, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    const later = setTimeout(() => setLit(null), 600);
    return () => clearTimeout(later);
  }, [lit]);

  return (
    <StepsOf.Provider value={actions}>
      <div ref={box} onScroll={scrolled} tabIndex={-1} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto px-4 py-3">
        <div className={`flex-none ${atWork ? "mt-auto" : ""}`}>
        {!blocks.length && <p role="status" className="text-small text-text-secondary">{looking ? "还没有做什么" : "没有记下步骤"}</p>}
        {blocks.map(block => {
          if (block.type === "said") return <div key={block.key} className="select-text py-2 text-small leading-6"><Markdown source={block.body} /></div>;
          if (block.type === "line") return <div key={block.key} className="flex items-center gap-3 py-2 text-caption text-muted-foreground"><span className="h-px flex-1 bg-border" />{block.words}<span className="h-px flex-1 bg-border" /></div>;
          if (block.type === "finding") return <Place key={block.key} finding={block.finding} toCode={toCode} />;
          const open = isOpen(block.key), running = looking && block.steps.some(step => step.state === "running");
          return (
            <div key={block.key}>
              <Group row={{ id: block.key, steps: block.steps, running, cut: stopped, open }} title={running ? doing(items.filter(item => block.numbers.includes(item.n))) ?? undefined : undefined} />
              {open && block.steps.map((step, index) => (
                <div key={step.id} data-step={step.id} data-lit={lit === step.id || undefined} className={`rounded-md transition-colors motion-reduce:transition-none ${lit === step.id ? "bg-selected" : ""}`}>
                  <StepRow note={stopped === step.id ? "停在这" : undefined}
                    row={{ id: `step:${step.id}`, sessionKey: "", step, open: pressed.get(`step:${step.id}`) ?? false, detail: details.get(step.id) ?? null, last: index === block.steps.length - 1, live: looking && step.state === "running" }} />
                </div>
              ))}
            </div>
          );
        })}
        </div>
      </div>
    </StepsOf.Provider>
  );
}

/** A place, under the steps it was tried or read in. */
function Place({ finding, toCode }: { finding: OwnSessionReviewFinding; toCode(finding: OwnSessionReviewFinding): void }) {
  return (
    <div role="group" aria-label={finding.says} className="my-2 flex items-center gap-3 rounded-lg border border-line-strong bg-raised px-3.5 py-2.5">
      <Ring mark="red" size={16} />
      <span className="min-w-0 flex-1 select-text wrap-anywhere">
        <span className="block text-small font-semibold">{finding.says}</span>
        {(finding.how === null || finding.skipped) && <span className="block text-caption text-text-secondary">{tried(finding)}</span>}
      </span>
      {finding.file && <button type="button" onClick={() => toCode(finding)} className="flex flex-none items-center gap-0.5 rounded-sm px-1 text-caption text-text-secondary hover:bg-selected hover:text-foreground">
        看代码<ChevronRight size={16} aria-hidden="true" /></button>}
    </div>
  );
}
