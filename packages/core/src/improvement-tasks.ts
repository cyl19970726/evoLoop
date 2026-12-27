/**
 * 改进任务 (docs/architecture/contracts.md): a `used` Task that changes one thing about how the team works, known by its method. Here are the
 * rules that need no store: what its text says, what is still missing before anybody may start on it, and who has to agree to it.
 */
import { stripAcceptanceBlock } from "@evoloop/contracts/acceptance-block";

const kinds = ["做法", "检查", "工具", "规矩", "本事", "人手"] as const;
export type ImprovementKind = typeof kinds[number];
/**
 * What is asked first (DEC-080). In an 改进任务 money is the Leader's, who writes down how it was worked out; something new to pay for, and the code that pays, stay the
 * user's (DEC-083), and so do the other five.
 */
const MONEY = "花钱", asksOfUser = ["新开销或改付款", "退不回去", "第一次对外发", "新页面", "新的组和岗位", "改规矩或放宽检查"];

export interface Improvement {
  kind: ImprovementKind | null;
  /** Names of members of the team file; "all": everyone; null: not written, or written twice. */
  members: string[] | "all" | null;
  /** Which of those it touches; null: not written, or something else is written there. */
  asks: string[] | null;
  /** The day it goes in, `YYYY-MM-DD`. */
  installBy: string | null;
  /** Who raised it and where their own words are; null unless both are written. The service sees that it is written, not that it is true. */
  raisedBy: { who: string; where: string } | null;
  /** What the text lacks. */
  gaps: string[];
}

interface Line { text: string; /** Inside a code block: words like any others, but no heading and no label. */ code: boolean; at: number }
/** The author's text: without the acceptance table the service keeps in it, and with one kind of line end. */
const authored = (content: string): string => stripAcceptanceBlock(content.replace(/\r\n?/g, "\n")).trimEnd();

/** Every line, and the heading it is, if it is one. */
function linesOf(text: string): { title: string | undefined; line: Line }[] {
  let fence = "";
  return text.split("\n").map((line, at) => {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1] ?? "", code = !!fence || !!mark;
    if (fence) { if (mark.startsWith(fence) && line.trim() === mark) fence = ""; }
    else if (mark) fence = mark;
    const title = code ? undefined : /^ {0,3}#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$/.exec(line)?.[1]?.replace(/\*\*|__/g, "").replace(/[：:]$/, "").trim();
    return { title, line: { text: line, code, at } };
  });
}
/** The lines under each heading, up to the next one. A heading that stands there twice has two entries. */
function partsOf(text: string): Map<string, Line[][]> {
  const parts = new Map<string, Line[][]>();
  let current: Line[] | null = null;
  for (const { title, line } of linesOf(text)) if (title === undefined) current?.push(line); else parts.set(title, [...parts.get(title) ?? [], current = []]);
  return parts;
}
/** For a page that shows the text as it is written: `## 什么毛病` reads 【什么毛病】. Every other line stays word for word. */
export const plainHeadings = (text: string): string => linesOf(text.replace(/\r\n?/g, "\n")).map(({ title, line }) => title ? `【${title}】` : line.text).join("\n");

