/** What another AI made of the changes (canvas board 146, own-sessions.md 第 10 节), and what is said of it. One that was not finished is never taken for one that found nothing. */
import { useCallback, useEffect, useRef, useState } from "react";
import type { OwnSession } from "@evoloop/contracts/own-sessions";
import { ownSessionReviewGpt, type OwnSessionReview, type OwnSessionReviewBrief, type OwnSessionReviewer, type OwnSessionReviewFinding, type OwnSessionReviews } from "@evoloop/contracts/own-session-review";
import type { TurnDiffFile } from "@evoloop/contracts/turn-diffs";
import type { DiffLine } from "./diff";
import { refused, useIO, type Refused } from "./io";
import type { Mark } from "./pr-checks";
import { useEvery, useMoved } from "./steady";

/** `clear`: nothing is left that the owner has not said needs no change. `changed`: the files are not what was looked at any more. `unsure`: nothing left, but whether they are cannot be told. */
export type Stage = "none" | "under_way" | "failed" | "stopped" | "changed" | "found" | "clear" | "unsure";
export function stageOf(review: OwnSessionReviewBrief | null | undefined): Stage {
  if (!review) return "none";
  if (review.state === "waiting" || review.state === "looking") return "under_way";
  if (review.state !== "done") return review.state;
  return review.changedSince ? "changed" : review.open ? "found" : review.changedSince === null ? "unsure" : "clear";
}

/** Of two sayings of one review, where reading it again failed and nothing tells which is the later one: neither makes it cleaner than the other does. One that is over is later than one that is not. */
export function worse(read: OwnSessionReviewBrief, listed: OwnSessionReviewBrief): OwnSessionReviewBrief {
  const over = (one: OwnSessionReviewBrief) => one.state !== "waiting" && one.state !== "looking";
  // One that is under way is told of with the counts of the one before: nothing of those is taken over.
  if (over(read) !== over(listed)) return over(read) ? read : listed;
  const since = [read.changedSince, listed.changedSince], most = Math.max(...since.map(count => count ?? 0));
  return { ...read, found: Math.max(read.found, listed.found), open: Math.max(read.open, listed.open), changedSince: most || (since.includes(null) ? null : 0) };
}

/** What the one that is done came to. How many it named is said only while none was set aside: those set aside the time before are among them, and the service does not say which. */
export const cameTo = ({ found, open }: Pick<OwnSessionReviewBrief, "found" | "open">): string =>
  !found ? "没挑出毛病" : !open ? "你说了都不用改" : open === found ? `挑出 ${found} 处` : `还有 ${open} 处`;

/** Why it went no further by itself, as said under what it found. */
export const restSaid = { unchanged: "它这一回没改东西", stopped: "停下了，没再往下改", failed: "改到一半断了", limit: "改了三遍还有，你来定" } as const;
/** Which of the three looks it is at; "" from a service that does not say. */
export const roundSaid = (round: number | undefined): string => round ? `第 ${round} 遍，最多 3 遍` : "";

/** 审, on the PR tab. Green only where it is known that the files are still the ones looked at. */
export function prReview(review: OwnSessionReviewBrief | undefined): { mark: Mark; note: string; said?: string } {
  const stage = stageOf(review), name = review?.by.name;
  if (review?.fixing && stage !== "under_way") return { mark: "now", note: "在改，改完再审" };
  switch (stage) {
    case "none": return { mark: null, note: "没审" };
    case "under_way": return { mark: "now", note: review!.state === "waiting" ? `等 ${name} 来审` : `${name} 在审` };
    case "failed": return { mark: null, note: `${name} 没审成` };
    case "stopped": return { mark: null, note: "停了，没审完" };
    case "changed": return { mark: null, note: `审过以后，又改了 ${review!.changedSince} 个文件` };
    default: { const note = `${name}，${cameTo(review!)}`; return { mark: stage === "found" ? "red" : review!.changedSince === 0 ? "done" : null, note, said: note }; }
  }
}

/** What it did, as far as its engine said. */
export function lookedAt({ files, commands }: Pick<OwnSessionReview, "files" | "commands">): string {
  return [files ? `读了 ${files} 个文件` : "", commands ? `自己跑了 ${commands} 条命令` : commands === 0 ? "没跑命令" : ""].filter(Boolean).join("，");
}

/** It is asked for what it did not write, and a GPT for its own work too. */
const mayLook = (one: OwnSessionReviewer) => !one.same || ownSessionReviewGpt(one.model);
/** Who is asked unless told otherwise: whoever was picked in this Session; the one picked last, unless it would look at its own maker's work and is
 * no GPT; the service's own choice. */
