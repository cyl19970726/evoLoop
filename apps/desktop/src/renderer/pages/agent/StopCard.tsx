/**
 * A stop is said on one card, and there is one button that sets it going. It stands at the card's head while the head can be seen, and in the box,
 * where "停下" stands, when it cannot, or when no card is drawn.
 */
import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Check, LoaderCircle } from "lucide-react";
import type { Failure as Refusal } from "../../../shared/bridge";
import { useLink } from "../../data/hooks";
import { NotDone } from "../../shell/NotDone";
import { Buddy } from "./Buddy";
import { anotherWayWords, goOnWords } from "./goOn";
import { unheard, type Hold } from "./Release";
import { stoppedWords } from "./rows";
import { sayHint, stopCard, type Card, type Facts } from "./stop";
import type { StopLine } from "./stopLines";
import type { Failure } from "./stoppedWork";
import { refusalWords } from "./words";

/** Where the card's head is: not drawn at all, just drawn, in sight, or out of it. */
export type Sight = "none" | "drawn" | "seen" | "away";
export const CardSight = createContext<(sight: Sight) => void>(() => undefined);

/** What the button does, the same wherever it stands. */
export interface Go {
  /** Why it cannot be pressed; null when it can. */
  off: string | null;
  /** What pressing it does, said on hover. */
  hint: string;
  /** The Session is being let go. */
  busy: boolean;
  /** By this button: the mark turns. */
  turns: boolean;
  /** What it says has been said. */
  pressed: boolean;
  /** Why the last press did not go through. */
  trouble: string | null;
  press(): void;
}

/** What the card of the latest stop is given. */
export interface Latest {
  /** Null: nothing holds the Session. */
  hold: Hold | null;
  card: Card;
  go: Go | null;
  /** The other button of the card, to have it done another way: there wherever the first one can be pressed. */
  another: Pick<Go, "busy" | "turns" | "pressed" | "press"> | null;
  /** The box is below: the button can stand there while the card's head is out of sight. */
  boxed: boolean;
}

/** What the card of the latest stop says. Null: there is no stop to say anything of. `again`: when the service sends the same words again, in words. The rest is as in `Facts`. */
export function cardOf(hold: Hold | null, failure: Failure | null, byYou: boolean, asked = false, again = "", { elsewhere = null, letGo = false }: Partial<Pick<Facts, "elsewhere" | "letGo">> = {}): Card | null {
  if (!failure && !hold) return null;
  const turn = failure?.turn ?? null, own = hold?.state === "words" || !!turn && !turn.failure && byYou;
  const words = turn ? stoppedWords(turn, own, asked) : null;
  return stopCard({
    state: hold?.state ?? null, reading: hold?.reading ?? "read", cause: words?.title ?? hold?.cause ?? null, service: hold?.service ?? null,
    ...hold?.pausedFor && { pausedFor: hold.pausedFor },
    own, retry: words?.retry ?? true, next: words?.next ?? "", returns: hold?.returns ?? false, elsewhere, letGo, tries: failure?.tries ?? null, again: failure?.again ? again : null,
  });
}

/**
 * The button of the latest stop. `key`: that stop's Turn, "" where there is none; what was said for it is not said twice, by this button or by the
 * other one on its card. `line`: the places of what already waits. `say` answers why the words were not taken, or null once they are kept: words
 * that were not taken leave the buttons to be pressed again. Where it takes a release, both ask for that first, and what the button says goes out only
 * once it is let go (goOn.ts).
 */
export function useGo(card: Card | null, hold: Hold | null, key: string, line: ReadonlyArray<number | null>, say: (words: string) => Promise<Refusal | null>): Pick<Latest, "go" | "another"> {
  const [answered, setAnswered] = useState<string | null>(null);
  const [refused, setRefused] = useState<{ key: string; offline: boolean; words: string } | null>(null);
  // Said of a stop that has no Turn to name it by: forgotten once nothing holds.
  if (!hold) { if (answered === "") setAnswered(null); if (refused?.key === "") setRefused(null); }
  // "Cannot reach the service" is not true any more once it is reached again.
  const link = useLink().state;
  useEffect(() => { if (link === "online") setRefused(now => now?.offline ? null : now); }, [link]);
  const said = answered === key;
  const answer = (words: string) => {
    if (said) return;
    setAnswered(key);
    setRefused(null);
    void say(words).then(why => {
      if (!why) return;
      setAnswered(now => now === key ? null : now);
      const offline = why.code === "OFFLINE";
      setRefused({ key, offline, words: offline ? "连不上服务，没发出去。" : refusalWords(why, "没发出去。") });
    });
  };
  // Which of the two asked for the release that is on its way.
  const [other, setOther] = useState(false);
  const does = card?.button ?? null, busy = does === "release" && !!hold?.releasing, pressed = does === "say" && said;
  const press = (words: string) => { if (does === "release") { setOther(words === anotherWayWords); void hold?.release(words); } else if (does === "say") answer(words); };
  const go: Go | null = !does ? null : {
    off: typeof does === "object" ? does.off : null,
    hint: does === "release" ? hold?.plan ?? "" : sayHint(goOnWords, line),
    busy, turns: busy && !other, pressed,
    trouble: does === "release" ? hold?.trouble ?? null : refused?.key === key ? refused.words : null,
    press: () => press(goOnWords),
  };
  return { go, another: does === "release" || does === "say" ? { busy, turns: busy && other, pressed, press: () => press(anotherWayWords) } : null };
}