/** 待定 is not written yet. */
const written = (text: string | undefined): string | null => { const value = text?.trim().replace(/[。；;]$/, "").trim(); return value && !/^(?:待定|tbd)$/i.test(value) ? value : null; };
const twice = "写了两遍，留一个";
type Read = { value: string | null; twice: boolean };
/** The line `label：…` of a part, with or without a list mark or bold: up to what it says, and what it says. */
const lineFor = (label: string): RegExp => new RegExp(`^(\\s*(?:[-*+]\\s+)?(?:\\*\\*|__)?${label}(?:\\*\\*|__)?\\s*[:：](?:\\*\\*|__)?)(.*)$`);
function labelled(lines: readonly Line[] | undefined, label: string): Read {
  const line = lineFor(label);
  const found = (lines ?? []).flatMap(item => { const text = item.code ? undefined : line.exec(item.text)?.[2]; return text === undefined ? [] : [text]; });
  return { value: found.length === 1 ? written(found[0]) : null, twice: found.length > 1 };
}
const FOR = lineFor("改到谁"), NAMED = new Map([["改哪一样", FOR], ["谁提的", lineFor("谁")]]);
/**
 * The text as a person reads it: where who it is for, or who raised it, is one name of the team file and nothing else, it has the name they know. Two names, or
 * words beside one, stay as they are written: nothing is guessed at. A name it is for that is none of the `team` is said to be none, or nobody would see which
 * one is wrong. Only for showing; what the Task keeps is not touched.
 */
export function withNames(content: string, names: ReadonlyMap<string, string>, team: readonly string[]): string {
  let line: RegExp | undefined;
  return linesOf(content.replace(/\r\n?/g, "\n")).map(({ title, line: { text, code } }) => {
    if (title !== undefined) line = NAMED.get(title);
    const found = title === undefined && !code ? line?.exec(text) : null, who = found && written(found[2]);
    if (!who) return text;
    const strange = line === FOR && !list(who).includes("所有人") ? list(who).filter(one => !team.includes(one)) : [], name = names.get(who);
    if (!name && !strange.length) return text;
    return `${found[1]}${/^\s*/.exec(found[2]!)![0]}${name ?? who.replace(/[^、，,；;]+/g, one => strange.includes(one.trim()) ? `${one.trimEnd()}（团队里没有）` : one)}`;
  }).join("\n");
}
/** The line that says what it becomes, wherever it stands; two of them are not one. */
const changeOf = (text: string): string | null => labelled(linesOf(text).map(({ line }) => line), "改成").value;
/** What the user reads first: the first sentence of what is wrong, and what it becomes. Null: it is not written so that it can be read alone. */
export function improvementInShort(content: string): { fault: string | null; change: string | null } {
  const text = authored(content), parts = partsOf(text).get("什么毛病");
  const first = parts?.length === 1 ? parts[0]!.find(line => !line.code && line.text.trim())?.text.replace(/^\s*(?:[-*+]|\d+[.、)])\s+/, "").replace(/\*\*|__/g, "").trim() : undefined;
  return { fault: first?.match(/^.*?[。！？!?]/u)?.[0] ?? first ?? null, change: changeOf(text) };
}
const list = (value: string): string[] => value.split(/[、，,；;]/).map(item => item.trim()).filter(Boolean);

const day = /^\d{4}-\d{2}-\d{2}$/;
const isDay = (value: string): boolean => day.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().startsWith(value);
/** The line with the date, when the part stands there once and its first words are a date and nothing else. */
const dateLine = (parts: Map<string, Line[][]>): Line | null => {
  const found = parts.get("哪天装"), first = found?.length === 1 ? found[0]!.find(line => line.text.trim()) : undefined;
  return first && !first.code && isDay(first.text.trim()) ? first : null;
};

