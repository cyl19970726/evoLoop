import assert from "node:assert/strict";
import test from "node:test";
import type { CapabilityTrial } from "@evoloop/contracts/capabilities";
import { abilitiesOf, asksStanding, type RoleFacts, type RoleStanding, inChinese } from "../src/shared/abilities";

const came = (capability: string, outcome: string, day: string, reason = "") => ({ capability, outcome, code: "", reason, at: `2026-01-${day}T00:00:00.000Z` }) as CapabilityTrial["results"][number];
const opus = { provider: "claude", model: "opus" } as const;
const trial = (...results: CapabilityTrial["results"]) => ({ ...opus, results });
const skill = (name: string, description: string | null = null) => ({ name, description });
type Named = NonNullable<NonNullable<RoleFacts["skills"]>["mentioned"]>[number];
/** As `source:name`, the source left out where the settings do not say it. */
const named = (state: Named["state"], ...all: string[]) => all.map((one): Named => { const [name, source = null] = one.split(":").reverse(); return { name: name!, source: source as Named["source"], state }; });
const now = Date.parse("2026-01-02T12:00:00.000Z");
/** What the service still holds that it cannot do, with what it runs on. */
const stands = (...lacks: string[]): RoleStanding => ({ ...opus, lacks: lacks.map(capability => ({ capability, until: null })) as RoleStanding["lacks"] });
const facts = (more: Partial<RoleFacts> = {}): RoleFacts => ({ trials: [], skills: { skills: [], missing: [] }, needs: [], standing: stands(), ...more });
const table = (roles: Record<string, RoleFacts>, runtime: object | undefined = opus) =>
  abilitiesOf(Object.keys(roles).map(id => ({ id, roleId: id, ...runtime && { runtime: runtime as typeof opus } })), id => roles[id]!, now);
/** What stands in each column for one of them, by the name of the column. */
const marks = (of: ReturnType<typeof abilitiesOf>, id: string) => Object.fromEntries(of.columns.map((column, n) => [column.name, of.rows.find(row => row.id === id)!.cells[n]?.mark ?? null]));

test("what was tried and came out counts; what is wanted and is not there is told apart from what nobody wants of it", () => {
  const of = table({
    a: facts({ trials: [trial(came("see-images", "has", "02"), came("open-pages", "lacks", "02", "没有浏览器"))], needs: ["see-images", "open-pages"], standing: stands("open-pages") }),
    b: facts({ trials: [trial(came("open-pages", "lacks", "01", "没有浏览器"))], standing: stands("open-pages") }),
    c: facts({ needs: ["see-images"] }),
  });
  assert.deepEqual(of.columns.map(column => [column.name, column.kind, column.can]), [["看图", "general", 1], ["打开页面", "general", 0]], "only what somebody was tried at, or has to be able to do");
  assert.deepEqual(marks(of, "a"), { 看图: "can", 打开页面: "missing" });
  assert.deepEqual(marks(of, "b"), { 看图: null, 打开页面: "cannot" });
  assert.deepEqual(marks(of, "c"), { 看图: "untried", 打开页面: null });
  assert.deepEqual(of.rows.map(row => row.lacks), [["打开页面"], null, null], "nothing is said of one whose needs were not written, or not all tried");
  assert.deepEqual(of.rows[0]!.cells.map(cell => [cell?.at?.slice(8, 10), cell?.why]), [["02", undefined], ["02", "没有浏览器"]]);
});

test("one that has all it needs lacks nothing; tried with another model it is not tried", () => {
  const all = { trials: [trial(came("see-images", "has", "02"))], needs: ["see-images"] as RoleFacts["needs"] };
  assert.deepEqual(table({ a: facts(all) }).rows[0]!.lacks, []);
  const other = table({ a: facts(all) }, { provider: "claude", model: "kimi-k2" });
  assert.deepEqual(marks(other, "a"), { 看图: "untried" }); assert.equal(other.columns[0]!.can, null, "nobody was tried at it: that is not that nobody can"); assert.equal(other.rows[0]!.lacks, null);
  // Could not be tried just now: that says nothing of it.
  assert.deepEqual(marks(table({ a: facts({ trials: [trial(came("see-images", "unsure", "02"))], needs: ["see-images"] }) }), "a"), { 看图: "untried" });
});

test("a skill is a column of its own: with one that has it nobody has tried it, and one that names it without its being there lacks it", () => {
  const of = table({
    a: facts({ skills: { skills: [skill("shop-lookup", "查演示商店"), skill("reply")], missing: ["gone"] } }),
    b: facts({ skills: { skills: [skill("shop-lookup")], missing: ["refund"] } }),
    c: facts(),
  });
  // Those that more of them have come first; then by name.
  assert.deepEqual(of.columns.map(({ name, kind, can, about }) => [name, kind, can, about]), [["shop-lookup", "skill", null, "查演示商店"], ["reply", "skill", null, null], ["gone", "skill", null, null], ["refund", "skill", null, null]]);
  assert.deepEqual(marks(of, "a"), { "shop-lookup": "untried", gone: "missing", refund: null, reply: "untried" });
  assert.deepEqual(marks(of, "b"), { "shop-lookup": "untried", gone: null, refund: "missing", reply: null });
  assert.deepEqual(of.rows.map(row => row.lacks), [["gone"], ["refund"], null]);
  assert.equal(of.rows[0]!.cells[2]?.why, "找不到它的文件");
});

