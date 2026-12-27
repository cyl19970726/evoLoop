/** What can be done about a stop, and what its card says. The words for why are the service's wherever it gives them. */
import type { StopState } from "../../../shared/waiting";
export { stopState, type StopState } from "../../../shared/waiting";

export const outdated = "服务版本旧，这里没法接着做，请先升级服务";

/**
 * What pointing at "接着做" says where the press only says go on: what already waits goes first. `line`: the places of what waits (where.ts); where
 * not all ahead of it is read a place is null, and no number is said.
 */
export function sayHint(goOn: string, line: ReadonlyArray<number | null>): string {
  if (!line.length) return goOn;
  return `先送排着的${line.includes(null) ? "话" : ` ${line.length} 句`}，再说“${goOn}”`;
}

/** What the card of a stop shows. */
export interface Card {
  /** `spin`: it comes back by itself, or why it stopped is still being read. */
  mark: "amber" | "red" | "spin";
  title: string;
  /** The one button. `release` lets the Session go and then says go on; `say` only says it; `off` cannot be pressed, for this reason. */
  button: "release" | "say" | { off: string } | null;
  /** One line under the title, in plain colour. */
  line: string | null;
}

export interface Facts {
  /** Null: nothing holds the Session, and the Turn did not get done. */
  state: StopState | "released" | "resuming" | "unread" | null;
  /** How far the reading of why has got. `late`: not read after a while, and it is said from what is known. */
  reading: "reading" | "late" | "read";
  /** What stopped it in a few words: of the Turn's failure, or of what closed the gate. */
  cause: string | null;
  /** The service's own sentence, when it gives one. */
  service: string | null;
  /** Which pause of the model it is, where the service says. */
  pausedFor?: "quota" | "login";
  /** The step it got to: the command, the file. */
  after: string | null;
  /** The last step may or may not have happened. */
  halfDone: boolean;
  /** The person stopped it. */
  own: boolean;
  /** Saying "go on" can help; when it cannot, `next` says what would. */
  retry: boolean;
  next: string;
}

const half = "上一步可能做了一半";
const paused = { quota: "额度用完", login: "登录失效" } as const;

export function stopCard({ state, reading, cause, service, pausedFor, after, halfDone, own, retry, next }: Facts): Card {
  const title = cause ?? "停住了", halfLine = halfDone ? half : null;
  if (state === "released") return { mark: "red", title, button: null, line: "可以接着做了，正在按顺序送出。" };
  if (state === "resuming") return { mark: "spin", title: "正在接上", button: null, line: null };
  // Their own stop: the card stays as it was while why it is held is read.
  const theirs = state === "words" || own && (state === null || state === "unread");
  if (state !== null && !theirs && reading === "reading") return { mark: "spin", title: "", button: null, line: null };
  if (theirs) return { mark: "amber", title: after ? `停在 ${after} 之后` : "停下了", button: "say", line: halfLine };
  // Nothing is known of what holds it: only why it stopped.
  if (reading === "late") return { mark: "red", title, button: null, line: null };
  if (state === null) return { mark: "red", title, button: retry ? "say" : null, line: halfLine ?? (retry ? null : next) };
  if (state === "ready") return { mark: "red", title, button: "release", line: halfLine };
  if (state === "provider") return { mark: "red", title: pausedFor ? paused[pausedFor] : "模型暂停了", button: null, line: null };
  if (state === "stuck") return { mark: "red", title, button: null, line: `${half}，要先核对` };
  if (state === "outdated") return { mark: "red", title, button: { off: "服务版本旧，要先升级" }, line: halfLine };
  if (state === "unpermitted") return { mark: "red", title, button: { off: "要统筹来点" }, line: halfLine };
  return { mark: "red", title, button: null, line: service };
}