export function readImprovement(content: string): Improvement {
  const parts = partsOf(authored(content)), gaps: string[] = [];
  const part = (title: string): Line[] | undefined => parts.get(title)?.length === 1 ? parts.get(title)![0] : undefined;
  const need = (title: string, there: boolean, more = "") => { if ((parts.get(title)?.length ?? 0) > 1) gaps.push(`${title}（${twice}）`); else if (!there) gaps.push(title + more); };
  const text = (title: string) => need(title, !!written(part(title)?.map(line => line.text).join("\n")));
  text("出自哪件真事");
  text("什么毛病");

  const what = part("改哪一样"), whatTwice = (parts.get("改哪一样")?.length ?? 0) > 1;
  if (whatTwice) gaps.push(`改哪一样（${twice}）`);
  const field = (label: string, lacks: (value: string | null) => boolean, why = ""): string | null => {
    const read = labelled(what, label);
    if (!whatTwice && (read.twice || lacks(read.value))) gaps.push(`改哪一样（${read.twice ? `${label}，${twice}` : why || label}）`);
    return read.value;
  };
  const kindText = field("哪一类", value => !kinds.some(kind => kind === value)), kind = kinds.find(item => item === kindText) ?? null;
  const membersText = field("改到谁", value => !value);
  const members = membersText === null ? null : list(membersText).includes("所有人") ? "all" as const : list(membersText);
  const asksText = field("要先问的", value => !value);
  const named = asksText === null ? null : /^(?:没有|无)$/.test(asksText) ? [] : list(asksText).map(item => item.replace(/\s*[（(]?\s*说不准\s*[）)]?$/, ""));
  // 说不准 beside one of them counts as that one. Alone, or beside anything else, it says nothing that can be read.
  const asks = named?.every(ask => ask === MONEY || asksOfUser.includes(ask)) ? named : null;
  if (named?.includes(MONEY)) field("怎么推出来的", value => !value, `${MONEY}，要写怎么推出来的`);

  const installBy = dateLine(parts)?.text.trim() ?? null, anyDay = !!written(part("哪天装")?.map(line => line.text).join("\n"));
  need("哪天装", !!installBy, anyDay ? "（只写日期，比如 2027-01-31）" : "");
  text("以前的数");
  const who = labelled(part("谁提的"), "谁").value, where = labelled(part("谁提的"), "原话在哪").value;
  return { kind, members, asks, installBy, raisedBy: who && where ? { who, where } : null, gaps };
}

/** What a change takes up while it is tried: groups by name, or null: everything, and why that is. */
export interface Place { groups: string[] | null; why: string }
/**
 * Only what a group does is its own: every other seat works on what the rest hand it, so two changes there cannot be told apart. Whatever cannot be told takes
 * up everything. It goes by what is written: that a change to what several share names only one of them, nothing here can see.
 */
export function placeOf(members: Improvement["members"], seats: readonly Seat[]): Place {
  const all = (why: string): Place => ({ groups: null, why });
  if (members === "all") return all("改到所有人");
  if (!members?.length) return all("没写清改到谁");
  for (const name of members) {
    const seat = seats.find(item => item.name === name);
    if (!seat) return all(`团队里没有「${name}」`);
    if (seat.kind === "lead") return all("改到统筹");
    if (seat.kind === "cognition") return all("改到复盘");
    if (!seat.group) return all(`群名册里没有「${name}」`);
  }
  return { groups: [...new Set(members)], why: "" };
}
/** Whether they cannot be tried at the same time, for nobody could tell which of them did it. */
export const meets = (one: Place, other: Place): boolean => !one.groups || !other.groups || one.groups.some(name => other.groups!.includes(name));

/** The calendar day of a time, as a number of days. */
const dayNumber = (iso: string, timeZone: string): number =>
  Date.parse(new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso))) / 86_400_000;

/** Whether the day it goes in is there. */
export const dayHasCome = (task: Pick<Improvement, "installBy">, now: string, timeZone: string): boolean => task.installBy !== null && Date.parse(task.installBy) / 86_400_000 <= dayNumber(now, timeZone);

/** Everything that is missing before anybody may start on it, all at once. Who does it is the Task's owner, which every Task has. */
export function improvementGaps(task: Improvement, plan: { dueAt: string } | null, timeZone = "Asia/Shanghai"): string[] {
  if (!plan) return [...task.gaps, "看哪个数、哪天看、谁看（liveUsePlan）"];
  const tooEarly = task.installBy !== null && dayNumber(plan.dueAt, timeZone) <= Date.parse(task.installBy) / 86_400_000;
  return tooEarly ? [...task.gaps, "哪天看（liveUsePlan 的日子要在哪天装以后）"] : task.gaps;
}