test("of a skill that one has not, what its settings say: not to be used, not known to be there, or nothing", () => {
  const of = table({
    a: facts({ skills: { skills: [skill("reply"), skill("refund")], missing: ["gone"], mentioned: [...named("off", "personal:refund", "personal:docx"), ...named("there", "evoloop:reply", "project:refund"), ...named("missing", "personal:gone"), ...named("unsure", "docx", "pdf")] } }),
    b: facts({ skills: { skills: [], missing: [], mentioned: [...named("off", "refund", "xlsx"), ...named("unsure", "reply")] } }),
    c: facts({ skills: { skills: [], missing: [], mentioned: [] } }),
  });
  assert.deepEqual(marks(of, "a"), { refund: "untried", reply: "untried", docx: "unsure", gone: "missing", pdf: "unsure" }, "given from one place and not from another, it is given");
  assert.deepEqual(marks(of, "b"), { refund: "off", reply: "unsure", docx: null, gone: null, pdf: null }, "one that nobody was given is no column");
  assert.deepEqual(Object.values(marks(of, "c")), [null, null, null, null, null]);
  assert.deepEqual(of.rows.map(row => row.lacks), [["gone"], null, null]);
  // From an older service: nothing but what it has and has not.
  assert.deepEqual(marks(table({ a: facts({ skills: { skills: [skill("reply")], missing: [] } }), b: facts() }), "b"), { reply: null });
});

test("one that is not to be used from one place only may be used from another: the column is of all the places it was given from", () => {
  const b = (given: Named[], ...off: string[]) => marks(table({ a: facts({ skills: { skills: given.filter(({ state }) => state === "there").map(({ name }) => skill(name)), missing: [], mentioned: given } }), b: facts({ skills: { skills: [], missing: [], mentioned: named("off", ...off) } }) }), "b")["lookup"];
  const project = named("there", "project:lookup"), both = named("there", "project:lookup", "personal:lookup"), engine = named("unsure", "lookup");
  assert.deepEqual([b(project, "personal:lookup"), b(project, "project:lookup"), b(project, "lookup")], [null, "off", "off"], "it takes the one of the project, as everybody does");
  assert.deepEqual([b(both, "personal:lookup"), b(both, "personal:lookup", "project:lookup"), b(both, "lookup")], [null, "off", "off"]);
  assert.deepEqual([b(engine, "builtin:lookup"), b(engine, "personal:lookup"), b(engine, "lookup")], ["off", null, "off"], "named without a place and not found, it can only come with the engine");
});

test("that nothing is lacking is not said of one that was given a skill which may not be there", () => {
  const lacks = (state: "unsure" | "off") => table({ a: facts({ trials: [trial(came("see-images", "has", "02"))], needs: ["see-images"], skills: { skills: [], missing: [], mentioned: named(state, "pdf") } }) }).rows[0]!.lacks;
  assert.deepEqual([lacks("unsure"), lacks("off")], [null, []]);
});

test("what could not be read is not said to be missing, and nothing is counted as if it were known", () => {
  const of = table({
    a: facts({ trials: null, needs: ["see-images"] }), b: facts({ trials: [trial(came("see-images", "has", "02"))], skills: null }),
    c: facts({ skills: { skills: [skill("refund")], missing: [] } }), d: facts({ needs: null, trials: [trial(came("see-images", "lacks", "02"))], standing: stands("see-images") }),
  });
  assert.deepEqual(of.rows.map(row => row.unread), [["general"], ["skill"], [], []]);
  assert.deepEqual(marks(of, "a"), { 看图: null, refund: null }); assert.deepEqual(marks(of, "b"), { 看图: "can", refund: null });
  assert.equal(marks(of, "d").看图, "cannot", "whether it needs it is not known: it is not said that it does");
  assert.deepEqual(of.rows.map(row => row.lacks), [null, null, null, null]);
  assert.equal(of.columns[0]!.can, null, "one of them was not read: the number would be too small");
});

test("with nothing tried, nothing needed and no skill there is no column", () => assert.deepEqual(table({ a: facts() }).columns, []));

