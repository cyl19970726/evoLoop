/**
 * A stop is said on one card, and there is one button that sets it going. It stands at the card's head while the head can be seen, and in the box,
 * where "停下" stands, when it cannot, or when no card is drawn.
 */
import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { LoaderCircle, X } from "lucide-react";
import type { Failure as Refusal } from "../../../shared/bridge";
import { useLink } from "../../data/hooks";
import { goOnWords } from "./goOn";
import type { Hold } from "./Release";
import { stepTarget, stoppedWords } from "./rows";
import { sayHint, stopCard, type Card } from "./stop";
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
  /** The Session is being let go: the mark turns. */
  busy: boolean;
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
  /** A button of this stop has said its words. */
  said: boolean;
  answer(words: string): void;
  /** The box is below: the button can stand there while the card's head is out of sight. */
  boxed: boolean;
}

/** What the card of the latest stop says. Null: there is no stop to say anything of. */
export function cardOf(hold: Hold | null, failure: Failure | null, byYou: boolean): Card | null {
  if (!failure && !hold) return null;
  const turn = failure?.turn ?? null, own = hold?.state === "words" || !!turn && !turn.failure && byYou;
  const words = turn ? stoppedWords(turn, own) : null, last = failure?.last ?? null;
  const status = last?.kind === "tool" ? last.state : null;
  return stopCard({
    state: hold?.state ?? null, reading: hold?.reading ?? "read", cause: words?.title ?? hold?.cause ?? null, service: hold?.service ?? null,
    ...hold?.pausedFor && { pausedFor: hold.pausedFor }, after: last?.kind === "tool" ? stepTarget(last) : null,
    halfDone: hold?.halfDone ?? (status === "running" || status === "interrupted" || status === "unknown" || status === "pending"),
    own, retry: words?.retry ?? true, next: words?.next ?? "",
  });
}

/**
 * The button of the latest stop. `key`: that stop's Turn, "" where there is none; what was said for it is not said twice, by this button or by the
 * other one on its card. `line`: the places of what already waits. `say` answers why the words were not taken, or null once they are kept: words
 * that were not taken leave the buttons to be pressed again.
 */
export function useGo(card: Card | null, hold: Hold | null, key: string, line: ReadonlyArray<number | null>, say: (words: string) => Promise<Refusal | null>): { go: Go | null; said: boolean; answer(words: string): void } {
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
  const does = card?.button ?? null;
  const go: Go | null = !does ? null : {
    off: typeof does === "object" ? does.off : null,
    hint: does === "release" ? hold?.plan ?? "" : sayHint(goOnWords, line),
    busy: does === "release" && !!hold?.releasing,
    pressed: does === "say" && said,
    trouble: does === "release" ? hold?.trouble ?? null : refused?.key === key ? refused.words : null,
    press: () => { if (does === "release") void hold?.release(); else if (does === "say") answer(goOnWords); },
  };
  return { go, said, answer };
}

export function GoButton({ go }: { go: Go }) {
  const why = useId();
  const dim = !!go.off || go.busy || go.pressed;
  // Not `disabled`: the keyboard still reaches it, and a reader of the screen hears why it takes no press.
  return <>
    <button type="button" aria-disabled={dim || undefined} aria-describedby={go.off ? why : undefined} title={go.off ?? go.hint} onClick={() => { if (!dim) go.press(); }}
      className="flex h-[30px] flex-none items-center gap-1.5 rounded-md bg-brand px-3 text-label font-semibold text-on-brand transition-[opacity,background-color] duration-150 hover:bg-brand-hover aria-disabled:cursor-default aria-disabled:opacity-50 aria-disabled:hover:bg-brand">
      {go.busy && <LoaderCircle size={13} aria-hidden="true" className="animate-spin motion-reduce:animate-none" />}接着做
    </button>
    {go.off && <span id={why} className="sr-only">{go.off}</span>}
  </>;
}

/** Why a press did not go through: a red cross, and the words in their own colour. */
export const GoTrouble = ({ words }: { words: string }) => <p role="alert" className="flex items-start gap-2 text-label">
  <X size={13} aria-hidden="true" className="mt-[3px] flex-none text-destructive" /><span>{words}</span>
</p>;

function Mark({ mark, title }: { mark: Card["mark"]; title: string }) {
  if (mark === "spin") return <span role={title ? undefined : "img"} aria-label={title ? undefined : "正在读"} aria-hidden={title ? true : undefined} className="flex flex-none text-muted-foreground">
    <LoaderCircle size={14} className="animate-spin motion-reduce:animate-none" />
  </span>;
  return <span aria-hidden="true" className={`size-[9px] flex-none rounded-full ${mark === "red" ? "bg-destructive" : "bg-warning"}`} />;
}

/** `watch`: the card the button belongs to, with a box below. It reports where its head is, so that the button can be there while it is out of sight. */
export function CardHead({ card, go, watch }: { card: Card; go: Go | null; watch: boolean }) {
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
  const here = go && !(watch && away) ? go : null;
  return <>
    <div ref={head} className="flex min-h-[30px] items-center gap-2.5">
      <Mark mark={card.mark} title={card.title} />
      <h3 className="min-w-0 flex-1 truncate font-semibold" title={card.title || undefined}>{card.title}</h3>
      {here && <GoButton go={here} />}
    </div>
    {here?.trouble && <GoTrouble words={here.trouble} />}
  </>;
}
