/**
 * Who answers in a session of one's own, to be pressed (canvas board 103): another model of the same company, or another step, from the next Turn
 * on. The box says the new one only once the service has answered. Where nothing can be changed it is said as it always was.
 */
import { useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, Clock3, LoaderCircle } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@evoloop/ui";
import type { OwnSession } from "@evoloop/contracts/own-sessions";
import { ask, useResource, useSpace } from "../../data/hooks";
import { EngineMark, HowHard } from "../agent/Answering";
import { useBackToBox } from "../agent/backToBox";
import { Depth, depthOf, Models } from "../agent/ModelMenu";
import { effortSaid } from "../agent/who";

/** What the last asking came to: `at`, the version of the session it was said of. */
interface Came { role: "alert" | "status"; words: string; at: number }

export function WhoAnswers({ session: listed, instead, plain }: { session: OwnSession; /** Another company answers for now. */ instead: string | null; plain: ReactNode }) {
  const { id: spaceId } = useSpace(), models = useResource("ownOptions").data?.models;
  // The service's answer to the last change, until the list says the same or more.
  const [answered, setAnswered] = useState<OwnSession | null>(null);
  const session = answered && answered.version > listed.version ? answered : listed;
  const [came, setCame] = useState<Came | null>(null), [asking, setAsking] = useState(false);
  const unanswered = useRef<{ what: string; operationId: string } | null>(null), root = useRef<HTMLDivElement>(null);
  const box = useMemo(() => ({ get current() { return root.current?.closest("form")?.querySelector<HTMLTextAreaElement>("textarea[data-composer]") ?? null; } }), []);
  const back = useBackToBox(box);

  // What the next Turn gets; with nothing waiting, what answers now.
  const wanted = session.next ? { model: session.next.model, effort: session.next.effort } : { model: session.model, effort: session.effort ?? null };
  const same = models?.filter(item => item.runtime === session.model.runtime) ?? [];
  const depth = depthOf(same.find(item => item.model === wanted.model.model) ?? null, wanted.effort);
  // Never set reads as the model's own step, where that is known.
  const shown = wanted.effort ?? depth.effort;
  // An older service says no `effort` of a session: it can change neither.
  const changeable = session.effort !== undefined && session.state === "open" && (same.some(item => item.model !== wanted.model.model) || depth.efforts.length > 1);
  if (!changeable) return plain;

  const change = async (model: string, effort: string | null) => {
    if (asking) return;
    setAsking(true); setCame(null); back.chosen();
    // The same change pressed again after no answer goes under the same number, and is done once.
    const what = `${session.version}:${model}:${effort}`, operationId = unanswered.current?.what === what ? unanswered.current.operationId : crypto.randomUUID();
    unanswered.current = { what, operationId };
    const reply = await ask("own.model", { spaceId, id: session.id, operationId, expectedVersion: session.version, model, effort });
    setAsking(false);
    if (!reply.ok && reply.error.code === "UNREACHABLE") return setCame({ role: "alert", words: "没收到回话。再选一次。", at: listed.version });
    unanswered.current = null;
    if (!reply.ok) return setCame({ role: "alert", words: reply.error.message, at: listed.version });
    const { session: now, effortInstead } = reply.value;
    setAnswered(now);
    if (effortInstead) setCame({ role: "status", words: `${(now.next?.model ?? now.model).name}没有“${effortSaid(effortInstead.asked).word}”这一档，用“${effortSaid(effortInstead.used).word}”`, at: now.version });
  };
  // A refusal is of the session as it was then; the other word stands while the change it is about still waits.
  const said = came && (came.role === "status" ? !!session.next : came.at === listed.version) ? came
    : session.modelProblem ? { role: "alert" as const, words: session.modelProblem } : null;

  return (
    <>
      {said && <p role={said.role} className="order-first w-full text-label">{said.words}</p>}
      <div ref={root} role="group" aria-label="谁在答" className="flex min-w-[150px] flex-1 basis-0 items-center justify-end text-label">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" disabled={asking} className="flex h-[30px] min-w-0 items-center gap-2 rounded-md border border-line-strong px-2 hover:bg-selected disabled:cursor-default">
              <EngineMark engine={session.model.runtime} />
              {instead ? <span title={`原来用 ${wanted.model.name}`} className="min-w-[3em] truncate">临时用 {instead}</span> : <span title={wanted.model.name} className="min-w-[3em] truncate">{wanted.model.name}</span>}
              <HowHard effort={shown} />
              {session.next && <span className="flex flex-none items-center gap-1 text-running"><Clock3 size={12} aria-hidden="true" />下一轮起</span>}
              {asking ? <LoaderCircle size={12} aria-hidden="true" className="flex-none animate-spin motion-reduce:animate-none" /> : <ChevronDown size={12} aria-hidden="true" className="flex-none" />}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-h-[min(460px,var(--radix-dropdown-menu-content-available-height))] w-[304px] overflow-y-auto" onCloseAutoFocus={back.onCloseAutoFocus}>
            <Models models={same} chosen={wanted.model.model} onSelect={model => { if (model !== wanted.model.model) void change(model, wanted.effort); }} />
            <Depth efforts={depth.efforts} chosen={shown} onSelect={effort => { if (effort !== shown) void change(wanted.model.model, effort); }} />
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </>
  );
}