export function GoButton({ go }: { go: Go }) {
  const why = useId();
  const dim = !!go.off || go.busy || go.pressed;
  // Not `disabled`: the keyboard still reaches it, and a reader of the screen hears why it takes no press.
  return <>
    <button type="button" aria-disabled={dim || undefined} aria-describedby={go.off ? why : undefined} title={go.off ?? go.hint} onClick={() => { if (!dim) go.press(); }}
      className="flex h-[30px] flex-none items-center gap-1.5 rounded-md bg-brand px-3 text-label font-semibold text-on-brand transition-[opacity,background-color] duration-150 hover:bg-brand-hover aria-disabled:cursor-default aria-disabled:opacity-50 aria-disabled:hover:bg-brand">
      {go.turns && <LoaderCircle size={13} aria-hidden="true" className="animate-spin motion-reduce:animate-none" />}接着做
    </button>
    {go.off && <span id={why} className="sr-only">{go.off}</span>}
  </>;
}

/** Their own stop: nothing went wrong, it rests. Any other is a stop. */
function Mark({ mark, title, now, still }: { mark: Card["mark"]; title: string; now: boolean; still: boolean }) {
  if (mark === "spin") return <span role={title ? undefined : "img"} aria-label={title ? undefined : "正在读"} aria-hidden={title ? true : undefined} className="flex flex-none text-muted-foreground">
    <LoaderCircle size={14} className="animate-spin motion-reduce:animate-none" />
  </span>;
  if (now) return <Buddy mood={mark === "amber" ? "rest" : "stop"} size={52} still={still} />;
  return <span aria-hidden="true" className={`size-[9px] flex-none rounded-full ${mark === "red" ? "bg-destructive" : "bg-warning"}`} />;
}

/** `now`: it is stopped at this card; an older one is history, and has a dot. `still`: it stopped before anybody looked. `told`: its line is read out as it comes. `watch`: the card the button belongs to, with a box below. It reports where its head is, so that the button can be there while it is out of sight. */
export function CardHead({ card, go, watch, now, still = false, told = false }: { card: Card; go: Go | null; watch: boolean; now: boolean; still?: boolean; told?: boolean }) {
  const report = useContext(CardSight), head = useRef<HTMLDivElement>(null);
  const [away, setAway] = useState(false);
  useLayoutEffect(() => {
    if (!watch) return;
    report("drawn");
    // The head, not the whole card: a card taller than two screens is never half in sight. Not the button: it is not there once it has gone.
    const observer = new IntersectionObserver(entries => {
      const out = entries.at(-1)!.intersectionRatio < 0.5;
      setAway(out);
      report(out ? "away" : "seen");
    }, { threshold: [0, 0.5] });
    observer.observe(head.current!);
    return () => { observer.disconnect(); setAway(false); report("none"); };
  }, [watch, report]);
  const here = go && !(watch && away) ? go : null, large = now && card.mark !== "spin";
  return <>
    <div ref={head} className={`flex items-center ${large ? "gap-3.5" : "min-h-[30px] gap-2.5"}`}>
      <Mark mark={card.mark} title={card.title} now={now} still={still} />
      <div className="min-w-0 flex-1">
        <h3 className={`truncate font-semibold ${large ? "text-[17px] leading-[26px]" : ""}`} title={card.title || undefined}>{card.title}</h3>
        {now && card.line && <p role={told ? "status" : undefined} className="text-small leading-[22px]">{card.line}</p>}
      </div>
      {here && <GoButton go={here} />}
    </div>
    {here?.trouble && <NotDone unknown={here.trouble === unheard} className="text-label">{here.trouble}</NotDone>}
  </>;
}

const marks: Record<StopLine["state"], string> = { done: "做完了", here: "停在这里", left: "还没做" };

/** What was done, where it stopped, and what is left. */
export function StopList({ lines }: { lines: readonly StopLine[] }) {
  if (!lines.length) return null;
  return <ol aria-label="做到哪了" className="overflow-hidden rounded-md border border-border bg-card">
    {lines.map(({ state, words, at }, index) => <li key={index} className={`flex gap-2.5 border-t border-border px-3 py-2 first:border-t-0 ${state === "here" ? "bg-selected" : ""}`}>
      <span role="img" aria-label={marks[state]} className={`flex w-[18px] flex-none items-center justify-center ${words ? "h-6" : "h-[22px]"}`}>
        {state === "done" ? <Check size={16} className="text-(--role-green)" />
          : state === "here" ? <span className="flex size-3.5 items-center justify-center rounded-full border-2 border-warning"><span className="size-1.5 rounded-[2px] bg-warning" /></span>
          : <span className="size-3 rounded-full border-[1.5px] border-muted-foreground" />}
      </span>
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        {words && <p title={words} className={`line-clamp-2 text-[15px] leading-6 ${state === "here" ? "font-semibold" : state === "done" ? "text-text-secondary" : ""}`}>{words}</p>}
        {at && <p className="text-small leading-[22px] text-warning">{at.before}{at.file && <> <span className="font-mono text-label">{at.file}</span></>}{at.after}</p>}
      </div>
    </li>)}
  </ol>;
}
