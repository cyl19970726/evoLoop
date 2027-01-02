/**
 * The right-hand side's reads and writes in the application, all through the main process: the scene's readings and its three writes
 * (shared/scene.ts), the preview's native view (shared/preview.ts), terminals (shared/terminal.ts), words half typed, links, and a command's output.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { OwnSessionReview, OwnSessionReviews } from "@evoloop/contracts/own-session-review";
import { merged, type Gathered } from "./review-steps";
import type { OwnSession } from "@evoloop/contracts/own-sessions";
import type { FileReadResult } from "@evoloop/contracts/session-media";
import { isLocal } from "../../../shared/local";
import type { SceneRead } from "../../../shared/scene";
import { useDraft, useResource, useSceneRead, useSpace, useZone } from "../../data/hooks";
import { ask } from "../../data/store";
import { keepHere } from "../view/keepHere";
import type { Preview, Read, Reads, Refused, SceneIO, Terminals } from "./io";
import { keptPick, pickKept } from "./reviewed";

const missing = "这一版还读不到";

/** One reading under the name the side asks for it by. */
function useReading<N extends keyof Reads>(sessionId: string, name: N, input: Reads[N]["input"] | null): Read<Reads[N]["data"]> {
  const read = input && { name: name.slice("scene.".length), ...input } as SceneRead;
  const got = useSceneRead(sessionId, read);
  return { data: got.data as Reads[N]["data"] | null, error: got.error?.message ?? null, code: got.error?.code ?? null, reading: got.reading, again: got.again };
}

