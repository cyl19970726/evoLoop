// The right half of a Session's page on its own, with made-up reads and writes: what it is given and what it asks for are on `window.h`.
import { useCallback, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import type { SceneProps, SceneTab } from "../../src/renderer/pages/session/slot";
import { coverPreview } from "../../src/renderer/pages/scene/cover";
import { SceneIOProvider, type SceneIO, type TerminalEvent, type PreviewState } from "../../src/renderer/pages/scene/io";
import { SceneView } from "../../src/renderer/pages/scene/SceneView";
import type { Pointed } from "../../src/shared/pointed";
import "./page.css";

// As the application does at its start (renderer/main.tsx): the menu library numbers its style sheet with this.
(globalThis as { __webpack_nonce__?: string }).__webpack_nonce__ = document.querySelector<HTMLMetaElement>('meta[name="csp-nonce"]')?.content ?? "";
const given = (window as any).given;
const listeners = new Set<() => void>(), reads = new Map<string, any>(Object.entries(given.reads)), kept = new Map<string, string>();
const tell = () => listeners.forEach(listener => listener());
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const calls: unknown[][] = [], note = (...call: unknown[]) => { calls.push(call); };
const terminals: any[] = [...given.terminals ?? []], watching = new Map<string, (event: TerminalEvent) => void>();
let previewState: ((state: PreviewState) => void) | null = null;
// Written out: the module that has it brings its schemas, whose making the page's policy reports.
let previewSaid = { port: null, path: "/", title: "", state: "ready", message: null, external: null, loadedAt: null, typedAt: null } as PreviewState;
const none = { data: null, error: null, reading: false, again: () => undefined };
/** Whether the agent has a Turn under way, as the test says. */
let working = !!given.working;

/** Every reading asked for, once: what was never asked for was never read. */
const asked = new Set<string>();
const keyOf = (name: string, input: any) => name === "scene.changes" ? `changes:${input.range}` : name === "scene.tree" ? `tree:${input.path}` : name === "scene.file" ? `file:${input.path}` : "processes";
function useReading(key: string | null) {
  const value = useSyncExternalStore(subscribe, () => key ? reads.get(key) : undefined);
  if (key) asked.add(key);
  const again = () => note("again", key);
  return !key ? none : value === undefined ? { ...none, error: "读不到。", again } : { data: value, error: null, reading: false, again };
}
const io: SceneIO = {
  useRead: ((name: string, input: unknown) => {
    const key = input === null ? "" : keyOf(name, input);
    if (key) asked.add(key);
    const value = useSyncExternalStore(subscribe, () => reads.get(key));
    const again = () => note("again", key);
    // One the test refuses says so with the code the service would.
    return input === null ? none : value === undefined ? { ...none, error: "读不到。", again }
      // `was`: what had been read before the refusal; the page's own reading keeps it beside the reason.
      : value.refused ? { ...none, data: value.was ?? null, error: value.refused.message, code: value.refused.code, again } : { data: value, error: null, reading: false, again };
  }) as SceneIO["useRead"],
  useWorking: () => useSyncExternalStore(subscribe, () => working),
  useTell: () => async words => { note("tell", words); return (window as any).h.refuse ?? null; },
  command: async (turnId, nativeItemId) => { note("command", turnId, nativeItemId); return given.outputs[nativeItemId] ?? { message: "读不到。" }; },
  undo: async input => {
    note("undo", input);
    const refusal = (window as any).h.refuseUndo;
    // A service from before files could be left out refuses the field itself.
    if ((window as any).h.noExclude && input.exclude?.length) return { message: "输入不符合当前接口合同。", noExclude: true };
    return refusal ? { message: refusal, unanswered: !!(window as any).h.unanswered } : { undoId: "u1", tree: "after", files: 2 };
  },
  restore: async input => { note("restore", input); return null; },
  pullRequest: async () => { note("pullRequest"); const refusal = (window as any).h.refusePr; return typeof refusal === "string" ? { message: refusal } : refusal ?? null; },
  // `holdChecks`: answered when the test says so, as one GitHub is slow to answer.
  checks: async () => { note("checks"); if ((window as any).h.holdChecks) await new Promise<void>(done => { (window as any).h.answerChecks = done; }); const refusal = (window as any).h.refuseChecks; return typeof refusal === "string" ? { message: refusal } : refusal ?? null; },
  fixPullRequest: async what => { note("fixPullRequest", what); const refusal = (window as any).h.refuseFix; return typeof refusal === "string" ? { message: refusal } : null; },
  stopPullRequestFix: async () => { note("stopPullRequestFix"); return null; },
  // `holdLog`: answered when the test says so. `log`: what is answered, a refusal as `{ message }`.
  checkLog: async url => { note("checkLog", url); if ((window as any).h.holdLog) await new Promise<void>(done => { (window as any).h.answerLog = done; }); return (window as any).h.log ?? { message: "读不到。" }; },
  // A test that says nothing of it has a service from before it.
  useReviews: on => { const value = useSyncExternalStore(subscribe, () => reads.get("reviews")); if (on) asked.add("reviews");
    const again = () => note("again", "reviews");
    return !on ? none : !value ? { ...none, error: "这个服务还没有这个功能。", code: "HTTP_404", again } : value.refused ? { ...none, data: value.was ?? null, error: value.refused.message, code: value.refused.code, again } : { data: value, error: null, reading: false, again }; },
  // What the test says nothing of cannot be read.
  useReviewSteps: reviewId => useReading(reviewId && `steps:${reviewId}`),
  useReviewRound: reviewId => useReading(reviewId && `round:${reviewId}`),
  reviewStep: async (reviewId, n) => { note("reviewStep", reviewId, n); return (window as any).h.stepDetails?.[n] ?? { message: "读不到。" }; },
  useReviewer: () => [useSyncExternalStore(subscribe, () => kept.get("reviewer") ?? given.reviewer ?? null), model => { note("reviewer", model); kept.set("reviewer", model); tell(); }],
  review: {
    ask: async (model, after) => { note("review.ask", model, after); return reviewed(); },
    skip: async (reviewId, findings, skip) => { note("review.skip", reviewId, findings, skip); return reviewed(); },
    fix: async (reviewId, findings) => { note("review.fix", reviewId, findings ?? null); return reviewed(); },
    stop: async reviewId => { note("review.stop", reviewId); return reviewed(); },
  },
  useZone: () => "Asia/Shanghai",
  openExternal: url => note("openExternal", url),
  // Bytes are given as base64 by the mediaId they stand for; one that is refused carries its code.
  media: async (mediaId, variant) => {
    note("media", mediaId, variant);
    const found = (window as any).h.media?.[mediaId] ?? given.media?.[mediaId];
    return !found ? { code: "NOT_FOUND", message: "读不到。" } : found.code ? { code: found.code, message: found.message ?? "" }
      : { bytes: Uint8Array.from(atob(found.base64), letter => letter.charCodeAt(0)), mediaType: found.mediaType ?? "image/png" };
  },
  keep: {
    copy: async png => { note("copy", png.length, [...png.slice(0, 4)]); return (window as any).h.copyFails ?? null; },
    save: async (name, bytes) => { note("save", name, bytes.length); return (window as any).h.saveFails ? { message: (window as any).h.saveFails } : { id: "saved-1", name }; },
    reveal: id => note("reveal", id),
  },
  useKept: key => [useSyncExternalStore(subscribe, () => kept.get(key) ?? ""), text => { kept.set(key, text); tell(); }],
  terminals: given.noTerminals ? null : {
    list: async () => {
      note("terminal.list");
      if ((window as any).h.listFails ?? given.listFails) return { message: given.listFails };
      return given.terminalsOff ? { off: given.terminalsOff } : [...terminals];
    },
    open: async command => { const id = `t${terminals.length + 1}`; terminals.push({ id, title: `终端 ${terminals.length + 1}`, state: "open" }); note("terminal.open", command ?? null); return { id }; },
    running: async () => given.running ?? [],
    close: async id => { terminals.splice(terminals.findIndex(item => item.id === id), 1); note("terminal.close", id); return null; },
    watch: (id, listener) => { note("terminal.watch", id); watching.set(id, listener); listener({ kind: "state", state: "open" }); listener({ kind: "data", bytes: new TextEncoder().encode(given.replay ?? "$ echo \u001b[32mok\u001b[0m\r\nok\r\n中文一行\r\n$ "), replayed: !!given.replay }); return () => { note("terminal.leave", id); watching.delete(id); }; },
    input: (id, data) => note("terminal.input", id, data),
    resize: (id, cols, rows) => note("terminal.resize", id, cols, rows),
  },
  preview: {
    show: input => note("show", input), hide: () => note("hide"), go: input => note("go", input), back: () => note("back"), reload: () => note("reload"), live: () => note("live"),
    still: async () => {
      note("still");
      // Taking the picture is a round trip to the main process.
      await new Promise(done => setTimeout(done, given.stillDelay ?? 0));
      const canvas = document.createElement("canvas"); canvas.width = 390; canvas.height = 600;
      const paint = canvas.getContext("2d")!; paint.fillStyle = "#fff"; paint.fillRect(0, 0, 390, 600); paint.fillStyle = "#222"; paint.fillRect(24, 540, 342, 44);
      return { image: canvas.toDataURL(), width: 390, height: 600 };
    },
    at: async point => { note("at", point); return point.y > 530 ? { selector: "form.login > button.primary", text: "登录", rect: { x: 24, y: 540, width: 342, height: 44 } } : null; },
    // Answered as the test says; without a word from it, the first press of a session is asked about.
    outside: given.elsewhere ? null : async agreed => { note("outside", agreed); return (window as any).h.outside ?? (agreed ? "opened" : "ask"); },
    // As the application does: how the page stands is said at once to whoever watches anew.
    watch: listener => { previewState = listener; listener(previewSaid); return () => { previewState = null; }; },
  },
};

/** What a press on the review is told: as the test says, else how it stands. */
const reviewed = async () => { const h = (window as any).h; if (h.holdReview) await new Promise<void>(done => { h.answerReview = done; }); return h.refuseReview ?? h.reviewed ?? reads.get("reviews"); };
const wrote = () => undefined;

function App() {
  const [tab, setTab] = useState<SceneTab>(given.tab ?? "changes"), [pointed, point] = useState<Pointed | null>(null), [wide, setWide] = useState(false);
  const [more, setMore] = useState<Partial<SceneProps>>({});
  Object.assign((window as any).h, { setProps: (next: Partial<SceneProps>) => setMore(now => ({ ...now, ...next })) });
  const boxed = useCallback((stands: boolean) => note("boxed", stands), []);
  const props: SceneProps = {
    sessionId: "s1", own: given.own, tab, onTab: next => { note("tab", next); setTab(next); }, wide, onWide: setWide, close: () => note("close"),
    pointed, point: next => { note("point", next); point(next); },
    say: async words => {
      note("say", words, pointed);
      const h = (window as any).h;
      // One the test holds is answered when it says so.
      if (h.holdSay) await new Promise<void>(done => { h.answerSay = done; });
      const failure = h.refuse ?? null; if (failure === null) point(null); return failure;
    },
    sayBlocked: null, covered: false, away: false, boxed, wrote, ...more,
  };
  return <SceneIOProvider value={io}><div style={{ height: "100%", display: "flex" }}><div style={{ flex: "none", width: 420 }} aria-label="左半边" /><div style={{ flex: 1, minWidth: 0, borderLeft: "1px solid var(--line)" }}><SceneView {...props} /></div></div></SceneIOProvider>;
}

(window as any).h = {
  calls, asked: () => [...asked], set: (key: string, value: unknown) => { reads.set(key, value); tell(); }, refuse: null,
  work: (value: boolean) => { working = value; tell(); },
  cover: async () => { (window as any).h.release = await coverPreview(); note("covered"); },
  preview: (state: PreviewState) => { previewSaid = state; previewState?.(state); },
  terminal: (id: string, event: TerminalEvent) => watching.get(id)?.(event),
  output: (id: string, text: string) => watching.get(id)?.({ kind: "data", bytes: new TextEncoder().encode(text), replayed: false }),
};
createRoot(document.getElementById("root")!).render(<App />);
