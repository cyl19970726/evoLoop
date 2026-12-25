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
    ["关卡自己", /^(?:bin\/(?:merge-gate|release)(?:$|\/)|scripts\/release\/)/i],
    ["手册页", /^\.agents\/skills\/method-/i],
  ],
};

/** The lines a reader of the description sees: what is commented out or stands in a code block is not said to anybody. */
const visibleLines = body => body.replaceAll("\r\n", "\n").replace(/<!--[^]*?(?:-->|$)/g, "")
  .replace(/^[ \t]*(```|~~~)[^]*?(?:^[ \t]*\1[^\n]*$|$(?![^]))/gm, "").split("\n");
/** What stands after `name：` on every line that begins so, without the marks of a list, a quotation, code or bold. */
const said = (lines, name) => lines.flatMap(line => {
  const text = line.slice(0, 4000).replace(/\s+/g, " ").replace(/\*\*|`/g, "").replace(/^(?: |[-*+] |\d{1,3}[.、)]|>)*/, "").trim();
  const rest = text.startsWith(name) ? /^ ?[：:](.*)$/.exec(text.slice(name.length)) : null;
  return rest ? [rest[1].trim()] : [];
});
const short = text => text.length > 300 ? text.slice(0, 299) + "…" : text;
const twoLines = [["碰钱", /^没有[。.]?$/, "spend"], ["退得回去", /^能[。.]?$/, "irreversible"]];

/**
 * `body`: the pull request's description. `tested`: what its tester wrote. `relaxed`: what the architecture review says of the checks.
 * Returns why the owner is to be asked, in at most three facts, with the category of the question; `unlisted` for a repository without a table.
 */
export function ownerQuestion({ repository, files, body, tested, relaxed, tables = askFirst }) {
  const table = tables[repository.toLowerCase()];
  if (!table) return { unlisted: true, facts: [], category: null };
  const checks = [], own = { spend: [], irreversible: [] };
  for (const [name, path] of table) {
    const touched = files.filter(file => path.test(file));
    if (touched.length) checks.push(`改了${name}：${touched.slice(0, 3).join("、")}${touched.length > 3 ? ` 等 ${touched.length} 个` : ""}`);
  }
  for (const text of relaxed) if (!/^没有[。.]?$/.test(text)) checks.push(`架构审写的放松检查：${short(text || "空的")}`);
  for (const [name, clear, category] of twoLines) {
    const lines = said(visibleLines(body), name);
    if (!lines.length) own[category].push(`PR 没写“${name}”那一行`);
    for (const text of lines) if (!clear.test(text)) own[category].push(`PR 写的${name}：${short(text || "空的")}`);
    for (const text of said(tested.flatMap(part => part.split(/\r?\n/)), name))
      if (!clear.test(text)) own[category].push(`试的人写的${name}：${short(text || "空的")}`);
  }
  const facts = [checks, own.spend, own.irreversible].map(lines => [...new Set(lines)].join("；")).filter(Boolean);
  return { facts, category: own.spend.length ? "spend" : "irreversible" };
}

export const mayGo = "可以上线", leaveIt = "先不改";

export function stableId(parts) {
  const h = createHash("sha256").update(JSON.stringify(parts)).digest("hex");
  return [h.slice(0, 8), h.slice(8, 12), "8" + h.slice(13, 16), "a" + h.slice(17, 20), h.slice(20, 32)].join("-");
}
const refusedAs = error => {
  try { return JSON.parse(String(error.stderr).trim().split("\n").at(-1)).error; } catch { return null; }
};

/**
 * Where the question stands. It is about one tried commit: main taken in afterwards asks nothing again, another commit asks anew.
 * A fact the last question did not name makes a new round, so that an answer never covers what its reader was not told.
 */
export function readAnswer(read, { project, repository, number, head, facts, owner }) {
  const key = ["merge-gate/ask-owner", project, repository, number, head, owner];
  for (let round = 0; round < 50; round++) {
    const requestId = stableId([...key, round]);
    let request;
    try { request = read(requestId); }
    catch (error) {
      if (error.status === 1 && refusedAs(error)?.status === 404) return { state: "unasked", requestId, round, before: round ? stableId([...key, round - 1]) : null };
      throw error;
    }
    if (request.id !== requestId || request.projectId !== project || request.requestedFrom !== owner) throw Error("读到的问题不是问所有者的这一条");
    if (request.state === "withdrawn" || request.state === "expired" || !facts.every(fact => request.question.includes(fact))) continue;
    if (request.state !== "answered") return { state: "open", requestId };
    // The one who was asked answered, and with one of the two answers it was given.
    if (request.answeredBy !== owner || request.answerRelay || ![mayGo, leaveIt].includes(request.answer))
      return { state: "unclear", requestId, answer: request.answer };
    return { state: request.answer === mayGo ? "yes" : "no", requestId };
  }
  throw Error("同一个提交问了太多次");
}

/**
 * Asks, once for the same facts. What was asked before about this commit and is still open is taken back first. After 先不改 the
 * Leader is told, once, and decides whether to change it or to give it up; the pull request stays where it is.
 */
export function sendQuestion(cli, { project, repository, number, title, head, taskId, facts, category, owner, leader, state, requestId, before }) {
  const operationId = (...step) => stableId([requestId, ...step]);
  const run = command => {
    const receipt = cliWrite(cli, { projectId: project, ...command });
    if (receipt?.status !== "applied") throw Error(receipt?.code ?? "没有回执");
  };
  const about = `${repository}#${number} ${head.slice(0, 8)}`, called = title.slice(0, 120);
  if (state === "no") {
    if (!leader) throw Error("开发实例未配置统筹通知接收身份");
    return run({ type: "decision.request.create", operationId: operationId("leader"), requestId: stableId([requestId, "leader-request"]), requestedFrom: leader, taskId,
      subject: `使用者说先不改 · ${about}`, options: [], question: `「${called}」没有合并。请定：改了再交，还是取消这件任务。当时问的是：\n${facts.join("\n")}` });
  }
  if (before) {
    const last = cli("get", `/api/projects/${project}/decision-requests/${before}`);
    if (["open", "pending_recipient"].includes(last.state)) run({ type: "decision.request.withdraw", operationId: operationId("withdraw", last.version),
      requestId: last.id, expectedVersion: last.version, reason: "同一个提交又多了一条原因，另问了一条" });
  }
  run({ type: "decision.request.create", operationId: operationId("create"), requestId, requestedFrom: owner, taskId, category,
    subject: `能不能合并 · ${about}`, options: [mayGo, leaveIt],
    question: `「${called}」试过了，检查也过了。合并前要你点头：\n${facts.map((fact, n) => `${n + 1}. ${fact}`).join("\n")}` });
}

/** Asks when nothing else is missing. What cannot be asked is said, and stays unmerged. */
export async function askTheOwner(adapter, pr, result) {
  if (result.ask?.state !== "unasked" && result.ask?.state !== "no") return;
  try { await adapter.askOwner(pr, result.ask); }
  catch (error) { result.reasons.push(`问题没有发成：${error.message}`); }
}
