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
  /** The one button. `release` lets the Session go and then says go on; `say` only says it; with either, the card of a stopped Turn also offers another way; `off` cannot be pressed, for this reason. */
  button: "release" | "say" | { off: string } | null;
  /** One line under the title, in plain colour. Where the Turn stopped is said by its card (stopLines.ts). */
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
  /** The person stopped it. */
  own: boolean;
  /** Saying "go on" can help; when it cannot, `next` says what would. */
  retry: boolean;
  next: string;
  /** Once the pause of the model is over there will be a button here for this person. */
  returns: boolean;
  /** The name of a model of another account that can be picked here (account.ts). Null: there is none. */
  elsewhere: string | null;
  /** Nothing holds the Session any more, and words would begin a Turn: it was let go after this stop. Null: the second is being asked. */
  letGo: boolean | null;
  /** How many times the same words were tried; null: not known. */
  tries: number | null;
  /** The service sends them again by itself: when, in words, or "" where that is not known or has just passed. Null: it does not. */
  again: string | null;
}

/** Out of quota the button comes back by itself, once the service says it is there again. */
const paused = (what: "quota" | "login" | undefined, returns: boolean, elsewhere: string | null) => what === "quota" ? { title: "额度用完了", line: `${elsewhere ? `换成“${elsewhere}”就能接着做，或等额度恢复` : "充值，或者等额度恢复"}${returns ? "。恢复了，这里会出现“接着做”" : ""}` }
  : { title: what ? "登录失效" : "模型暂停了", line: null };

export function stopCard({ state, reading, cause, service, pausedFor, own, retry, next, returns, elsewhere, letGo, tries, again }: Facts): Card {
  // Their own stop is no mishap, also where it takes more than words to go on.
  const title = cause ?? "停住了", mark = own ? "amber" : "red", all = tries && tries > 1 ? `试了 ${tries} 次都没成` : null;
  if (state === "released") return { mark, title, button: null, line: "可以接着做了，正在按顺序送出。" };
  if (state === "resuming") return { mark: "spin", title: "正在接上", button: null, line: null };
  // Their own stop: the card stays as it was while why it is held is read.
  const theirs = state === "words" || own && (state === null || state === "unread");
  if (state !== null && !theirs && reading === "reading") return { mark: "spin", title: "", button: null, line: null };
  if (theirs) return { mark: "amber", title: "你让它停下了", button: "say", line: null };
  // Nothing is known of what holds it: only why it stopped.
  if (reading === "late") return { mark, title, button: null, line: all };
  // Nothing to press: said once more, the words would be there twice.
  if (state === null && again !== null) return { mark: "red", title, button: null, line: [tries ? `第 ${tries} 次没成` : "", again].filter(Boolean).join("，") || null };
  if (state === null) return { mark: "red", title, button: retry || letGo ? "say" : null, line: retry ? all : letGo ? "可以接着做了。" : letGo === null ? null : next };
  if (state === "ready") return { mark, title, button: "release", line: all };
  if (state === "provider") return { mark: "red", button: null, ...paused(pausedFor, returns, elsewhere) };
  if (state === "stuck") return { mark: "red", title, button: null, line: "上一步可能做了一半，要先核对" };
  if (state === "outdated") return { mark, title, button: { off: "服务版本旧，要先升级" }, line: null };
  if (state === "unpermitted") return { mark, title, button: { off: "要统筹来点" }, line: null };
  return { mark, title, button: null, line: service };
}
