/**
 * Who answers in a session of one's own, to be pressed (canvas board 103): another model of the same company, or another step, from the next Turn
 * on. The box says the new one only once the service has answered. Where nothing can be changed it is said as it always was. Another company takes a
 * new Session that goes on from this one.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, Clock3, LoaderCircle, SquarePen } from "lucide-react";
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@evoloop/ui";
import { ownSessionOldModelSpent, type OwnSession } from "@evoloop/contracts/own-sessions";
import { ask, useResource, useSpace } from "../../data/hooks";
import { EngineMark, HowHard } from "../agent/Answering";
import { useBackToBox } from "../agent/backToBox";
import { Depth, depthOf, Models } from "../agent/ModelMenu";
import { useFloating } from "../scene/cover";
import { effortSaid, engineNames, type Engine } from "../agent/who";
import { useAskForDepths } from "./depths";
import { useCarry } from "./useCarry";

/** What the last asking came to, and how things stood when it was said: it is said while they still stand so. */
interface Came { role: "alert" | "status"; words: string; of: string }
/** Who answers a session, now and from its next Turn on. */
const stands = (session: OwnSession) => JSON.stringify([session.model.model, session.effort ?? null, session.next?.model.model ?? null, session.next?.effort ?? null]);

export function WhoAnswers({ session: listed, instead, plain, words, onOpen }: { session: OwnSession; /** Another company answers for now. */ instead: string | null; plain: ReactNode;
  /** The first words of a Session that goes on from this one, and the way into it. */ words: () => string; onOpen: (id: string) => void }) {
  const { id: spaceId } = useSpace(), models = useResource("ownOptions").data?.models;
  // The service's answer to the last change, until the list says the same or more.
  const [answered, setAnswered] = useState<OwnSession | null>(null);
  const session = answered && answered.version > listed.version ? answered : listed;
  const [came, setCame] = useState<Came | null>(null), [asking, setAsking] = useState(false);
  const unanswered = useRef<{ what: string; operationId: string } | null>(null), root = useRef<HTMLDivElement>(null);
  const box = useMemo(() => ({ get current() { return root.current?.closest("form")?.querySelector<HTMLTextAreaElement>("textarea[data-composer]") ?? null; } }), []);
  const back = useBackToBox(box);
  // In a narrow window the preview is right above the box: its page steps aside for the menu.
  const [open, setOpen] = useFloating();

  // What the next Turn gets; with nothing waiting, what answers now.
  const wanted = session.next ? { model: session.next.model, effort: session.next.effort } : { model: session.model, effort: session.effort ?? null };
  const same = models?.filter(item => item.runtime === session.model.runtime) ?? [];
  const used = same.find(item => item.model === wanted.model.model) ?? null, depth = depthOf(used, wanted.effort);
  // Only where a step could be changed here at all: an older service says none of a session.
  useAskForDepths(session.effort !== undefined && session.state === "open" && !!used && used.efforts === undefined);
  // Another company is another Session: it goes on from this one, on the model the project gives first. With no code there is nothing to go on with.
  const others = session.repository ? models?.filter(item => item.runtime !== session.model.runtime) ?? [] : [];
  const elsewhere = others.find(item => item.default) ?? others[0] ?? null;
  const carry = useCarry(session, words, onOpen);
  // Never set reads as the model's own step, where that is known.
  const shown = wanted.effort ?? depth.effort;
  // A refusal is of things as they were: a session moves for other reasons too, and that takes nothing back.
  const said = came && came.of === stands(session) ? came : session.modelProblem ? { role: "alert" as const, words: session.modelProblem } : null;
  // An older service says no `effort` of a session: it can change neither. What can be pressed and what is said are apart: a change that waits, or
  // did not come about, is said also where there is nothing left to pick.
  const changeable = session.effort !== undefined && session.state === "open" && (same.some(item => item.model !== wanted.model.model) || depth.efforts.length > 1 || !!elsewhere);
  // The engine has the model before sum up what was said first, and its quota is spent: a new Session on the one picked needs nothing of it.
  const spent = session.state === "open" && session.repository && session.modelRefused?.code === ownSessionOldModelSpent ? session.modelRefused : null;
  // Nothing left to press while the menu is up: it goes with its button, and the page it keeps aside comes back.
  useEffect(() => { if (open && !changeable) setOpen(false); }, [open, changeable, setOpen]);
  if (!changeable && !session.next && !said) return plain;

  const change = async (model: string, effort: string | null) => {
    if (asking) return;
    setAsking(true); setCame(null); back.chosen();
    // The same change pressed again after no answer goes under the same number, and is done once.
    const what = `${session.version}:${model}:${effort}`, operationId = unanswered.current?.what === what ? unanswered.current.operationId : crypto.randomUUID();
    unanswered.current = { what, operationId };
    const reply = await ask("own.model", { spaceId, id: session.id, operationId, expectedVersion: session.version, model, effort });
    setAsking(false);
    if (!reply.ok && reply.error.code === "UNREACHABLE") return setCame({ role: "alert", words: "没收到回话。再选一次。", of: stands(session) });
    unanswered.current = null;
    if (!reply.ok) return setCame({ role: "alert", words: reply.error.message, of: stands(session) });
    const { session: now, effortInstead } = reply.value;
    setAnswered(now);
    if (effortInstead) setCame({ role: "status", words: `${(now.next?.model ?? now.model).name}没有“${effortSaid(effortInstead.asked).word}”这一档，用“${effortSaid(effortInstead.used).word}”`, of: stands(now) });
  };
  const goOn = async (to: Parameters<typeof carry>[0], effort: string | null) => {
    if (asking) return;
    setAsking(true); setCame({ role: "status", words: "正在带着要点新开一个…", of: stands(session) });
    const why = await carry(to, effort);
    setAsking(false); setCame(why ? { role: "alert", words: why, of: stands(session) } : null);
  };
  // Pressed, or with a change that waits, it is longer than the plain words: in one line the name gives way first, and what still does not fit goes under.
  const long = changeable || !!session.next, name = long ? "min-w-[3em] max-w-max flex-[1_1_3em] truncate" : "min-w-[3em] truncate";
  // What the line needs for all of it to stand in one row. A box too narrow to hold that beside the buttons gives it a line of its own, on top.
  const room = !long ? "min-w-[150px]" : `@max-[24rem]:order-first @max-[24rem]:basis-full ${session.next ? "min-w-[min(100%,19rem)]" : "min-w-[min(100%,15rem)]"}`;
  // Who stands in does so for the model answering now: once another is waited for, that one is named.
  const written = <>
    <EngineMark engine={session.model.runtime} />
    {instead && !session.next ? <span title={`原来用 ${session.model.name}`} className={name}>临时用 {instead}</span> : <span title={wanted.model.name} className={name}>{wanted.model.name}</span>}
    <HowHard effort={shown} />
    {session.next && <span className="flex flex-none items-center gap-1 text-text-secondary"><Clock3 size={12} aria-hidden="true" />下一轮起</span>}
  </>;
  return (
    <>
      {said && <p role={said.role} className="order-first w-full text-label">{said.words}</p>}
      {spent && <Button variant="secondary" size="compact" className="order-first" disabled={asking} onClick={() => void goOn(spent.model, spent.effort)}>带着要点新开一个</Button>}
      <div ref={root} role="group" aria-label="谁在答" className={`flex flex-1 basis-0 items-center justify-end gap-2 text-label ${long && !changeable ? "flex-wrap " : ""}${room}`}>
        {!changeable ? written : <DropdownMenu open={open} onOpenChange={setOpen}>
          <DropdownMenuTrigger asChild>
            <button type="button" disabled={asking} className="flex min-h-[30px] min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-line-strong px-2 py-[3px] text-left hover:bg-selected disabled:cursor-default">
              {written}
              {asking ? <LoaderCircle size={12} aria-hidden="true" className="flex-none animate-spin motion-reduce:animate-none" /> : <ChevronDown size={12} aria-hidden="true" className="flex-none" />}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-h-[min(460px,var(--radix-dropdown-menu-content-available-height))] w-[304px] overflow-y-auto" onCloseAutoFocus={back.onCloseAutoFocus}>
            <Models models={same} chosen={wanted.model.model} onSelect={model => { if (model !== wanted.model.model) void change(model, wanted.effort); }} />
            <Depth efforts={depth.efforts} chosen={shown} onSelect={effort => { if (effort !== shown) void change(wanted.model.model, effort); }} />
            {elsewhere && <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="whitespace-normal">换到 {engineNames[elsewhere.runtime as Engine]} 要新开一个会话</DropdownMenuLabel>
              <DropdownMenuItem onSelect={() => { back.chosen(); void goOn(elsewhere, null); }}><span className="flex w-4 flex-none justify-center"><SquarePen size={13} aria-hidden="true" /></span><span className="min-w-0 flex-1 truncate">带着要点新开一个</span></DropdownMenuItem>
            </>}
          </DropdownMenuContent>
        </DropdownMenu>}
      </div>
    </>
  );
}
