/**
 * A stop can hold the Session: nothing is delivered until somebody releases it (`runtime.session.recovery.resume`). In a chat the card of the
 * stop says it (StopCard.tsx); 今天 has a card of its own with the button below. A stop the person here made themselves needs no release:
 * what they say next releases it.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { SessionRecoveryGate } from "@evoloop/contracts/session-recovery";
import type { ChatTarget } from "../../../shared/bridge";
import { ask, useLink, useOperations, useResource, useResourceIf, useSpace } from "../../data/hooks";
import { goOn, goOnWords, notReleased, oweGoOn, releaseUnconfirmed, saidFor, watchSaid } from "./goOn";
import { refusalWords, serviceWords, asksToGoOn } from "./words";
import { stopTitle } from "./rows";
import { sinceStop } from "../today/useStops";
import { comingBack } from "../../../shared/waiting";
import { outdated, stopState, type StopState } from "./stop";

export interface Hold {
  /** `words`: their own stop, ended by saying something. `provider`: quota or login is paused. `stuck`: nobody can release it until the outcome is checked. `unpermitted`: somebody else has to.
   * `resuming`: it comes back by itself, or is doing so. `unread`: their own stop, and why it is held is not read yet: nothing moves until it is. */
  state: StopState | "released" | "resuming" | "unread";
  /** The service takes no words straight in: they wait. */
  holds: boolean;
  /** Whether why it stands has been read: `late`, not after a while. */
  reading: "reading" | "late" | "read";
  /** What closed the gate, in a few words; the service's own sentence; which pause of the model it is. */
  cause: string | null;
  service: string | null;
  pausedFor?: "quota" | "login";
  /** Once that pause is over it can be set going here: its outcome is known, and the one reading may. */
  returns: boolean;
  /** Since when it is held; null: not known. */
  since: string | null;
  /** It is a Task's run, and somebody asked for it to be stopped: no words let that go on. */
  runStopped: boolean;
  /** Why it is stopped, in the service's words; null when it gives none. */
  why: string | null;
  /** What releasing does, in one sentence. */
  plan: string;
  /** The last step may or may not have happened. */
  halfDone: boolean;
  releasing: boolean;
  trouble: string | null;
  /** `words`: what is said for the person once it is let go; to go on, where none are given. */
  release: (words?: string) => Promise<Released>;
}
/** How a press ended. `unconfirmed`: nobody knows yet. `none`: the press did nothing. */
export type Released = "applied" | "unconfirmed" | "failed" | "none";

/** The stopped work as the chat shows it. */
export interface Stopped { turnId: string; words: string | null; /** The Task whose run it was. */ taskId: string | null; halfDone: boolean }

const refusals: Record<string, string> = {
  VERSION_CONFLICT: "情况刚变了，看一眼再点。",
  RECOVERY_SOURCE_CHANGED: "情况刚变了，看一眼再点。",
  RECOVERY_MESSAGE_CHANGED: "情况刚变了，看一眼再点。",
  SESSION_BUSY: "还有没结束的运行，现在放不了。",
  RUN_UNSETTLED: "还有结果不明的运行，现在放不了。",
  MESSAGE_UNSETTLED: "还有结果不明的消息，现在放不了。",
  RETRY_DECISION_REQUIRED: "这件任务要先决定重不重做。",
  PROFILE_NOT_ACTIVE: "要先确认它的模型配置。",
  FORBIDDEN: "要统筹来点。",
};

/** Why it stands, not read after this long, is said from what is known. */
const lateMs = 10_000;

const short = (words: string) => { const line = words.trim().split("\n")[0]!; return line.length > 24 ? `${line.slice(0, 24)}…` : line; };

/** `at`: the Task it stopped in, and `task` that Task's name once read. */
function planOf(work: Stopped | null, at: string | null, task: string | undefined, queued: number): string {
  if (!work) return queued ? `点了以后，排着的 ${queued} 句按顺序送出。` : "点了以后就能接着说话。";
  // At a Task, the Task is what is taken up again, and only its name is said: what the Turn began with may be the service's own note about it,
  // with its number in it.
  const named = at ? task : work.words && short(work.words), what = named ? `接着做「${named}」` : "接着做刚才停下的那件";
  return queued ? `点了以后先送排着的 ${queued} 句，再让它${what}。` : `点了以后让它${what}。`;
}