export function pickOf(reviewers: readonly OwnSessionReviewer[], here: string | null, last: string | null): OwnSessionReviewer | null {
  return reviewers.find(one => one.model === here) ?? reviewers.find(one => one.model === last && mayLook(one)) ?? reviewers.find(one => one.default) ?? reviewers[0] ?? null;
}
/** Who was picked last, as it is kept on this computer. A bare name is from before a GPT was asked by default, and stands no more. */
export const keptPick = (model: string): string => JSON.stringify({ model });
export function pickKept(text: string | null): string | null {
  try { const model: unknown = JSON.parse(text ?? "null")?.model; return typeof model === "string" && model ? model : null; } catch { return null; }
}
/** The service's words where the fault lies with whoever was asked: asking the same one again comes to the same. */
const itsOwn = /额度|登录失效|限流|用不了|没有接受|连不上|装不下|没有照样子回|引擎没开着/;
/** Who goes on after one that was not finished: the same one again, or, where that is of no use, one of another maker: whoever is picked or asked by default, else
 * the first. Not the one that wrote it, unless that is a GPT. */
export function nextAfter(review: Pick<OwnSessionReview, "by" | "state" | "problem">, reviewers: readonly OwnSessionReviewer[], pick: OwnSessionReviewer | null): { who: OwnSessionReviewer | null; other: boolean } {
  const same = reviewers.find(one => one.model === review.by.model) ?? null;
  const fits = (one: OwnSessionReviewer | null) => !!one && mayLook(one) && one.model !== review.by.model && one.maker !== same?.maker;
  if (same && (review.state !== "failed" || !itsOwn.test(review.problem ?? ""))) return { who: same, other: false };
  const other = [pick, reviewers.find(one => one.default) ?? null, ...reviewers].find(fits) ?? null;
  return other ? { who: other, other: true } : { who: same ?? pick, other: !same };
}

/** Which rows of a file its places go after; those of no line that is shown stand at the top of the file. A line that is not as it was would point at another one. */
export function placed(findings: readonly OwnSessionReviewFinding[], files: readonly Pick<TurnDiffFile, "path">[], lines: ReadonlyMap<string, { lines: DiffLine[] }>) {
  const loose: OwnSessionReviewFinding[] = [], byFile = new Map<string, { top: OwnSessionReviewFinding[]; at: Map<number, OwnSessionReviewFinding[]> }>();
  for (const finding of findings) {
    if (!finding.file || !files.some(file => file.path === finding.file)) { loose.push(finding); continue; }
    let of = byFile.get(finding.file);
    if (!of) byFile.set(finding.file, of = { top: [], at: new Map() });
    const row = finding.line === null || finding.changed ? -1 : lines.get(finding.file)?.lines.findIndex(line => line.now === finding.line) ?? -1;
    if (row < 0) of.top.push(finding); else of.at.set(row, [...of.at.get(row) ?? [], finding]);
  }
  return { loose, byFile };
}
/** Where one stands that is not on its line. `named`: its file is written over it already. */
export function whereOf({ file, line, changed }: OwnSessionReviewFinding, named: boolean): string {
  return [named || !file ? "" : file, changed ? line === null ? "现在读不到这个文件" : "这行改过了" : line === null ? "" : `第 ${line} 行`].filter(Boolean).join("，");
}
/** How long, in whole minutes. */
export const spent = (since: string, now: number): string => {
  const minutes = Math.floor((now - Date.parse(since)) / 60_000);
  return minutes < 1 ? "不到 1 分钟" : `${minutes} 分钟`;
};

export interface Trouble extends Refused { at: "foot" | "bar" }
export interface Reviewing {
  /** Null: not read, or the service has none of this. */
  data: OwnSessionReviews | null;
  /** The last one: from the list of Sessions while the whole of it is not read, or where that knows of a later one. */
  brief: OwnSessionReviewBrief | null;
  /** The whole of that one; null where what was read is not of it. */
  last: OwnSessionReview | null;
  /** The one whose places count: the last that was done. */
  done: OwnSessionReview | null;
  /** The last reading failed; what was read before it may be behind. */
  unread: boolean;
  again(): void;
  pick: OwnSessionReviewer | null;
  /** The review that was up when somebody was picked here; "" where there was none. */
  picked: string | null;
  choose(model: string, over?: string): void;
  /** Why nobody can be asked now. */
  blocked: string | null;
  /** Everyone who can be asked is of the maker that wrote it, and none is a GPT, which is asked for its own work too. */
  onlyOwn: boolean;
  busy: "ask" | "stop" | "skip" | "fix" | null;
  trouble: Trouble | null;
  ask(model: string, at: Trouble["at"]): void;
  stop(): void;
  skip(findings: string[], skip: boolean): void;
  /** Back to the Session; without `findings` all that stand, and then it is looked at again by itself. */
  fix(findings?: string[]): void;
}