/** One at a time; asked again meanwhile, what comes back is already behind and is not shown. */
function useReviews(spaceId: string, ownId: string | undefined, on: boolean): Read<OwnSessionReviews> {
  const none = { data: null, error: null, code: null, reading: false };
  const [state, setState] = useState<Omit<Read<OwnSessionReviews>, "again">>(none), now = useRef<() => void>(() => undefined);
  const again = useCallback(() => now.current(), []);
  useEffect(() => {
    if (!on || !ownId) return setState(none);
    let gone = false, busy = false, more = false;
    const run = async () => {
      if (busy) { more = true; return; }
      busy = true;
      for (;;) {
        more = false;
        setState(before => ({ ...before, reading: true }));
        const reply = await ask("own.review", { spaceId, id: ownId });
        if (gone) return;
        if (more) continue;
        setState(before => reply.ok ? { data: reply.value, error: null, code: null, reading: false } : { data: before.data, error: reply.error.message, code: reply.error.code, reading: false });
        break;
      }
      busy = false;
    };
    now.current = () => void run();
    void run();
    return () => { gone = true; now.current = () => undefined; };
  }, [spaceId, ownId, on]); // eslint-disable-line react-hooks/exhaustive-deps
  return { ...state, again };
}
/** While one is under way it is asked about this often; and this long after a question nobody answered. */
const stepsMs = 1_000, againMs = 3_000;
/** The steps of one review, gathered by their numbers and asked for again while there is more to come. */
function useReviewSteps(spaceId: string, ownId: string | undefined, reviewId: string | null): Read<Gathered> {
  const [state, setState] = useState<{ of: string | null; data: Gathered | null; error: string | null }>({ of: null, data: null, error: null }), now = useRef<() => void>(() => undefined);
  const again = useCallback(() => now.current(), []);
  useEffect(() => {
    if (!ownId || !reviewId) return;
    let gone = false, busy = false, after: string | undefined, steps: Gathered["steps"] = [], timer: ReturnType<typeof setTimeout> | undefined;
    setState({ of: reviewId, data: null, error: null });
    const run = async () => {
      clearTimeout(timer);
      if (busy) return;
      busy = true;
      const reply = await ask("own.reviewSteps", { spaceId, id: ownId, reviewId, ...after === undefined ? {} : { after } });
      busy = false;
      if (gone) return;
      if (!reply.ok) { setState(before => ({ ...before, error: reply.error.message })); timer = setTimeout(() => void run(), againMs); return; }
      const { state: at, kept, more, cursor } = reply.value;
      after = cursor;
      steps = merged(steps, reply.value.steps);
      setState(before => before.data && before.error === null && before.data.steps === steps && before.data.state === at && before.data.kept === kept ? before : { of: reviewId, data: { state: at, kept, steps }, error: null });
      // Also of one that is over: the service says there is more for as long as it still holds it, and all there is comes with each answer.
      if (more) timer = setTimeout(() => void run(), stepsMs);
    };
    now.current = () => void run();
    void run();
    return () => { gone = true; clearTimeout(timer); now.current = () => undefined; };
  }, [spaceId, ownId, reviewId]);
  const mine = state.of === reviewId;
  return { data: mine ? state.data : null, error: mine ? state.error : null, reading: false, again };
}
/** One review of the past, read once. */
function useReviewRound(spaceId: string, ownId: string | undefined, reviewId: string | null): Read<OwnSessionReview> {
  const [state, setState] = useState<{ of: string | null; data: OwnSessionReview | null; error: string | null }>({ of: null, data: null, error: null }), [asked, setAsked] = useState(0);
  const again = useCallback(() => setAsked(count => count + 1), []);
  useEffect(() => {
    if (!ownId || !reviewId) return;
    let gone = false;
    void ask("own.reviewRound", { spaceId, id: ownId, reviewId }).then(reply => {
      if (!gone) setState(reply.ok ? { of: reviewId, data: reply.value, error: null } : { of: reviewId, data: null, error: reply.error.message });
    });
    return () => { gone = true; };
  }, [spaceId, ownId, reviewId, asked]);
  const mine = state.of === reviewId;
  return { data: mine ? state.data : null, error: mine ? state.error : null, reading: false, again };
}
/** Who was picked last to look, one for the project. */
const reviewers = new Map<string, string>();
function useReviewer(spaceId: string): [string | null, (model: string) => void] {
  const [model, setModel] = useState(() => reviewers.get(spaceId) ?? null);
  useEffect(() => {
    if (reviewers.has(spaceId)) return setModel(reviewers.get(spaceId)!);
    let gone = false;
    void ask("place.read", { spaceId, page: "reviewer" }).then(reply => {
      // Picked while it was being read: that stands.
      const kept = reply.ok ? pickKept(reply.value.text) : null;
      if (gone || reviewers.has(spaceId) || !kept) return;
      reviewers.set(spaceId, kept);
      setModel(kept);
    });
    return () => { gone = true; };
  }, [spaceId]);
  return [model, useCallback(next => { reviewers.set(spaceId, next); setModel(next); void ask("place.write", { spaceId, page: "reviewer", text: keptPick(next) }); }, [spaceId])];
}

/** The one view of this session: the page says where it stands, the main process draws it. */
function previewOf(spaceId: string, sessionId: string, here: boolean): Preview {
  const at = { spaceId, sessionId };
  return {
    show: input => void ask("preview.show", { ...at, ...input }),
    hide: async () => { await ask("preview.hide", at); },
    go: input => void ask("preview.go", { ...at, ...input }),
    back: () => void ask("preview.back", at),
    reload: itself => void ask("preview.reload", { ...at, ...itself ? { itself } : {} }),
    live: () => void ask("preview.live", at),
    still: async () => { const reply = await ask("preview.still", at); return reply.ok ? reply.value : null; },
    at: async point => { const reply = await ask("preview.at", { ...at, x: Math.max(0, point.x), y: Math.max(0, point.y) }); return reply.ok ? reply.value : null; },
    outside: here ? async agreed => { const reply = await ask("preview.outside", { ...at, agreed }); return reply.ok ? reply.value : { message: reply.error.message }; } : null,
    watch: listener => window.evoloop.subscribe({ kind: "preview", ...at }, listener),
  };
}