test("that it cannot is said of now: once the service holds it no longer, it is to be tried again and nothing is lacking", () => {
  const trials = [trial(came("open-pages", "lacks", "01", "没有浏览器"), came("see-images", "has", "01"))], needs = ["open-pages"] as RoleFacts["needs"];
  const of = (standing: RoleFacts["standing"]) => { const { columns, rows } = table({ a: facts({ trials, needs, standing }) }); return [rows[0]!.cells[1]!.mark, rows[0]!.lacks, columns[1]!.can]; };
  assert.deepEqual(of(stands("open-pages")), ["missing", ["打开页面"], 0]);
  assert.deepEqual(of(stands()), ["untried", null, null], "a browser was given to it since");
  const until = (at: string): RoleStanding => ({ ...opus, lacks: [{ capability: "open-pages", until: at }] });
  assert.deepEqual([of(until("2026-01-02T13:00:00.000Z"))[0], of(until("2026-01-02T11:00:00.000Z"))[0]], ["missing", "untried"], "an engine that answered wrongly is tried again after a while");
  // Not known whether it still holds, or held of another model than this one runs on: that it did not come out then is all there is to say.
  assert.deepEqual([of(null), of({ ...stands(), model: "sonnet" })], [["cannot", null, 0], ["cannot", null, 0]]);
  assert.equal(table({ a: facts({ trials, needs }) }).rows[0]!.cells[0]!.mark, "can", "what it was seen to do is told with its day, whatever holds now");
});

test("one with no Session open is judged by what the service would run it on; where that is not known, nothing is said of it", () => {
  const seen = { trials: [trial(came("see-images", "has", "02"))] }, two = (standing: RoleFacts["standing"]) => abilitiesOf([{ id: "a", roleId: "a", runtime: opus }, { id: "b", roleId: "b" }], () => facts({ ...seen, standing }), now);
  assert.deepEqual([two(stands()).columns[0]!.can, two(stands()).rows[1]!.cells[0]!.mark], [2, "can"]);
  assert.deepEqual([two(null).columns[0]!.can, two(null).rows.map(row => row.unread)], [null, [[], ["general"]]]);
  assert.deepEqual(abilitiesOf([{ id: "b", roleId: "b" }], () => facts({ standing: null }), now).rows[0]!.unread, [], "it was never tried: that is known");
});

test("the service is asked only of whom it matters: something did not come out, or it is not known what it runs on", () => {
  const good = [trial(came("see-images", "has", "02"))], bad = [trial(came("see-images", "lacks", "02"))];
  assert.deepEqual([asksStanding({ runtime: opus }, good), asksStanding({ runtime: opus }, bad), asksStanding({}, good), asksStanding({}, []), asksStanding({}, null)], [false, true, true, false, false]);
});

test("a service that cannot tell of skills has not said that none is given", () => {
  const all = { trials: [trial(came("see-images", "has", "02"))], needs: ["see-images"] as RoleFacts["needs"], skills: undefined }, [row] = table({ a: facts(all) }).rows;
  assert.deepEqual([row!.unread, row!.lacks], [[], null], "nor that nothing is lacking");
});

test("what a skill is for, in a sentence of Chinese: its own first one; none, where it says it in another language", () => {
  assert.deepEqual([null, "", "查演示商店", "整理成可以验收的任务。用于需求澄清。", "把一个新项目接进来：建身份、写职责。\n日常派单不用它。", "用 gh 命令把 evoLoop 的 issue 提上去。"].map(inChinese),
    [null, null, "查演示商店", "整理成可以验收的任务", "把一个新项目接进来：建身份、写职责", "用 gh 命令把 evoLoop 的 issue 提上去"]);
  assert.deepEqual(["Use the business CLI to take an assignment. Applies also to a change.", "Use it when somebody says “部署” or “上线”.", "Takes an assignment through delivery. 领任务、交东西、写下一步。"].map(inChinese), [null, null, "领任务、交东西、写下一步"], "a word of it in quotes is no sentence");
  assert.deepEqual(['Create weekly reports. Use when the user says "帮我写周报", "总结这一周" or "整理一下进展".', "Use when somebody says 「帮我写周报。」 or 『总结这一周』.", "使用者说“帮我发布。”时用它，别的时候不用。平时不用。", "登记一笔退款（先查单。再登记）。登记完说一声。", "读 AGENTS.md 和“怎么合。md”里的规矩", "没写完的“引号。后面还有"].map(inChinese),
    [null, null, "使用者说“帮我发布。”时用它，别的时候不用", "登记一笔退款（先查单。再登记）", "读 AGENTS.md 和“怎么合。md”里的规矩", "没写完的“引号"], "however much is in quotes; and what ends within quotes or brackets ends no sentence");
  assert.deepEqual(["Use when the user says '帮我写周报', '总结这一周' or '整理一下进展'.", "Use it for the user's words ‘帮我写周报。’ or ‘总结这一周的进展’.", "Writes reports (写周报、整理进展、总结这一周的工作).", "Writes reports（写周报、整理进展、总结这一周的工作）.", "登记退款 (refund, in the business CLI of the shop)。平时不用。", "Reads what the agents' owner wrote. 看负责人写了什么。"].map(inChinese),
    [null, null, null, null, "登记退款 (refund, in the business CLI of the shop)", "看负责人写了什么"], "nor what is in single quotes, or in brackets; an apostrophe is no quote");
});