/** Null: nothing holds this Session. `held`: what the team says, for the moment before the reason is read. */
export function useHold(target: ChatTarget, sessionId: string | null, held: boolean, work: Stopped | null, queued: number, /** The stopped Turn was stopped from here. */ byMe = false): Hold | null {
  const { id: spaceId } = useSpace();
  const read = useResourceIf("recovery", sessionId);
  // Told it is stopped, an older reading that says otherwise is from before the stop.
  const recovery = held ? sinceStop(read) ?? undefined : read.data;
  const at = recovery?.causeTaskId ?? work?.taskId ?? null, task = useResourceIf("task", at).data?.task.title;
  const gate: SessionRecoveryGate | null = recovery?.gate ?? null, stop = recovery?.hold ?? null;
  const mayRelease = useResource("me").data?.mayRelease;
  const [sent, setSent] = useState<{ cause: string; turn: string | null; releasing: boolean; done: boolean; trouble: string | null; unsure?: string } | null>(null);
  const busy = useRef(false);
  const cause = gate?.causeId ?? null;
  const blocked = gate ? gate.phase === "blocked" : held;
  // Not read is not "will not".
  const phase = gate?.phase, resuming = comingBack(phase, blocked, stop?.recovers);
  const unread = blocked && !recovery?.onWords && (!recovery || !!recovery.unread);
  const [late, setLate] = useState(false);
  useEffect(() => {
    setLate(false);
    if (!unread) return;
    const timer = setTimeout(() => setLate(true), lateMs);
    return () => clearTimeout(timer);
  }, [unread, sessionId]);
  // What was done here belongs to that stop: after the release the reason is gone, and a later stop starts afresh.
  const turn = work?.turnId ?? null;
  const mine = sent && sent.turn === turn && !(blocked && sent.cause !== cause) ? sent : null;
  // The team's word can arrive before the reason it stands on has been read again.
  useEffect(() => { if (held && sessionId) void ask("resource.refresh", { spaceId, ref: { name: "recovery", id: sessionId } }); }, [held, sessionId, spaceId]);

  // Once the release is no longer asked about, "checking" is not said any more: it can be pressed again.
  const unsure = sent?.unsure, operations = useOperations();
  const asked = operations.find(operation => operation.operationId === unsure);
  const checking = asked?.state === "sending" || asked?.state === "unconfirmed", refused = asked?.state === "refused" ? asked.error : null;
  useEffect(() => {
    if (!unsure || checking) return;
    const settle = (trouble: string | null) => setSent(now => now && now.unsure === unsure ? { ...now, unsure: undefined, trouble } : now);
    if (refused) { settle(refusals[refused.code] ?? `没能让它接着做：${refusalWords(refused)}`); void ask("operation.dismiss", { spaceId, operationId: unsure }); return; }
    const timer = setTimeout(() => settle(null), 1500);
    return () => clearTimeout(timer);
  }, [unsure, checking, refused, spaceId]);

  // "Cannot reach the service now" is not true any more once it is reached again.
  const link = useLink().state;
  useEffect(() => { if (link === "online") setSent(now => now?.trouble?.includes("连不上服务") ? { ...now, trouble: null } : now); }, [link]);

  const releaseRef = useRef((_words: string): Promise<Released> => Promise.resolve("none"));
  releaseRef.current = words => {
    if (busy.current || !gate || !cause || !sessionId) return Promise.resolve("none");
    busy.current = true;
    const set = (releasing: boolean, done: boolean, trouble: string | null, unsure?: string) => setSent({ cause, turn, releasing, done, trouble, unsure });
    set(true, false, null);
    if (work) oweGoOn(spaceId, sessionId, target, cause, work.turnId, words);
    return (async (): Promise<Released> => {
      const reply = await ask("command.run", { spaceId, command: { type: "runtime.session.recovery.resume", sessionId, expectedVersion: gate.version, expectedCauseId: cause,
        resumeMessageId: gate.resumeMessageId, evidenceRef: `desktop-release:${cause}`, reason: "使用者在客户端放行" } });
      busy.current = false;
      if (reply.ok && reply.value.status === "applied") {
        set(false, true, null);
        // After what already waits: the earlier words keep their order.
        goOn(spaceId, sessionId);
      } else if (reply.ok && reply.value.status === "unconfirmed") {
        set(false, false, unheard, reply.value.operationId);
        if (work) releaseUnconfirmed(spaceId, sessionId, reply.value.operationId);
      }
      else {
        if (work) notReleased(spaceId, sessionId);
        const error = !reply.ok ? reply.error : reply.value.status === "rejected" ? reply.value.error : null;
        set(false, false, error ? refusals[error.code] ?? `没能让它接着做：${refusalWords(error)}` : null);
      }
      void ask("resource.refresh", { spaceId, ref: { name: "recovery", id: sessionId } });
      return !reply.ok || reply.value.status === "rejected" ? "failed" : reply.value.status === "unconfirmed" ? "unconfirmed" : "applied";
    })();
  };

  // Go on was said for the person, perhaps while they looked elsewhere. Stopped again for something else, it offers a release again.
  const said = useSyncExternalStore(watchSaid, () => sessionId ? saidFor(spaceId, sessionId) : undefined);
  const taken = !!said && said.turnId === turn && !(blocked && said.cause !== cause);
  const state: Hold["state"] | null = mine?.done || taken ? "released" : resuming ? "resuming" : !blocked ? null : byMe && !gate ? "unread" : recovery?.onWords ? "words" : stopState(stop?.code ?? null, gate?.causeState ?? null, mayRelease, stop?.canRelease);
  const title = stop ? null : stopTitle(gate?.failureCategory);
  // Where nobody here can press anything, the service's "release it" would ask for what cannot be done.
  const why = state === "resuming" && !blocked || state === "words" || state === "outdated" || state === "unpermitted" ? null : stop?.reason ? serviceWords(stop.code, stop.reason) || null : title ? `${title}，它停着。` : null;
  const plan = state === "words" ? "" : planOf(work, at, task, queued), halfDone = work?.halfDone ?? false, releasing = mine?.releasing || !gate || !cause || !sessionId || mayRelease === undefined, trouble = mine?.trouble ?? null;
  const reading: Hold["reading"] = !unread ? "read" : late ? "late" : "reading";
  const closed = stopTitle(gate?.failureCategory), service = stop?.reason && !asksToGoOn(stop.reason) ? serviceWords(stop.code, stop.reason) || null : null, pausedFor = stop?.pausedFor;
  const returns = gate?.causeState !== "unknown" && mayRelease === true, since = gate?.blockedSince ?? null, runStopped = blocked && gate?.causeKind === "run" && recovery?.halted === true;
  return useMemo(() => state && { state, holds: blocked, reading, cause: closed, service, ...pausedFor && { pausedFor }, returns, since, runStopped, why, plan, halfDone, releasing, trouble, release: (words = goOnWords) => releaseRef.current(words) },
    [state, blocked, reading, closed, service, pausedFor, returns, since, runStopped, why, plan, halfDone, releasing, trouble]);
}

