// Asking the catalogue and opening the originals. Everything returned here is `Masked`, a number, or a fixed code.
import { createHash } from "node:crypto";
import { join as joinPath } from "node:path";
import { Turn, ownWords, speaks, type Answer } from "./answers.js";
import { Catalog, LIMITS, SOURCE, asKept, code, isGone, openRecord, rowOf, walkLines, type Coverage, type Entry, type Limits, type Stretch } from "./catalog.js";
import { TraceError, type TraceConfig, type TraceScope } from "./config.js";
import { COVER, IMAGE, UNSHOWN, count, coverTogether, cut, fixed, join, knownIn, mask, maskAfter, maskPart, maskValue, pagesOf, quotedIn, trimmed, vouched, type Masked, type Part } from "./mask.js";
import { blocks, contentOf, openingOf, partsOf, record, sameWords, text, wordsOf, type Row, type Speaker } from "./rows.js";

export interface FindQuery {
  /** `7` in any repository, or `owner/name#7`. */
  pr?: string; branch?: string; task?: string; who?: string; from?: string; to?: string; saidBy?: Speaker;
  /** Also give the first words of each, read from the original now. */
  words?: boolean;
  /** Also how each was answered; only for what the owner said. */
  answers?: boolean;
  /** Only those whose opening words, typed, quoted or pasted, hold this; gives the words too. Looked for in what may be seen, never in the original. */
  has?: string;
  page?: number; perPage?: number;
  /** Everything found, on one page. */
  all?: boolean;
}
export interface Hit {
  /** `folder`: which one of the configuration, from 1, when there is more than one. */
  place: Masked; file: Masked; folder?: number; session: Masked; title: Masked; from: Masked; to: Masked; speaker: Speaker; by?: Masked; mayBeFromLink: boolean;
  /** `worked`: on that branch or changing that pull request. `named`: someone only mentioned it. Null when no job was asked for. */
  how: "worked" | "named" | null;
  bytes: number; copies: number; growing: boolean; gone: boolean; subagent: boolean; words?: Words;
  /** How often the owner sent these words in a row, when more than once. */
  times?: number; answer?: Answer;
}
/** `said`, `quotes`, `commands` and `pastes` (one for each) are first words; `pasted` and `added` are lengths. `further`: the word asked for comes after what is given here. */
export type Words = { state: "read"; said: Masked; quotes: Masked[]; commands: Masked[]; pastes: Masked[]; pasted: number; added: number; further?: true } | { state: Unopened };
/** `closed`: the file is there and could not be opened or read, mostly for want of permission. */
type Unopened = "gone" | "changed" | "closed";
export interface Found { hits: Hit[]; total: number; page: number; pages: number; coverage: Coverage; notes: Masked[] }
export type Opened = { source: Masked } & (
  | { state: "read"; place: Masked; session: Masked; title: Masked; page: number; pages: number; text: Masked; notHere: Masked[] }
  /** `none` is also the answer for a session another scope holds: the two must not be told apart. */
  | { state: "none" | Unopened });

/** One message, or a piece of one, as it is shown; `piece`: of the words that opened the stretch. `own`: the agent's words. */
interface Item extends Part { head: Masked; piece?: "said" | "command" | "pasted"; own?: true }
type Shown = { rows: (Row | null | undefined)[]; hash: string; items: Item[]; notHere: Masked[] };
const textOf = (row: Row): string => text(row.timestamp) || text(record(row.attachment)?.timestamp);
const PAGE_BYTES = 64 * 1024, WORDS = 300;
const SESSION = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/, AGENT = /agent-[A-Za-z0-9_-]{1,80}/;
const PLACE = new RegExp(`^claude:(${SESSION.source})(?:/(${AGENT.source}))?:(\\d{1,15})-(\\d{1,15}):([0-9a-f]{12})$`);
const place = (entry: Entry, stretch: Pick<Stretch, "start" | "end" | "hash">): Masked => vouched(`claude:${entry.session}${entry.agent ? `/${entry.agent}` : ""}:${stretch.start}-${stretch.end}:${stretch.hash.slice(0, 12)}`, PLACE);
/** The folder is covered like any text; the file name is a session or agent number the catalogue only takes in that form. */
const fileOf = (entry: Entry): Masked => join(entry.file.split("/").map(part => vouched(part, new RegExp(`(?:${SESSION.source}|${AGENT.source})(?:\\.jsonl)?`))), "/");