/** Who was picked in each Session, over which review. */
const picks = new Map<string, { model: string; over: string | null }>();

/** `tree`: the files as they are read now; the places are looked for in them again. */
export function useReview(own: OwnSession | null, on: boolean, tree: string | null): Reviewing | null {
  const io = useIO(), wanted = on && !!own && (own.mode === "branch_new" || own.mode === "branch_existing") && (own.state === "open" || own.state === "kept");
  const read = io.useReviews(wanted), { again } = read, brief = own?.review ?? null;
  // A press is answered at once; the answer stands until the next reading.
  const [answer, setAnswer] = useState<{ value: OwnSessionReviews; over: OwnSessionReviews | null } | null>(null);
  const data = answer && answer.over === read.data ? answer.value : read.data;
  const key = own?.id ?? "", [before, keep] = io.useReviewer(), [, drawn] = useState(0), here = picks.get(key);
  const [busy, setBusy] = useState<Reviewing["busy"]>(null), [trouble, setTrouble] = useState<Trouble | null>(null);
  const at = useRef(false);
  useEvery(wanted && !!read.error && read.code !== "HTTP_404", again);
  useMoved(again);
  const moved = JSON.stringify([brief, tree]), was = useRef(moved);
  useEffect(() => { if (was.current !== moved) { was.current = moved; again(); } }, [moved, again]);
  // What a press was told is of how it stood then.
  const now = data?.review ? `${data.review.id} ${data.review.state}` : "";
  useEffect(() => setTrouble(null), [now]);
  const press = async (what: NonNullable<Reviewing["busy"]>, where: Trouble["at"], send: () => Promise<OwnSessionReviews | Refused>) => {
    if (at.current) return;
    at.current = true; setBusy(what); setTrouble(null);
    const result = await send();
    at.current = false; setBusy(null);
    if (refused(result)) setTrouble({ ...result, at: where }); else setAnswer({ value: result, over: latest.current });
    again();
  };
  const latest = useRef(read.data);
  latest.current = read.data;
  const choose = useCallback((model: string, over?: string) => { picks.set(key, { model, over: over ?? picks.get(key)?.over ?? null }); keep(model); drawn(times => times + 1); }, [key, keep]);
  if (!wanted || !read.data && read.code === "HTTP_404") return null;
  const review = data?.review ?? null, reviewers = data?.reviewers ?? [];
  // As the list of Sessions tells it: what one that was not done found is what the last done one did, which is still to be seen to.
  const told = review && review.state !== "done" && data?.before ? { ...review, found: data.before.found, open: data.before.open } : review;
  // The list can know of a later one than what was read; and, where reading again failed, more of that one.
  const said = !data || brief && (!told || brief.startedAt > told.startedAt) ? brief : told && brief?.id === told.id && read.error ? worse(told, brief) : told;
  const whole = review && said && review.id === said.id && review.state === said.state ? review : null;
  /** The one whose places are pressed about. */
  const standing = () => review?.state === "done" ? review : data?.before;
  return {
    data, brief: said, last: whole, done: said?.state === "done" ? whole : review?.state === "done" ? review : data?.before ?? null, unread: !!read.error, again,
    pick: pickOf(reviewers, here?.model ?? null, before), picked: here?.over ?? null, choose, busy, trouble,
    blocked: own!.activity === "working" && reviewers.length ? "它还在干活，停下来再审。" : data?.blocked ?? null,
    onlyOwn: !!reviewers.length && !reviewers.some(mayLook),
    ask: (model, where) => void press("ask", where, () => io.review.ask(model, review?.id ?? null)),
    stop: () => { if (review) void press("stop", "bar", () => io.review.stop(review.id)); },
    skip: (findings, skip) => { const of = standing(); if (of) void press("skip", "bar", () => io.review.skip(of.id, findings, skip)); },
    fix: findings => { const of = standing(); if (of) void press("fix", "bar", () => io.review.fix(of.id, findings)); },
  };
}