export function useBridgeIO(sessionId: string, own: OwnSession | null): SceneIO {
  const { id: spaceId, origin } = useSpace(), sessionKey = own?.sessionKey, ownId = own?.id, seatId = own?.seatId;
  /** The same press again, after an answer that did not come, is the same operation: the service does it once. */
  const operations = useRef(new Map<string, string>());
  return useMemo(() => {
    const write = async <T,>(of: unknown, send: (operationId: string) => Promise<{ ok: true; value: T } | { ok: false; error: { code: string; message: string } }>): Promise<{ ok: true; value: T } | { ok: false; refused: Refused }> => {
      const key = JSON.stringify(of), operationId = operations.current.get(key) ?? crypto.randomUUID();
      operations.current.set(key, operationId);
      const reply = await send(operationId);
      if (!reply.ok) return { ok: false, refused: { message: reply.error.message, ...reply.error.code === "UNREACHABLE" ? { unanswered: true } : {} } };
      operations.current.delete(key);
      return reply;
    };
    const at = { spaceId, sessionId };
    const terminals: Terminals = {
      list: async () => {
        const reply = await ask("terminal.list", at);
        if (reply.ok && !reply.value.allowed) return { off: reply.value.reason ?? "这个会话开不了终端。" };
        // A closed one is only a record.
        return reply.ok ? reply.value.items.flatMap(({ id, title, state }) => state === "closed" ? [] : [{ id, title, state }]) : { message: reply.error.message };
      },
      open: async command => {
        const done = await write(["terminal", sessionId, command ?? null], operationId => ask("terminal.open", { ...at, open: { operationId, cols: 80, rows: 24, ...command ? { command } : {} } }));
        return done.ok ? { id: done.value.id } : done.refused;
      },
      running: async id => { const reply = await ask("terminal.running", { ...at, id }); return reply.ok ? reply.value.items : { message: reply.error.message }; },
      close: async id => { const reply = await ask("terminal.close", { ...at, id }); return reply.ok ? null : { message: reply.error.message }; },
      watch: (id, listener) => window.evoloop.subscribe({ kind: "terminal", ...at, id }, listener),
      // What did not reach the shell is said by the `unsent` push, not by this answer.
      input: (id, data) => void ask("terminal.input", { ...at, id, data }),
      resize: (id, cols, rows) => void ask("terminal.resize", { ...at, id, cols, rows }),
    };
    return {
      useRead: (name, input) => useReading(sessionId, name, input),
      fileNow: async path => {
        const reply = await ask("scene.read", { spaceId, sessionId, read: { name: "file", path } });
        return reply.ok ? reply.value as FileReadResult : null;
      },
      command: async (turnId, nativeItemId) => {
        if (!sessionKey) return { message: missing };
        const reply = await ask("chat.entry", { spaceId, sessionKey, turnId, nativeItemId });
        if (!reply.ok) return { message: reply.error.message };
        const detail = reply.value.kind === "tool" ? reply.value.detail : undefined;
        return detail ? { output: detail.output ?? detail.error ?? "", cut: reply.value.truncated === true } : { message: "服务没有给出这条命令的输出。" };
      },
      undo: async input => {
        let unknown = false;
        const done = await write(["undo", sessionId, input], async operationId => {
          const reply = await ask("scene.undo", { spaceId, sessionId, operationId, ...input });
          // The only thing sent that a service may not know the shape of: it says so as a whole request it cannot read.
          unknown = !reply.ok && !!input.exclude && reply.error.code === "INVALID_INPUT";
          return reply;
        });
        return done.ok ? { undoId: done.value.undoId, tree: done.value.tree, files: done.value.undone.length } : { ...done.refused, ...unknown ? { noExclude: true } : {} };
      },
      restore: async ({ undoId, expectedTree }) => {
        const done = await write(["restore", sessionId, undoId, expectedTree], operationId => ask("scene.restore", { spaceId, sessionId, undoId, operationId, expectedTree }));
        return done.ok ? null : done.refused;
      },
      pullRequest: async () => {
        if (!ownId) return { message: missing };
        const done = await write(["pullRequest", ownId], operationId => ask("own.pullRequest", { spaceId, id: ownId, operationId }));
        return done.ok ? null : done.refused;
      },
      // Not kept by the service: asked twice, it asks twice.
      checks: async () => {
        if (!ownId) return { message: missing };
        const reply = await ask("own.checks", { spaceId, id: ownId, operationId: crypto.randomUUID() });
        return reply.ok ? null : { message: reply.error.message, ...reply.error.code === "UNREACHABLE" ? { unanswered: true } : {} };
      },
      fixPullRequest: async what => {
        if (!ownId) return { message: missing };
        const done = await write(["fixPullRequest", ownId, what], operationId => ask("own.fixPullRequest", { spaceId, id: ownId, operationId, what }));
        return done.ok ? null : done.refused;
      },
      stopPullRequestFix: async () => {
        if (!ownId) return { message: missing };
        const done = await write(["stopPullRequestFix", ownId], operationId => ask("own.stopPullRequestFix", { spaceId, id: ownId, operationId }));
        return done.ok ? null : done.refused;
      },
      checkLog: async url => {
        if (!ownId) return { message: missing };
        const reply = await ask("own.checkLog", { spaceId, id: ownId, url });
        return reply.ok ? reply.value : { message: reply.error.message };
      },
      useReviews: on => useReviews(spaceId, ownId, on),
      useReviewSteps: reviewId => useReviewSteps(spaceId, ownId, reviewId),
      useReviewRound: reviewId => useReviewRound(spaceId, ownId, reviewId),
      reviewStep: async (reviewId, n) => {
        const reply = await ask("own.reviewStep", { spaceId, id: ownId!, reviewId, n });
        return reply.ok ? reply.value : { message: reply.error.message };
      },
      useReviewer: () => useReviewer(spaceId),
      review: {
        ask: async (model, after) => {
          if (!ownId) return { message: missing };
          const done = await write(["review", ownId, model, after], operationId => ask("own.askReview", { spaceId, id: ownId, operationId, model }));
          return done.ok ? done.value : done.refused;
        },
        skip: async (reviewId, findings, skip) => {
          if (!ownId) return { message: missing };
          const done = await write(["skip", reviewId, findings, skip], operationId => ask("own.skipReview", { spaceId, id: ownId, operationId, reviewId, findings, skip }));
          return done.ok ? done.value : done.refused;
        },
        fix: async (reviewId, findings) => {
          if (!ownId) return { message: missing };
          const done = await write(["fix", reviewId, findings ?? null], operationId => ask("own.fixReview", { spaceId, id: ownId, operationId, reviewId, ...findings ? { findings } : {} }));
          return done.ok ? done.value : done.refused;
        },
        stop: async reviewId => {
          if (!ownId) return { message: missing };
          const done = await write(["stopReview", reviewId], operationId => ask("own.stopReview", { spaceId, id: ownId, operationId }));
          return done.ok ? done.value : done.refused;
        },
      },
      useZone,
      openExternal: url => { void ask("external.open", { url }); },
      // The Session's own key, whether or not it is one's own: a team member's is looked at too.
      media: async (mediaId, variant) => {
        const reply = await ask("chat.media", { spaceId, sessionKey: `owned:${sessionId}`, mediaId, variant });
        return reply.ok ? { bytes: reply.value.bytes, mediaType: reply.value.mediaType } : { code: reply.error.code, message: reply.error.message };
      },
      keep: keepHere,
      useKept: useDraft,
      useWorking: () => {
        const sessions = useResource("ownSessions").data, team = useResource("team").data;
        return ownId ? sessions?.find(item => item.id === ownId)?.activity === "working" : !!team?.members.some(member => member.sessionId === sessionId && member.state === "working");
      },
      useTell: () => {
        const team = useResource("team").data;
        return async words => {
          const target = seatId ? { seatId } : team?.members.find(member => member.sessionId === sessionId)?.chat;
          if (!target) return "现在还聊不了";
          // Queued: a request of its own, it does not cut into what is being done.
          const reply = await ask("chat.send", { spaceId, target, content: words, whenBusy: "queue" });
          return reply.ok ? null : reply.error.message;
        };
      },
      terminals,
      preview: previewOf(spaceId, sessionId, isLocal(origin)),
    } satisfies SceneIO;
  }, [spaceId, origin, sessionId, sessionKey, ownId, seatId]);
}