export class Traces {
  private readonly catalog: Catalog;
  private readonly limits: Limits;
  private readonly clock: Intl.DateTimeFormat;
  constructor(private readonly config: TraceConfig, private readonly scope: TraceScope, limits: Partial<Limits> = {}, now?: () => Date) {
    this.catalog = new Catalog(config, scope, limits, now);
    this.limits = { ...LIMITS, ...limits };
    this.clock = new Intl.DateTimeFormat("sv-SE", { timeZone: config.timeZone, dateStyle: "short", timeStyle: "medium" });
  }

  /** Takes in what is new, one round at a time. `coverage.waiting` above zero means another round is due. */
  refresh(): Promise<Coverage> { return this.catalog.refresh(); }

  async find(query: FindQuery): Promise<Found> {
    const jobs = [query.pr, query.branch, query.task].filter(value => value !== undefined).length;
    if (jobs > 1) throw new TraceError("PR、分支、任务一次只问一样");
    if (!jobs && !query.who && !query.from && !query.to && !query.saidBy) throw new TraceError("要说清查什么：一件活、一个人，或一段时间");
    const from = query.from === undefined ? "" : instant(query.from, this.config.timeZone, false), to = query.to === undefined ? "9" : instant(query.to, this.config.timeZone, true);
    if (from > to) throw new TraceError("开始的时间比结束的晚");
    const coverage = await this.refresh(), notes: Masked[] = [], judge = this.judge(query, notes);
    if (query.who !== undefined && !query.who.trim()) throw new TraceError("没写是谁");
    const asked = query.who?.trim().toLowerCase(), owner = asked === "使用者" || asked === "owner", who = owner ? undefined : asked, saidBy = query.saidBy ?? (owner ? "owner" : undefined);
    const titles = new Map(this.catalog.all().filter(entry => !entry.agent && entry.title).map(entry => [entry.session, entry.title!])), titleOf = (entry: Entry): string => entry.title ?? titles.get(entry.session) ?? "";
    if (query.answers && saidBy !== "owner") throw new TraceError("只有使用者说的才看得到怎么答的，加 --said-by owner");
    const has = query.has?.trim().toLowerCase(); if (has === "") throw new TraceError("没写要挑哪个词");
    let picked: Picked[] = [];
    for (const entry of this.catalog.all()) for (const stretch of entry.stretches) {
      if (owner && stretch.speaker !== "owner") continue;
      if (saidBy ? stretch.speaker !== saidBy || stretch.from < from || stretch.from > to : stretch.to < from || stretch.from > to) continue;
      if (who && !matchesWho(entry, stretch, titleOf(entry), who)) continue;
      const how = judge(stretch); if (how === undefined) continue;
      picked.push({ entry, stretch, how, copies: 0, others: [] });
    }
    picked = withoutCopies(picked, Boolean(saidBy)).sort((a, b) => a.stretch.from < b.stretch.from ? -1 : a.stretch.from > b.stretch.from ? 1 : 0);
    if (saidBy === "owner") picked = await this.once(picked);
    if (jobs && coverage.crowded) notes.push(join([fixed("有 "), count(coverage.crowded), fixed(" 段提到的活太多，每样只记了前 40 个，这里可能漏")], ""));
    const stale: { entry: Entry; stretch: Stretch }[] = [];
    if (has) {
      const holding: Picked[] = [], shut = { gone: 0, changed: 0, closed: 0 };
      for (const item of picked) { const found = await this.withWords(item, stale, has); if (found?.words?.state === "read") holding.push(found); else if (found?.words) shut[found.words.state]++; }
      picked = holding; notes.push(fixed("按词只比开口那句话（说的、引的、敲的命令和贴的），拿遮过的字比，后面的对话没搜"));
      const why = ([["gone", fixed(" 段的原文件没了")], ["changed", fixed(" 段的原文变过（再找一次就有）")], ["closed", fixed(" 段的原文件打不开")]] as const).filter(([state]) => shut[state]).map(([state, words]) => join([count(shut[state]), words], ""));
      if (why.length) notes.push(join([fixed("另有 "), join(why, "，"), fixed("，没法挑，没列")], ""));
    }
    const perPage = query.all ? Math.max(1, picked.length) : Math.min(Math.max(1, Math.trunc(query.perPage ?? 50)), 500), pages = Math.max(1, Math.ceil(picked.length / perPage)), page = Math.min(Math.max(1, Math.trunc(query.page ?? 1)), pages);
    const hits: Hit[] = [], folders = [...new Set(this.scope.folders.map(folder => folder.path))];
    for (const item of picked.slice((page - 1) * perPage, page * perPage)) {
      const { entry, stretch, how, copies, words, times } = (query.words || query.answers) && !item.words ? await this.withWords(item, stale) : item;
      const answer = query.answers && words?.state === "read" ? await this.answerTo(entry, stretch.start) : undefined;
      hits.push({ place: place(entry, stretch), file: fileOf(entry), ...(folders.length > 1 ? { folder: folders.indexOf(entry.folder) + 1 } : {}), session: vouched(entry.session, SESSION), title: mask(titleOf(entry)), from: this.time(stretch.from), to: this.time(stretch.to), speaker: stretch.speaker,
        ...(stretch.by || stretch.byId ? { by: mask(stretch.by || stretch.byId!) } : {}), mayBeFromLink: stretch.link === true, how, bytes: stretch.end - stretch.start, copies, growing: entry.growing === true && stretch === entry.stretches.at(-1),
        gone: Boolean(entry.gone), subagent: Boolean(entry.agent), ...(words ? { words } : {}), ...(times ? { times } : {}), ...(answer ? { answer } : {}) });
    }
    for (const { entry, stretch } of stale) await this.lookAgain(entry, stretch.start, stretch.end, stretch.hash); // Not before: the stretches after it are still to be opened, and go by where the one ahead of them stands.
    return { hits, total: picked.length, page, pages, coverage, notes };
  }