/**
 * What was agreed to: the whole text, with the acceptance table in it, but the date it goes in, which may still move. Anything else that changes has to be
 * agreed to again.
 */
export function agreedText(content: string): string {
  const text = content.replace(/\r\n?/g, "\n").trimEnd(), moves = dateLine(partsOf(text))?.at;
  return text.split("\n").map((line, at) => at === moves ? "" : line).join("\n").trimEnd();
}
/** Whether what was tried is asked about once more word for word. Every word counts, but the day: what it becomes may stand under a heading of its own. */
export const sameChange = (one: string, other: string): boolean => changeOf(authored(one)) !== null && agreedText(one) === agreedText(other);
/** The same with what is accepted: written as a paragraph, it stands beside the text and not in it. */
export const agreedTo = (task: { content: string; acceptance: string }): string => JSON.stringify([agreedText(task.content), task.acceptance.trim()]);

export type SeatKind = "lead" | "cognition" | "other";
/** Whose seat it is, by its Role. Null when the Role says neither: it may be the Leader's, so it is never taken for another. */
export function seatKind(role: { templateKey?: string | null | undefined; roleClass?: string | null | undefined; /** The project's Leader notices go to it. */ takesNotices?: boolean }): SeatKind | null {
  if (role.takesNotices || role.templateKey === "lead") return "lead";
  if (role.templateKey === "cognition") return "cognition";
  return role.templateKey || role.roleClass === "business" ? "other" : null;
}
/** One member of the team file. By name and not by Role: groups added from one template share a Role. */
export interface Seat { name: string; kind: SeatKind | null; /** Its Session serves a chat group: it is on the roster, whatever state that group is in. */ group?: boolean }
export interface AgreementFacts { seats: readonly Seat[]; /** Every name the Leader goes by: its identity and its names in the team file. Empty: not known. */ leaderNames: readonly string[] }

/**
 * Who has to agree before anybody starts on it: the Leader, or the user. Whatever cannot be told is the user's. This is the one place it
 * is decided; anything else that changes how the team works asks here too. `why` is read by the user.
 */
export function whoAgrees(change: Pick<Improvement, "kind" | "members" | "asks" | "raisedBy">, facts: AgreementFacts): { by: "leader" | "user"; why: string } {
  const user = (why: string) => ({ by: "user" as const, why });
  if (change.members === "all") return user("改到所有人");
  if (!change.members?.length) return user("没写清改到谁");
  for (const name of change.members) {
    const seat = facts.seats.find(item => item.name === name);
    if (!seat) return user(`团队里没有「${name}」`);
    if (seat.kind === "lead") return user("改到统筹自己头上");
    if (seat.kind === "cognition") return user("改到复盘自己头上");
    if (seat.kind === null) return user(`认不出「${name}」是什么岗位`);
  }
  if (!change.kind) return user("没写清改哪一样");
  if (change.kind === "规矩" || change.kind === "本事" || change.kind === "人手") return user(`改的是${change.kind}`);
  if (!change.asks) return user("没写清碰到哪几样要先问的");
  const first = change.asks.filter(ask => ask !== MONEY);
  if (first.length) return user(`碰到${first.join("、")}`);
  if (!facts.leaderNames.length) return user("认不出谁是统筹");
  if (!change.raisedBy) return user("没写全是谁提的、原话在哪");
  // Whole words, one after another: a name may be two of them, and more may stand beside it.
  const words = (text: string) => ` ${text.toLowerCase().split(/[\s（）()、，,：:]+/).filter(Boolean).join(" ")} `, who = words(change.raisedBy.who);
  if (who.includes("统筹") || facts.leaderNames.some(name => name.trim() && who.includes(words(name)))) return user("是统筹自己提的");
  return { by: "leader", why: change.asks.includes(MONEY) ? "碰到钱，归统筹点头" : `改的是${change.kind}，没碰到要先问的` };
}
