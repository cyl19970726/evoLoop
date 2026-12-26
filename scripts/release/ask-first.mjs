// What only the owner may let through, for a Task that goes by itself (docs/development/merge-architecture-review.md, 自动走的任务).
// Four places are read. One that says so is enough, and one that cannot be made out counts as saying so.
import { createHash } from "node:crypto";
import { cliWrite } from "./merge-cli-write.mjs";

/**
 * Files whose change is the owner's to allow, per repository. The table comes with the installed program, so a pull request cannot
 * change the copy that judges it. A repository with no table never goes by itself.
 */
const askFirst = {
  "cyl19970726/evoloop": [
    // The service says which Tasks handed a pull request in and what the review wrote of the checks: the gate goes by its word.
    ["关卡自己", /^(?:bin\/(?:merge-gate|release)(?:$|\/)|scripts\/release\/|apps\/coordinator\/src\/merge-review\.ts$)/i],
    ["手册页", /^\.agents\/skills\/method-/i],
  ],
};

/**
 * What a reader of the description surely sees, and everything else: code, comments, and what stands behind one that may not have ended.
 * A line that clears has to be seen; one that asks counts wherever it stands, so nothing here has to be told apart exactly.
 */
function readLines(body) {
  const seen = [], maybe = [];
  let fence = null, comment = false;
  for (let line of body.split(/\r\n|\r|\n/)) {
    if (comment) {
      const end = line.indexOf("-->");
      maybe.push(end < 0 ? line : line.slice(0, end));
      if (end < 0) continue;
      comment = false; line = line.slice(end + 3);
    }
    const [, room, mark, after] = /^([ \t]*)(`{3,}|~{3,})(.*)$/.exec(line) ?? [];
    if (fence) {
      if (mark?.[0] === fence.mark[0] && mark.length >= fence.mark.length && room.length <= fence.room + 3 && !after.trim()) fence = null; else maybe.push(line);
      continue;
    }
    if (mark && !(mark[0] === "`" && after.includes("`"))) { fence = { mark, room: room.length }; continue; }
    for (;;) {
      // A `<!--` inside inline code is only written about.
      const start = line.replace(/(`+)(?!`).*?[^`]\1(?!`)/g, code => "x".repeat(code.length)).indexOf("<!--");
      if (start < 0) break;
      const end = line.indexOf("-->", start + 4);
      maybe.push(line.slice(start + 4, end < 0 ? undefined : end));
      if (end < 0) { comment = true; line = line.slice(0, start); break; }
      line = line.slice(0, start) + line.slice(end + 3);
    }
    (/^(?: {4}|\t)/.test(line) ? maybe : seen).push(line);
  }
  return { seen, maybe };
}
/** A line without the marks of a heading, a list, a quotation, code or bold. */
const plain = line => line.replace(/\s+/g, " ").replace(/\*\*|`/g, "").replace(/^(?: |#{1,6} |[-*+] |\d{1,3}[.、)]|>)*/, "").trim();
/** A yes is to these very words: what is too long to be shown whole carries a mark of the whole. */
const short = text => text.length > 300 ? `${text.slice(0, 280)}…（共 ${text.length} 字，全文记号 ${createHash("sha256").update(text).digest("hex").slice(0, 12)}）` : text;
/** The line each of the two is written on, the one way of writing it that clears, and the words that are otherwise asked about. */
const twoLines = [
  ["碰钱", /^碰钱 ?[：:]/, /^碰钱 ?[：:] ?没有[。.]?$/, /碰钱/, "spend"],
  ["退得回去", /^退得回去 ?[：:]/, /^退得回去 ?[：:] ?能[。.]?$/, /退[得不]回去/, "irreversible"],
];
/** The service takes a question of 4000 characters: what does not fit is counted and marked, so that a yes is to that as well. */
function fitting(facts) {
  let room = 2600;
  const kept = facts.findIndex(fact => (room -= fact.length + 12) < 0);
  return kept < 0 ? facts : [...facts.slice(0, kept), `还有 ${facts.length - kept} 条写不下：${short(facts.slice(kept).join("；"))}`];
}

/**
 * `body`: the pull request's description. `tested`: what its testers wrote. `relaxed`: what the architecture review says of the checks.
 * Returns why the owner is to be asked, one line each, with the category of the question; `unlisted` for a repository without a table.
 */
export function ownerQuestion({ repository, files, body, tested, relaxed, tables = askFirst }) {
  const table = tables[repository.toLowerCase()];
  if (!table) return { unlisted: true, facts: [], category: null };
  const facts = [], { seen, maybe } = readLines(body);
  let category = "irreversible";
  for (const [name, path] of table) {
    const touched = files.filter(file => path.test(file));
    if (touched.length) facts.push(`改了${name}：${short(touched.join("、"))}`);
  }
  for (const text of relaxed) if (!/^没有[。.]?$/.test(text)) facts.push(`架构审写的放松检查：${short(text || "空的")}`);
  for (const [name, line, clear, about, kind] of twoLines) {
    const found = [], asking = lines => lines.map(plain).filter(text => about.test(text) && !clear.test(text));
    if (!seen.some(text => line.test(plain(text)))) found.push(`PR 没写“${name}”那一行`);
    found.push(...asking([...seen, ...maybe]).map(text => `PR 写的${short(text)}`), ...asking(tested.flatMap(part => part.split(/\r\n|\r|\n/))).map(text => `试的人写的${short(text)}`));
    if (found.length && kind === "spend") category = kind;
    facts.push(...found);
  }
  return { facts: fitting([...new Set(facts.map(fact => fact.replace(/\s+/g, " ").trim()))]), category };
}

export const mayGo = "可以上线", leaveIt = "先不改";

export function stableId(parts) {
  const h = createHash("sha256").update(JSON.stringify(parts)).digest("hex");
  return [h.slice(0, 8), h.slice(8, 12), "8" + h.slice(13, 16), "a" + h.slice(17, 20), h.slice(20, 32)].join("-");
}
const refusedAs = error => {
  try { return JSON.parse(String(error.stderr).trim().split("\n").at(-1)).error; } catch { return null; }
};

const added = "新添的，";
/** One reason a line, so that the very words can be read back from what was asked. */
const factsOf = question => question.split("\n").flatMap(line => { const row = /^\d+\. (.+)$/.exec(line); return row ? [row[1].startsWith(added) ? row[1].slice(added.length) : row[1]] : []; });
const listed = (facts, more = []) => facts.map((fact, n) => `${n + 1}. ${more.includes(fact) ? added : ""}${fact}`).join("\n");

/**
 * Where the question stands. It is about one tried commit: main taken in afterwards asks nothing again, another commit asks anew. `heads`:
 * the tried commit, and every other that differs from it by main alone. Every question asked about any of them is read, also when nothing is to be asked any more: 先不改 holds until there is another commit,
 * whatever the description says by then, and a question that is still open is waited for. A yes counts for the very reasons it was
 * given, and for fewer of them; one that was not among them is asked about in another question.
 */
export function readAnswer(read, { project, repository, number, head, heads = [head], facts, owner }) {
  const asked = [];
  let next;
  for (const tried of heads) for (let round = 1; ; round++) {
    if (round > 50) throw Error("同一个提交问了太多次");
    const requestId = stableId(["merge-gate/ask-owner", project, repository, number, tried, owner, round]);
    let request;
    try { request = read(requestId); }
    catch (error) {
      if (error.status === 1 && refusedAs(error)?.status === 404) { next ??= requestId; break; }
      throw error;
    }
    if (request.id !== requestId || request.projectId !== project || request.requestedFrom !== owner) throw Error("读到的问题不是问所有者的这一条");
    if (request.state !== "withdrawn" && request.state !== "expired") asked.push({ ...request, facts: factsOf(request.question) });
  }
  // The one who was asked answered, and with one of the two answers it was given.
  const answered = asked.filter(request => request.state === "answered"), own = request => request.answeredBy === owner && !request.answerRelay;
  const no = answered.find(request => own(request) && request.answer === leaveIt);
  if (no) return { state: "no", requestId: no.id, asked: no.facts };
  const unclear = answered.find(request => !own(request) || request.answer !== mayGo);
  if (unclear) return { state: "unclear", requestId: unclear.id, answer: unclear.answer };
  const covers = request => facts.every(fact => request.facts.includes(fact)), open = asked.find(request => request.state !== "answered");
  if (open && covers(open)) return { state: "open", requestId: open.id };
  if (!open && !facts.length) return { state: "none" };
  if (!open && answered.some(covers)) return { state: "yes" };
  return { state: "unasked", requestId: next, before: open?.id ?? null, more: asked.length ? facts.filter(fact => !asked.some(request => request.facts.includes(fact))) : [] };
}

/** The operation of the next try, null when one was applied: one the service has confirmed as refused is answered with the same refusal for ever. */
function nextTry(cli, project, step) {
  for (let n = 0; n < 200; n++) {
    const operationId = stableId([...step, n]);
    let row;
    try { row = cli("get", `/api/projects/${project}/operations/${operationId}`); }
    catch (error) {
      if (error.status === 1 && refusedAs(error)?.status === 404) return operationId;
      throw error;
    }
    if (row?.projectId !== project || row.id !== operationId || row.result?.operationId !== operationId) throw Error("提问的操作回执与原命令不符");
    if (row.result.status !== "rejected") return row.result.status === "applied" ? null : operationId;
  }
  throw Error("一直被拒，不再试");
}

/**
 * Asks, once for the same reasons. What was asked before about this commit and is still open is taken back first; what was answered
 * cannot be, and stays as it was. After 先不改 the Leader is told, once, and decides whether to change it or to give it up.
 */
export function sendQuestion(cli, { project, repository, number, title, head, taskId, facts, category, owner, leader, state, requestId, before, more, asked }) {
  const run = (step, command) => {
    const operationId = nextTry(cli, project, [requestId, ...step]);
    if (!operationId) return;
    const receipt = cliWrite(cli, { projectId: project, operationId, ...command });
    if (receipt?.status !== "applied") throw Error(receipt?.code ?? "没有回执");
  };
  const about = `${repository}#${number} ${head.slice(0, 8)}`, called = title.replace(/\s+/g, " ").slice(0, 120);
  if (state === "no") {
    if (!leader) throw Error("开发实例未配置统筹通知接收身份");
    return run(["leader"], { type: "decision.request.create", requestId: stableId([requestId, "leader-request"]), requestedFrom: leader, taskId,
      subject: `使用者说先不改 · ${about}`, options: [], question: `「${called}」没有合并。这个提交停在这里，改 PR 说明也不会再问。请定：改了再交，还是取消这件任务。当时问的是：\n${listed(asked)}` });
  }
  if (before) {
    const last = cli("get", `/api/projects/${project}/decision-requests/${before}`);
    if (["open", "pending_recipient"].includes(last.state)) run(["withdraw", last.version], { type: "decision.request.withdraw",
      requestId: last.id, expectedVersion: last.version, reason: "同一个提交又多了一条原因，另问了一条" });
  }
  run(["create"], { type: "decision.request.create", requestId, requestedFrom: owner, taskId, category,
    subject: `能不能合并 · ${about}`, options: [mayGo, leaveIt],
    question: `「${called}」试过了，检查也过了。合并前要你点头：\n${listed(facts, more)}` });
}

/** Asks when nothing else is missing. What cannot be asked is said, and stays unmerged. */
export async function askTheOwner(adapter, pr, result) {
  if (result.ask?.state !== "unasked" && result.ask?.state !== "no") return;
  try { await adapter.askOwner(pr, result.ask); }
  catch (error) { result.reasons.push(`问题没有发成：${error.message}`); }
}