  /** Opens one place: the original lines, covered, or why they cannot be given. */
  async read(where: string, page = 1): Promise<Opened> {
    const wanted = PLACE.exec(where.trim());
    if (!wanted) throw new TraceError("位置写得不对，照 find 给的原样贴过来");
    await this.refresh();
    const [, session, agent, start, end, hash] = wanted as unknown as [string, string, string | undefined, string, string, string];
    const entries = this.catalog.all().filter(entry => entry.session === session && entry.agent === agent);
    if (!entries.length) return { source: SOURCE, state: "none" };
    let state: Unopened = "gone";
    for (const entry of entries) {
      const opened = await this.open(entry, Number(start), Number(end), hash);
      if (typeof opened === "string") { if (opened === "changed") await this.lookAgain(entry, Number(start), Number(end), hash); if (state !== "changed" && opened !== "gone") state = opened; continue; }
      const { rows, items, notHere } = opened, pages = pagesOf(join(items.map(item => join([item.head, item.text], "\n")), "\n\n"), PAGE_BYTES), number = Math.min(Math.max(1, Math.trunc(page)), pages.length);
      return { source: SOURCE, state: "read", place: vouched(where.trim(), PLACE), session: vouched(entry.session, SESSION), title: mask(entry.title ?? "", knownIn(rows)), page: number, pages: pages.length, text: pages[number - 1]!, notHere };
    }
    return { source: SOURCE, state };
  }

  // -------------------------------------------------------------- the original

  /** One stretch, read and covered, or why not. One file that cannot be read does not take the answer about the others with it. */
  private async open(entry: Entry, start: number, end: number, hash: string, ahead?: number): Promise<Shown | Unopened> {
    try { const rows = await this.original(entry, start, end, hash); return rows === "changed" ? rows : { ...rows, ...await this.show(rows.rows, entry, start, end, ahead) }; }
    catch (error) { if (!code(error)) throw error; return isGone(error) ? "gone" : "closed"; }
  }
  /** The catalogue still holds a place that changed, so it is the catalogue that has to look again; otherwise asking anew would give the same place for ever. */
  private async lookAgain(entry: Entry, start: number, end: number, hash: string): Promise<void> { if (entry.stretches.some(item => item.start === start && item.end === end && item.hash.startsWith(hash))) await this.catalog.again(entry); }