/** Whether the go on arrived is not known yet: nothing failed. */
export const unheard = "还没确认它收到，正在核对。";
const button = "flex h-[30px] flex-none items-center rounded-md bg-brand px-3 text-label font-semibold text-on-brand transition-[opacity,background-color] duration-150 hover:bg-brand-hover disabled:opacity-50";

/** Inside 今天's card of a stopped agent. */
export function ReleaseInCard({ hold, onPress }: { hold: Hold; onPress?: (ended: Promise<Released>) => void }) {
  if (hold.state === "released") return <p role="status">可以接着做了，正在按顺序送出。</p>;
  // The card says why above this; there is nothing here to press.
  if (hold.state === "resuming" || hold.state === "words" || hold.state === "provider" || hold.state === "unreleasable" || hold.state === "unread") return null;
  if (hold.state === "outdated") return <p className="text-text-secondary">{outdated}。</p>;
  if (hold.state === "stuck") return <p className="text-warning">上一步可能已经做了一半。核对清楚以后才能接着做。</p>;
  return (
    <div className="flex flex-col gap-2">
      {hold.halfDone && <p className="text-warning">上一步可能已经做了一半。</p>}
      {hold.state === "unpermitted" ? <p>要统筹来点“接着做”。</p> : <>
        <p>{hold.plan}</p>
        <div data-release="" className="flex items-center gap-3">
          <button type="button" disabled={hold.releasing} onClick={() => { const ended = hold.release(); onPress?.(ended); }} className={button}>接着做</button>
          {hold.trouble && <p role="alert" className={`text-label ${hold.trouble === unheard ? "text-text-secondary" : "text-destructive"}`}>{hold.trouble}</p>}
        </div>
      </>}
    </div>
  );
}