  /** The lines between two bytes, only when they are still the ones the place was made from. */
  private async original(entry: Entry, start: number, end: number, hash: string): Promise<{ rows: (Row | null | undefined)[]; hash: string } | "changed"> {
    const handle = await openRecord(joinPath(entry.folder, entry.file));
    try {
      if ((await handle.stat()).size < end || end <= start) return "changed";
      const seen = createHash("sha256"), rows: (Row | null | undefined)[] = [];
      const stop = await walkLines(handle, start, end, this.limits, (line, _, tooLong) => { seen.update(line); rows.push(tooLong ? undefined : rowOf(line)); return true; });
      const found = seen.digest("hex"); return stop === end && found.startsWith(hash) ? { rows, hash: found } : "changed";
    } finally { await handle.close(); }
  }

  private withWords(item: Picked, stale: Pick<Picked, "entry" | "stretch">[]): Promise<Picked>;
  private withWords(item: Picked, stale: Pick<Picked, "entry" | "stretch">[], has: string): Promise<Picked | null>;
  /** With its words, or those of the first of its copies that opens; null when they do not hold `has`. What changed is left in `stale`. */
  private async withWords(item: Picked, stale: Pick<Picked, "entry" | "stretch">[], has = ""): Promise<Picked | null> {
    let shut: Words | undefined;
    for (const one of [item, ...item.others]) {
      const words = await this.words(one.entry, one.stretch, has); if (!words) return null;
      if (words.state === "read") return { ...one, copies: item.copies, words };
      if (words.state === "changed") stale.push(one); shut ??= words;
    }
    return { ...item, words: shut! };
  }
  private words(entry: Entry, stretch: Stretch): Promise<Words>;
  private words(entry: Entry, stretch: Stretch, has: string): Promise<Words | null>;
  /** The first words of a stretch; null when `has` is asked for and is not in what may be seen of them. */
  private async words(entry: Entry, stretch: Stretch, has = ""): Promise<Words | null> {
    const opened = await this.open(entry, stretch.start, stretch.end, stretch.hash.slice(0, 12));
    if (typeof opened === "string") return { state: opened };
    const first = opened.rows[0] ? openingOf(opened.rows[0], Boolean(entry.agent)) : null, { pieces } = partsOf(first?.text ?? ""), added = pieces.reduce((sum, piece) => sum + (piece.kind === "added" ? piece.text.length : 0), 0);
    const of = (kind: Item["piece"]): Masked[] => opened.items.filter(item => item.piece === kind).map(item => trimmed(item.text)).filter(item => item), heads = (items: Masked[]): Masked[] => items.map(item => cut(item, WORDS));
    const { quotes, rest: said } = quotedIn(opened.items.find(item => item.piece === "said")?.text ?? fixed("")), commands = of("command"), pastes = of("pasted"), whole = [said, ...quotes, ...commands, ...pastes];
    if (has && !whole.some(item => holds(item, has))) return null;
    return { state: "read", said: cut(said, WORDS), quotes: heads(quotes), commands: heads(commands), pastes: heads(pastes), pasted: pastes.reduce((sum, item) => sum + item.length, 0), added, ...(has && !heads(whole).some(item => holds(item, has)) ? { further: true as const } : {}) };
  }

  /** The lines from `start` on, for as long as `each` asks for more. Gives back where it stopped. */
  private async follow(entry: Entry, start: number, each: (row: Row, at: number) => boolean): Promise<number> {
    const handle = await openRecord(joinPath(entry.folder, entry.file));
    // To the end of the file, not of the catalogue, which may not have taken in the rest yet.
    try { return await walkLines(handle, start, (await handle.stat()).size, this.limits, (line, at, tooLong) => { const row = tooLong ? null : rowOf(line); return !row || each(row, at); }); }
    finally { await handle.close(); }
  }

  /** How the owner's words at `start` were answered. Given from the stretch the answer is in, covered as when that one is opened. */
  private async answerTo(entry: Entry, start: number): Promise<Answer> {
    const turn = new Turn(start), closed = (): Answer => ({ state: "closed", ...turn.told }); let stop: number;
    try { stop = await this.follow(entry, start, (row, at) => turn.follow(row, at)); } catch (error) { if (!code(error)) throw error; return closed(); }
    if (!turn.last) return { state: "none", ...turn.told };
    const { from, to = stop, ahead } = turn.last, opened = await this.open(entry, from, to, "", ahead), words = typeof opened === "string" ? undefined : opened.items.findLast(item => item.own && item.text.trim())?.text;
    if (!words) return closed();
    // As far as was just read: the file may have grown since the catalogue took it in. Not for one that begins after that: the catalogue could not tell what stands ahead of it.
    const known = entry.stretches.find(item => item.start === from), elsewhere = typeof opened === "string" || !known || (from === start && known.end === to) ? {} : { place: place(entry, { start: from, end: to, hash: opened.hash }) };
    return { state: "said", text: cut(trimmed(words), WORDS), ...elsewhere, ...turn.told };
  }

  /** The owner's words sent again right away, to the letter, before anything was said back, count once: the last of them, which the work went on from. `picked` goes by time. */
  private async once(picked: Picked[]): Promise<Picked[]> {
    const found = new Map(picked.map(item => [item.stretch, item])), again = new Set<Picked>();
    for (const item of picked) {
      const { entry, stretch } = item, ahead = found.get(entry.stretches[entry.stretches.indexOf(stretch) - 1]!);
      if (ahead && await this.sentAgain(entry, ahead.stretch, stretch)) { item.times = (ahead.times ?? 1) + 1; again.add(ahead); }
    }
    return picked.filter(item => !again.has(item));
  }
  private async sentAgain(entry: Entry, one: Stretch, next: Stretch): Promise<boolean> {
    const first = async (start: number): Promise<Row | undefined> => { let found: Row | undefined; await this.follow(entry, start, row => { found = row; return false; }); return found; };
    try {
      const [a, b] = [await first(one.start), await first(next.start)]; if (!a || !b || !sameWords(a, b)) return false;
      let spoke = false; await this.follow(entry, one.start, (row, at) => at < next.start && !(spoke = speaks(row))); return !spoke;
    } catch (error) { if (!code(error)) throw error; return false; }
  }

  /** `before`: where the stretch ahead begins, when the catalogue may not hold it yet. The messages right before a stretch, back to the last words said, and the first one after it: a question on one side tells what a bare answer on the other is. */
  private async around(entry: Entry, start: number, end: number, before?: number): Promise<{ ahead: Item[]; next: Item[] }> {
    const ahead: Item[] = [], next: Item[] = [], from = before ?? entry.stretches.find(item => item.start < start && item.end >= start)?.start ?? start;
    const seen = (row: Row | null | undefined): Item[] => this.lay([row], Boolean(entry.agent)).items, handle = await openRecord(joinPath(entry.folder, entry.file));
    try {
      // To the end of the file, not of the catalogue: while records are still being taken in, the words after the last stretch are not in it yet. The first ones said end the look.
      const to = entry.stretches.find(item => item.start <= end && item.end > end)?.end ?? (await handle.stat()).size; // A place given while the file was growing ends inside what is one stretch by now.
      if (to > end) await walkLines(handle, end, to, this.limits, (line, _where, tooLong) => { next.push(...tooLong ? [] : seen(rowOf(line))); return !next.length; });
      for (let size = 256 * 1024, at = start; at > from && !ahead[0]?.words; size *= 4) {
        at = Math.max(from, start - size); const rows: (Row | null | undefined)[] = []; ahead.length = 0;
        await walkLines(handle, at, start, this.limits, (line, where, tooLong) => { if (where > at || at === from) rows.push(tooLong ? undefined : rowOf(line)); return true; });
        while (rows.length && !ahead[0]?.words) { const items = seen(rows.pop()); ahead.unshift(...items.slice(Math.max(0, items.findIndex(item => item.words)))); }
      }
      return { ahead, next };
    } finally { await handle.close(); }
  }

  /** The messages of a stretch as they may be seen, and what is not shown. */
  private async show(rows: (Row | null | undefined)[], entry: Entry, start: number, end: number, before?: number): Promise<{ items: Item[]; notHere: Masked[] }> {
    const { items, notHere } = this.lay(rows, Boolean(entry.agent)), { ahead, next } = await this.around(entry, start, end, before), covered = coverTogether(items, ahead, next);
    // Covered in the order written; listed with what was said first, in one, then what was pasted, then what the host added.
    const listed: Item[] = [], shown = items.map((item, i): Item => ({ ...item, text: covered[i]! }));
    for (let i = 0, end; i < shown.length; i = end) {
      const { of } = shown[i]!; for (end = i + 1; of !== undefined && shown[end]?.of === of;) end++;
      const pieces = shown.slice(i, end), said = pieces.filter(piece => piece.piece === "said");
      if (said[0]) listed.push({ ...said[0], text: join(said.map(piece => piece.text), "\n\n") }); listed.push(...pieces.filter(piece => piece.piece !== "said"));
    }
    return { items: listed, notHere };
  }

  private lay(rows: (Row | null | undefined)[], subagent: boolean): { items: Item[]; notHere: Masked[] } {
    const known = knownIn(rows), items: Item[] = []; let broken = 0, thoughts = 0, others = 0, strange = 0;
    const put = (row: Row, who: Masked, text: Masked, more: Omit<Item, "head" | "text"> = {}): void => { if (text) items.push({ head: join([fixed("["), this.time(textOf(row)), fixed("] "), who, fixed("：")], ""), text, ...more }); };
    const results = (row: Row, content: unknown): void => { for (const block of blocks(content)) if (block.type === "tool_result") put(row, block.is_error === true ? fixed("工具报错") : fixed("工具给回的"), resultOf(block.content, known) || fixed("（没有字）"), { answers: text(block.tool_use_id) }); };
    for (const row of rows) {
      if (row === undefined) { broken++; continue; }
      if (row === null) { others++; continue; }
      const content = record(row.message)?.content, opening = openingOf(row, subagent);
      if (opening) {
        const { pieces } = partsOf(opening.text), images = Array<Masked>(blocks(contentOf(row)).filter(block => block.type === "image").length).fill(IMAGE), last = pieces.findLastIndex(piece => piece.kind === "said");
        const name = opening.by || opening.byId, who = join([SPEAKERS[opening.speaker], ...(name ? [fixed("「"), cut(mask(name, known), 80), fixed("」")] : []), ...(opening.mayBeFromLink ? [fixed("（可能是从链接带进来的）")] : [])], "");
        strange += blocks(contentOf(row)).filter(block => !["text", "image", "tool_result"].includes(text(block.type))).length;
        results(row, content);
        if (last < 0) put(row, who, join(images, "\n"), { piece: "said", words: true, of: row });
        pieces.forEach(({ kind, before, text }, i) => {
          const shown = kind === "command" ? maskPart(text, known, true) : maskAfter(before, text, known), typed = pieces.some(piece => piece.kind === "command");
          if (kind === "said") put(row, who, join([shown, ...(i === last ? images : [])].filter(piece => piece), "\n"), { piece: kind, words: true, of: row });
          else if (kind === "command") put(row, join([who, fixed("敲的命令")], ""), shown, { piece: kind, words: true, of: row, call: "typed" });
          else if (kind === "pasted") put(row, join([who, fixed("贴进来的")], ""), shown, { piece: kind, of: row });
          else put(row, fixed("系统加进这句话里的"), shown, { of: row, ...(typed ? { answers: "typed" } : {}) });
        });
      } else if (row.type === "user" && row.isCompactSummary === true) put(row, fixed("压缩上下文写的摘要，不算谁说的"), maskPart(wordsOf(content), known));
      else if (row.type === "user") {
        const words = wordsOf(content); if (words) put(row, fixed("系统"), maskPart(words, known));
        results(row, content);
        for (const block of blocks(content)) if (block.type === "image") put(row, fixed("系统"), IMAGE); else if (block.type !== "text" && block.type !== "tool_result") strange++;
      } else if (row.type === "assistant") for (const block of typeof content === "string" ? [{ type: "text", text: content }] as Row[] : blocks(content)) {
        if (block.type === "text") put(row, fixed("智能体"), maskPart(text(block.text), known), { words: true, ...(ownWords(row) ? { own: true as const } : {}) });
        else if (block.type === "tool_use") put(row, join([fixed("用工具 "), mask(text(block.name))], ""), maskValue(block.input, known) || fixed("（没有参数）"), { call: text(block.id) });
        else if (block.type === "redacted_thinking" || (block.type === "thinking" && text(block.thinking))) thoughts++;
        else if (block.type !== "thinking") strange++;
      } else others++;
    }
    const notHere: Masked[] = [];
    if (thoughts) notHere.push(join([count(thoughts), fixed(" 段思考没给")], ""));
    if (others) notHere.push(join([count(others), fixed(" 行是桌面自己记的（环境、用量、状态），没列")], ""));
    if (strange) notHere.push(join([count(strange), fixed(" 块内容不认得，没列")], ""));
    if (broken) notHere.push(join([count(broken), fixed(" 行坏了，读不出来")], ""));
    return { items, notHere };
  }

  // -------------------------------------------------------------- which stretches

  private judge(query: FindQuery, notes: Masked[]): (stretch: Stretch) => Hit["how"] | undefined {
    if (query.task !== undefined) {
      const task = query.task.trim().toLowerCase(); if (!/^[0-9a-f]{8}[0-9a-f-]{0,28}$/.test(task)) throw new TraceError("任务编号至少写前 8 位");
      notes.push(fixed("本机命令不连实例，只能找到提到这个编号、旁边又写着“任务”的段；它的 PR 和分支要另外查"));
      return stretch => stretch.tasks?.some(item => item.startsWith(task) || task.startsWith(item)) ? "named" : undefined;
    }
    if (query.branch !== undefined) {
      const branch = asKept(query.branch.trim()); if (!branch) throw new TraceError("没写是哪条分支");
      const inTree = this.treesFor(new Set([branch]));
      return stretch => stretch.workedBranches?.includes(branch) || inTree(stretch) ? "worked" : stretch.branches?.includes(branch) ? "named" : undefined;
    }
    if (query.pr === undefined) return () => null;
    const asked = /^(?:([\w.-]+\/[\w.-]+)?#)?(\d{1,6})$/.exec(query.pr.trim()); if (!asked) throw new TraceError("PR 写成 7 或 owner/name#7");
    const same = (item: string): boolean => { const [repository, number] = item.split(" ")[0]!.split("#"); return Number(number) === Number(asked[2]) && (!asked[1] || !repository || repository.toLowerCase() === asked[1].toLowerCase() || repository === asKept(asked[1])); };
    const branches = new Set<string>();
    for (const entry of this.catalog.all()) for (const stretch of entry.stretches) for (const link of stretch.linkedPrs ?? []) if (same(link)) {
      const [, branch, tree] = link.split(" "), found = branch !== "-" ? branch : this.madeFor(tree ?? "-", stretch.from); if (found) branches.add(found);
    }
    if (asked[1]) notes.push(fixed("只写了号、没写仓库的也算进来了"));
    if (!branches.size) notes.push(fixed("认不出这个 PR 是哪条分支，“就在干这件”会少；知道分支名就按分支再查一次"));
    const inTree = this.treesFor(branches), any = (list: readonly string[] | undefined): boolean => list?.some(item => branches.has(item)) ?? false;
    return stretch => stretch.linkedPrs?.some(same) || stretch.workedPrs?.some(same) || any(stretch.workedBranches) || inTree(stretch) ? "worked" : stretch.prs?.some(same) || any(stretch.branches) ? "named" : undefined;
  }

  /** Every time a worktree was made for a branch, oldest first. A folder name can be used again for another branch. */
  private made(): { tree: string; branch: string; at: string }[] {
    return this.catalog.all().flatMap(entry => entry.stretches.flatMap(stretch => (stretch.made ?? []).map(item => { const [tree, branch] = item.split(" "); return { tree: tree!, branch: branch!, at: stretch.from }; }))).sort((a, b) => a.at < b.at ? -1 : 1);
  }
  private madeFor(tree: string, at: string): string | undefined { return this.made().filter(item => item.tree === tree && item.at <= at).at(-1)?.branch; }
  private treesFor(branches: ReadonlySet<string>): (stretch: Stretch) => boolean {
    const made = this.made(), spans = made.flatMap((item, i) => branches.has(item.branch) ? [{ tree: item.tree, from: item.at, to: made.slice(i + 1).find(next => next.tree === item.tree && next.branch !== item.branch)?.at ?? "9" }] : []);
    return stretch => stretch.trees?.some(tree => spans.some(span => span.tree === tree && stretch.from >= span.from && stretch.from < span.to)) ?? false;
  }

  private time(value: string): Masked { const at = Date.parse(value); return Number.isNaN(at) ? fixed("没写时间") : vouched(this.clock.format(at), /[\d :-]{16,24}/); }
}

export const SPEAKERS: Readonly<Record<Speaker, Masked>> = { owner: fixed("使用者"), session: fixed("别的会话"), system: fixed("系统"), unclear: fixed("分不清是谁") };

function resultOf(content: unknown, known: ReturnType<typeof knownIn>): Masked {
  if (typeof content === "string") return maskPart(content, known);
  return join(blocks(content).map(block => block.type === "text" ? maskPart(text(block.text), known) : block.type === "image" ? IMAGE : maskValue(block, known)), "\n");
}

function matchesWho(entry: Entry, stretch: Stretch, title: string, who: string): boolean {
  return (who.length >= 8 && entry.session.startsWith(who)) || [title, stretch.by, stretch.byId].some(name => name?.toLowerCase().includes(who) ?? false);
}

/** Whether the words may be seen to hold `has`, in small letters. Our own marks are no one's words, and what stands on either side of one does not stand together. */
const holds = (words: Masked, has: string): boolean => words.replaceAll(COVER, "\n").replaceAll(IMAGE, "\n").replaceAll(UNSHOWN, "\n").toLowerCase().includes(has);

type Picked = { entry: Entry; stretch: Stretch; how: Hit["how"]; copies: number; others: Picked[]; words?: Words; times?: number };
/** A forked session starts with a copy of the old lines. The same words count once; a copy the session then went on from is still its own stretch of work. */
function withoutCopies(picked: Picked[], wordsOnly: boolean): Picked[] {
  const kept = new Map<string, Picked>(), out: Picked[] = [];
  for (const item of [...picked].sort((a, b) => Number(Boolean(a.entry.gone)) - Number(Boolean(b.entry.gone)) || Number(Boolean(a.stretch.copied)) - Number(Boolean(b.stretch.copied)))) {
    if (!item.stretch.opened) { out.push(item); continue; }
    const key = wordsOnly ? item.stretch.opened : `${item.stretch.opened} ${item.stretch.last ?? ""}`, first = kept.get(key);
    if (first) { first.copies++; first.others.push(item); } else { kept.set(key, item); out.push(item); }
  }
  return out;
}

/** `2026-12-26`, `2026-12-26 07:13` in the configured zone, or a full instant with its own offset. A bare day ends at its last moment. */
export function instant(value: string, timeZone: string, end: boolean): string {
  const text = value.trim(), full = /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/.test(text), local = /^(\d{4})-(\d\d)-(\d\d)(?:[ T](\d\d):(\d\d)(?::(\d\d))?)?$/.exec(text);
  const bad = (): never => { throw new TraceError("时间写成 2026-12-26 或 2026-12-26 07:13"); };
  if (full) { const at = Date.parse(text); return Number.isNaN(at) ? bad() : new Date(at).toISOString(); }
  if (!local) return bad();
  const [, year, month, day, hour, minute, second] = local, whole = hour === undefined;
  const wall = Date.UTC(Number(year), Number(month) - 1, Number(day), whole && end ? 23 : Number(hour ?? 0), whole && end ? 59 : Number(minute ?? 0), whole && end ? 59 : Number(second ?? (end ? 59 : 0)), end ? 999 : 0);
  if (new Date(wall).toISOString().slice(0, 10) !== `${year}-${month}-${day}` || Number(hour ?? 0) > 23 || Number(minute ?? 0) > 59) return bad();
  const shift = (at: number): number => { const p = Object.fromEntries(new Intl.DateTimeFormat("en", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(at).map(part => [part.type, Number(part.value)])); return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!) - Math.trunc(at / 1000) * 1000; };
  const first = wall - shift(wall);
  return new Date(wall - shift(first)).toISOString();
}
