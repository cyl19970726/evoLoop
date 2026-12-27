// Words typed on a Task's page and not sent, whatever takes their box away; and what else was found trying that page. See desktop-pages-harness.ts.
// A file of its own beside desktop-task-ci-browser.test.ts: together they ran past the time one file is given in CI.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { taskOpinionReason } from "@evoloop/contracts";
import { taskAcceptanceReason } from "@evoloop/contracts/task-acceptance-words";
import { modulePath, skip, uuid, sessionId, sessionKey, taskId, at, read, words, turn, chatOf, type Scene, stood, open, pages, push, request, decided, toToday } from "./desktop-pages-harness";

const me = "owner", other = uuid(100), title = "把导出改对", question = uuid(400), said = "第三列还是英文";
const resource = `resource:task:${taskId}`, history = `resource:taskRevisions:${taskId}`;

const waitingMap = { asOf: "2026-01-15T04:00:00.000Z", today: "2026-01-15", timeZone: "UTC", goals: [], stages: [], truncated: false,
  tasks: [{ id: taskId, title, goalId: null, stageId: null, place: "waiting_you", since: null, waitingOn: null, waitingTaskId: null, owner: other, forYou: true,
    closed: false, useDueAt: null, sessionId: null, pullRequest: null }] };

const delivery = (n: number, minute: number) => ({ id: uuid(n), taskId, taskRevisionId: "rev", technicalResult: "passed", createdAt: at(minute), artifactRef: "repo:docs/export.md",
  artifactRevision: "1", projectId: uuid(1), actorId: other, technicalEvidence: "跑过了" });
const first = delivery(302, 3), second = delivery(303, 8);
const plan = { by: me, dueAt: at(50), where: "下一次对账" };

/** A Task as the service reads it, under way and not handed in. */
const detail = (more: Record<string, any> = {}): any => ({
  task: { id: taskId, title, state: "in_progress", owner: other, content: "## 出了什么事\n导出对不上", currentRevisionId: "rev", version: 4 },
  revision: { id: "rev", content: "## 出了什么事\n导出对不上", acceptance: "1. 甲", createdAt: at(1), basisSetId: null, actorId: me, reason: "写下" }, basis: null,
  proposal: { consumer: me, acceptanceMode: "human_required", completionBoundary: "used", acceptanceItems: [{ how: "导出一份", expect: "对得上" }] },
  deliveries: [], observations: [], closures: [], links: [], impacts: [], decisions: [], judgements: [],
  completion: { boundary: "used", met: false, handedOver: null, liveUse: { plan, records: [] } }, ...more,
});

const wording = (id: string, version: number, state: string) => ({ revision: { id, version, state, createdAt: at(version), actorId: me, reason: "照着改" }, basis: null });
const begun = [wording("r0", 1, "todo"), wording("rev", 2, "in_progress")];

/** The Task worded anew in this state, with the history that goes with it. */
const moved = (was: any, state: string) => ({ task: { ...was, task: { ...was.task, state, currentRevisionId: "rev2", version: 5 }, revision: { ...was.revision, id: "rev2", createdAt: at(9) } },
  history: [...begun, wording("rev2", 3, state)] });

const handoff = (state: string, version: number) => ({ projectId: uuid(1), taskId, version, taskRevisionId: "rev", state, recipientActorId: me, assignedBy: other, note: "帮忙核一下",
  actorId: other, at: at(2), deliveryId: null });
const observation = (more: Record<string, unknown>) => ({ id: uuid(500), projectId: uuid(1), taskId, deliveryId: first.id, observer: me, observerKind: "human", actorId: me,
  result: "used", evidence: "x", reason: "x", createdAt: at(10), ...more });

const scene = (task: unknown, more: Partial<Scene> = {}, revisions: unknown[] = begun, waiting: unknown[] = []): Scene => ({ chat: chatOf([words("q", "看一下")], [turn()]), ...more, resources: {
  "resource:goalMap": read(waitingMap), [resource]: read(task), [history]: read(revisions), [`resource:taskAssignment:${taskId}`]: read({ assignment: null }),
  "resource:decisions": decided(waiting),
  "resource:me": read({ mayRelease: true, mayMessage: true, mayAccept: true, mayClose: true, identityKind: "human" }),
  "resource:team": read({ members: [{ id: "m1", name: "开发甲", roleId: other, chat: { sessionKey }, sessionId, state: "idle", sessionIds: [sessionId] },
    { id: "m2", name: "统筹", roleId: uuid(101), chat: { sessionKey: "owned:lead" }, sessionId: uuid(201), state: "idle", sessionIds: [uuid(201)] }] }),
  ...more.resources,
} });

async function toTask(page: any) {
  await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: /目标与任务/ }).click();
  const list = page.getByRole("button", { name: "列表", exact: true });
  await list.or(page.locator("main li button").first()).first().waitFor({ timeout: 5_000 });
  if (await list.count() && await list.getAttribute("aria-pressed") === "false") await list.click();
  const row = page.locator("main li button").filter({ hasText: title }).first();
  await row.waitFor({ timeout: 5_000 });
  await row.press("Enter");
  await page.getByRole("region", { name: "说明和验收" }).or(page.getByRole("region", { name: "请你看" })).or(page.getByRole("region", { name: "真用下来" })).first().waitFor({ timeout: 5_000 });
  await stood(page);
}

/** What is written down on this machine after what was done. */
async function drafts(sent: (name: string) => Promise<any[]>, before: Record<string, string> = {}) {
  const left = { ...before };
  for (const written of await sent("draft.write")) if (written.text) left[written.key] = written.text; else delete left[written.key];
  return left;
}
const typedKeys = (left: Record<string, string>) => Object.keys(left).filter(key => /^(words|check|ask):/.test(key));

interface Box {
  name: string;
  task: any;
  /** Types the words into the box. */
  type: (page: any) => Promise<void>;
  /** The words are there again after leaving the page and coming back. */
  there: (page: any) => Promise<void>;
  /** The draft they are in, as it was written. */
  draft: Record<string, string>;
  /** Each thing that takes the box away, and the reason that is to be told. */
  gone: Array<[string, { task: any; history?: unknown[] }, string]>;
}

const textbox = (name: string) => ({
  type: async (page: any) => { await page.getByRole("textbox", { name }).fill(said); },
  there: async (page: any) => { await page.waitForFunction(([label, value]: string[]) => (document.querySelector(`[aria-label="${label}"]`) as HTMLInputElement | null)?.value === value, [name, said], { timeout: 5_000 }); },
});

/** What ends every box of a Task, whatever it is. */
const ends = (was: any): Box["gone"] => [
  ["取消", moved(was, "cancelled"), "任务取消了"],
  ["重开", moved(was, "todo"), "任务重开了"],
  ["任务关了", moved(was, "done"), "任务已经关了"],
];

const review = detail({ deliveries: [first] });
const using = detail({ deliveries: [first], completion: { boundary: "used", met: false, handedOver: { handedOverAt: at(4) }, liveUse: { plan, records: [] } } });
const opinionContent = "## 请你给意见\n\n决定：导出按钮放哪\n\n问题：放右上角还是左边？\n";
const asking = detail({ task: { ...detail().task, content: opinionContent }, revision: { ...detail().revision, content: opinionContent }, deliveries: [first],
  proposal: { consumer: me, acceptanceMode: "human_required", acceptancePurpose: "opinion", completionBoundary: "delivered" } });
const offered = detail({ personalHandoff: handoff("assigned", 1) }), taken = detail({ personalHandoff: handoff("accepted", 2) });
const deliveryGone = (was: any): Box["gone"] => [
  ["换交付", { task: { ...was, deliveries: [first, second] } }, "交付换过了"],
  ["改了任务", moved(was, "in_progress"), "任务改过了"],
];
const handoffGone = (was: any): Box["gone"] => [
  ["收回交接", { task: { ...was, personalHandoff: handoff("released", 3) } }, "这份交接被收回了"],
  ["改了任务", moved(was, "in_progress"), "任务改过了"],
];

const boxes: Box[] = [
  { name: "验收理由", task: review,
    type: async page => {
      await page.locator("main").getByRole("button", { name: "不对", exact: true }).click();
      await page.getByRole("textbox", { name: "第 1 处哪里不对" }).fill(said);
    },
    there: textbox("第 1 处哪里不对").there,
    draft: { [`check:${taskId}`]: JSON.stringify({ [`${first.id}:rev`]: { 1: { seen: false, words: said } } }) },
    gone: [["别人先记", { task: { ...review, observations: [observation({ observer: other, observerKind: "agent", actorId: other, result: "failed" })] } }, "开发甲先记了没通过，退回去了"],
      ...deliveryGone(review), ...ends(review)] },
  { name: "真用", task: using, ...textbox("用的时候看到了什么"),
    draft: { [`words:${taskId}:${first.id}:use`]: said },
    gone: [["别人先记", { task: { ...using, completion: { ...using.completion, liveUse: { plan, records: [{ id: uuid(600), deliveryId: first.id, actorId: other, result: "good", seen: "对得上", where: plan.where, usedAt: at(10), createdAt: at(10) }] } } } }, "开发甲先记了“好用”"],
      ...deliveryGone(using), ...ends(using)] },
  { name: "意见", task: asking, ...textbox("你的意见"),
    draft: { [`words:${taskId}:${first.id}:opinion`]: said },
    gone: [["别处先记", { task: { ...asking, observations: [observation({ reason: taskOpinionReason, evidence: "网页上写的" })] } }, "这份交付的意见已经记过了"],
      ...deliveryGone(asking), ...ends(asking)] },
  { name: "接手：为什么接不了", task: offered,
    type: async page => {
      await page.getByRole("button", { name: "接不了" }).click();
      await page.getByRole("textbox", { name: "为什么接不了" }).fill(said);
    },
    there: textbox("为什么接不了").there,
    draft: { [`words:${taskId}:rev:handoff-return`]: said },
    gone: [["别处先接了", { task: { ...offered, personalHandoff: handoff("accepted", 2) } }, "你已经接过来了"], ...handoffGone(offered), ...ends(offered)] },
  { name: "接手：结果", task: taken, ...textbox("结果"),
    draft: { [`words:${taskId}:rev:handoff-result`]: said },
    gone: [["别处先交了", { task: { ...taken, personalHandoff: handoff("submitted", 3) } }, "结果已经交上去了"], ...handoffGone(taken), ...ends(taken)] },
];

const note = (page: any, why: string) => page.getByRole("alert").filter({ hasText: `写了一半的话没发出去：${why}` }).filter({ hasText: said });

for (const box of boxes) test(`words typed and not sent are told when their box is gone: ${box.name}`, { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();

  const told = async (page: any, sent: (name: string) => Promise<any[]>, why: string, before: Record<string, string> = {}) => {
    // What is under the person's hand may stand until they ask for the page as it is now.
    const anew = page.getByRole("button", { name: "看现在的" });
    await anew.or(note(page, why)).first().waitFor({ timeout: 5_000 });
    if (await anew.count()) await anew.click();
    await note(page, why).waitFor({ timeout: 5_000 });
    assert.equal(await page.getByRole("alert").filter({ hasText: said }).count(), 1, "told once");
    const left = await drafts(sent, before);
    assert.deepEqual(typedKeys(left), [], "the box's own copy is gone");
    assert.equal(Object.keys(left).filter(key => key.startsWith("task-lost:")).length, 1);
    assert.deepEqual(await sent("command.run"), [], "nothing is sent");
    return left;
  };

  for (const [cause, change, why] of box.gone) await t.test(cause, async t => {
    const { page, sent } = await open(t, dist, scene(box.task));
    await toTask(page);
    await box.type(page);
    if (change.history) await push(page, history, read(change.history));
    await push(page, resource, read(change.task));
    await told(page, sent, why);
  });

  await t.test("切走再回来：字还在框里", async t => {
    const { page, sent } = await open(t, dist, scene(box.task));
    await toTask(page);
    await box.type(page);
    await toToday(page);
    await toTask(page);
    await box.there(page);
    assert.equal(await page.getByRole("alert").filter({ hasText: said }).count(), 0);
  });

  await t.test("切走以后任务取消：不用打开任务页就说", async t => {
    const { page, sent } = await open(t, dist, scene(box.task));
    await toTask(page);
    await box.type(page);
    await toToday(page);
    const change = moved(box.task, "cancelled");
    await push(page, history, read(change.history));
    await push(page, resource, read(change.task));
    await told(page, sent, "任务取消了");
  });

  await t.test("重开应用：没变的还在框里；变了的照样说，再开一次还在，点知道了才走", async t => {
    const same = await open(t, dist, scene(box.task, { drafts: box.draft }));
    await toTask(same.page);
    await box.there(same.page);
    assert.equal(await same.page.getByRole("alert").filter({ hasText: said }).count(), 0);

    const change = moved(box.task, "cancelled");
    const after = await open(t, dist, scene(change.task, { drafts: box.draft }, change.history));
    const left = await told(after.page, after.sent, "任务取消了", box.draft);
    const again = await open(t, dist, scene(change.task, { drafts: left }, change.history));
    await note(again.page, "任务取消了").waitFor({ timeout: 5_000 });
    await note(again.page, "任务取消了").getByRole("button", { name: "知道了" }).click();
    await note(again.page, "任务取消了").waitFor({ state: "detached", timeout: 5_000 });
  });
});

/** A change to the Task, and the page brought up to it where it stands for what is under the person's hand. */
async function changed(page: any, task: unknown) {
  await push(page, resource, read(task));
  const anew = page.getByRole("button", { name: "看现在的" });
  if (await anew.waitFor({ timeout: 1_500 }).then(() => true, () => false)) await anew.click();
}
/** From now on, keeping what was not sent takes until `letKeep`. */
const holdKeeping = (page: any) => page.evaluate(() => {
  const bridge = (window as any).evoloop, request = bridge.request, held: Array<() => void> = (window as any).held = [];
  bridge.request = (name: string, input: any) => name === "draft.write" && input.key.startsWith("task-lost:")
    ? new Promise(done => { held.push(() => done(request(name, input))); }) : request(name, input);
});
const keeping = (page: any) => page.waitForFunction(() => (window as any).held.length > 0, undefined, { timeout: 5_000 });
const letKeep = (page: any) => page.evaluate(() => { for (const each of (window as any).held.splice(0)) each(); });

const early = "先写的这句", later = "先写的这句，后来又补的";
const alerts = (page: any, words: string) => page.getByRole("alert").filter({ hasText: words });

for (const [name, task, label, change] of [["真用", using, "用的时候看到了什么", "别人先记"], ["意见", asking, "你的意见", "别处先记"], ["接手：结果", taken, "结果", "别处先交了"]] as const)
  test(`words written on after coming back are all kept when the box goes: ${name}`, { skip, timeout: 60_000 }, async t => {
    assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
    const dist = await pages();
    const [, gone, why] = boxes.find(box => box.name === name)!.gone.find(item => item[0] === change)!;
    const { page, sent } = await open(t, dist, scene(task));
    await toTask(page);
    const box = page.getByRole("textbox", { name: label });
    await box.fill(early);
    await toToday(page);
    await toTask(page);
    await box.fill(later);
    await changed(page, gone.task);
    await alerts(page, later).filter({ hasText: why }).waitFor({ timeout: 5_000 });
    assert.equal(await alerts(page, early).count(), 1, "told once, in full");
    assert.deepEqual(typedKeys(await drafts(sent)), []);
  });

test("what is written while words are being kept is not cleared with them", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const [, gone] = boxes.find(box => box.name === "真用")!.gone[0]!;

  /** Typed; the box goes and keeping is slow; the box comes back and more is written into it. */
  const writtenOn = async (t: TestContext) => {
    const opened = await open(t, dist, scene(using));
    await toTask(opened.page);
    const box = opened.page.getByRole("textbox", { name: "用的时候看到了什么" });
    await box.fill(early);
    await holdKeeping(opened.page);
    await changed(opened.page, gone.task);
    await keeping(opened.page);
    await changed(opened.page, using);
    await box.fill(later);
    return { ...opened, box };
  };

  await t.test("框还在屏幕上：后写的留在框里，框再没了也说得到", async t => {
    const { page, sent, box } = await writtenOn(t);
    await letKeep(page);
    await alerts(page, early).first().waitFor({ timeout: 5_000 });
    await stood(page);
    assert.equal(await box.inputValue(), later);
    assert.equal((await drafts(sent))[`words:${taskId}:${first.id}:use`], later);
    await changed(page, gone.task);
    await keeping(page);
    await letKeep(page);
    await alerts(page, later).waitFor({ timeout: 5_000 });
    assert.deepEqual(typedKeys(await drafts(sent)), []);
  });

  await t.test("框又没了才存好：两回的字都说到", async t => {
    const { page, sent } = await writtenOn(t);
    await changed(page, gone.task);
    // One telling waits for the one before it.
    await letKeep(page);
    await keeping(page);
    await letKeep(page);
    await alerts(page, later).waitFor({ timeout: 5_000 });
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "draft.write" && item[1].key.endsWith(":use") && !item[1].text), undefined, { timeout: 5_000 });
    assert.deepEqual(typedKeys(await drafts(sent)), []);
  });

  await t.test("验收理由：存的时候改了那一处的话，改后的不清", async t => {
    const { page, sent } = await open(t, dist, scene(review));
    await toTask(page);
    const main = page.locator("main"), reason = page.getByRole("textbox", { name: "第 1 处哪里不对" });
    await main.getByRole("button", { name: "不对", exact: true }).click();
    await reason.fill(early);
    await holdKeeping(page);
    await changed(page, { ...review, observations: [observation({ observer: other, observerKind: "agent", actorId: other, result: "failed" })] });
    await keeping(page);
    await changed(page, review);
    await reason.fill("换了一句");
    await letKeep(page);
    await alerts(page, early).waitFor({ timeout: 5_000 });
    await stood(page);
    assert.equal(await reason.inputValue(), "换了一句");
    assert.match((await drafts(sent))[`check:${taskId}`]!, /换了一句/);
  });
});

test("words typed and not sent are told when their box is gone: the answer on a question card", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const item = { ...request([]), taskId }, task = detail(), name = `${item.title}：自己写回答`;
  const closed = (more: Record<string, unknown>) => read({ items: [], observedAt: at(59), sessionQuestions: [], recentlyAnswered: [], recentlyExpired: [], ...more });
  const gone: Array<[string, unknown, string]> = [
    ["别人先答了", closed({ recentlyAnswered: [{ id: question, answer: "别的" }] }), "它已经定了"],
    ["过了时间", closed({ recentlyExpired: [{ id: question, answer: null }] }), "它过了时间"],
    ["过了时间、服务还没收走", decided([{ ...item, expiresAt: at(1) }]), "它过了时间"],
    ["撤回了，任务取消时也是这样", closed({}), "它现在不问了"],
  ];
  for (const [cause, decisions, why] of gone) await t.test(cause, async t => {
    const { page } = await open(t, dist, scene(task, {}, begun, [item]));
    await toTask(page);
    await page.getByRole("textbox", { name }).fill(said);
    await push(page, "resource:decisions", decisions);
    await note(page, why).waitFor({ timeout: 5_000 });
  });

  await t.test("切走、重开应用：问题还在，字还在框里", async t => {
    const { page } = await open(t, dist, scene(task, {}, begun, [item]));
    await toTask(page);
    await page.getByRole("textbox", { name }).fill(said);
    await toToday(page);
    await toTask(page);
    await textbox(name).there(page);
    const again = await open(t, dist, scene(task, { drafts: { [`ask:${question}:${question}`]: said } }, begun, [item]));
    await toTask(again.page);
    await textbox(name).there(again.page);
    assert.equal(await again.page.getByRole("alert").filter({ hasText: said }).count(), 0);
  });
});

test("what a person wrote is shown where it is kept: an opinion, a verdict from the web page, one from here", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const web = taskAcceptanceReason, here = "在客户端任务页逐处看的";

  await t.test("意见：服务把 reason 换成固定的一句，人写的在 evidence", async t => {
    const answered = { ...asking, observations: [observation({ reason: taskOpinionReason, evidence: "放右上角" })] };
    const { page } = await open(t, dist, scene(answered));
    await toTask(page);
    const card = page.getByRole("region", { name: "你交过的" });
    await card.getByText("放右上角").waitFor({ timeout: 5_000 });
    assert.equal(await card.getByText(taskOpinionReason).count(), 0);
    await page.getByRole("tab", { name: "记录" }).click();
    await page.locator("main").getByRole("tabpanel").getByText("放右上角").first().waitFor({ timeout: 5_000 });
    assert.equal(await page.locator("main").getByText(taskOpinionReason).count(), 0);
  });

  for (const [from, record] of [["网页工作台上记的", { evidence: "三处都对过", reason: web }], ["客户端里记的", { evidence: here, reason: "三处都对过" }]] as const) await t.test(`验收通过，${from}`, async t => {
    const passed = { ...review, observations: [observation(record)] };
    const waiting = { ...waitingMap, tasks: [{ ...waitingMap.tasks[0]!, place: "waiting_you" }] };
    const { page, sent } = await open(t, dist, scene(passed, { resources: { "resource:goalMap": read(waiting) } }));
    await toTask(page);
    const card = page.getByRole("region", { name: "你交过的" });
    await card.getByText("三处都对过").waitFor({ timeout: 5_000 });
    assert.equal(await card.getByText(from === "网页工作台上记的" ? web : here).count(), 0);
    const close = page.getByRole("button", { name: "关掉这件任务" });
    if (await close.count()) {
      await close.click();
      await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "command.run"), undefined, { timeout: 5_000 });
      assert.equal((await sent("command.run"))[0].command.acceptanceEvidence, "三处都对过");
    }
  });

  await t.test("退回：哪一处不对，写的话在那一处下面", async t => {
    const returned = { ...review, observations: [observation({ result: "failed", evidence: here, reason: "第 1 处：第三列是英文",
      conditionReview: { taskRevisionId: "rev", format: "perCondition", recordedBy: "human", results: [{ number: 1, condition: "甲", result: "failed", reason: "第三列是英文" }] } })] };
    const { page } = await open(t, dist, scene(returned));
    await toTask(page);
    await page.getByRole("region", { name: "你交过的" }).getByText("第 1 处：第三列是英文").waitFor({ timeout: 5_000 });
  });
});

test("there is a box for how it served only where the service would take it", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const record = (result: "good" | "bad") => ({ id: uuid(600), deliveryId: first.id, actorId: result === "good" ? me : other, result, seen: "对得上", where: plan.where, usedAt: at(10), createdAt: at(10) });
  const served = (records: unknown[], handedOver: unknown = { handedOverAt: at(4) }) => ({ boundary: "used", met: false, handedOver, liveUse: { plan, records } });
  const box = async (name: string, task: unknown, revisions: unknown[], there: number, records = 0) => t.test(name, async t => {
    const { page } = await open(t, dist, scene(task, {}, revisions));
    await toTask(page);
    const main = page.locator("main");
    // Said to serve, the page says so in one line; the card is among the records.
    if (records) await main.getByRole("status").filter({ hasText: "说好用" }).waitFor({ timeout: 5_000 });
    assert.equal(await main.getByRole("textbox", { name: "用的时候看到了什么" }).count(), there);
    assert.equal(await main.getByRole("button", { name: "好用", exact: true }).count(), there);
  });
  await box("进行中、交了", detail({ deliveries: [first], completion: served([]) }), begun, 1);
  // Closing words the Task anew, so the delivery that was used no longer reads as the current one.
  for (const [name, state, records] of [["办完了", "done", [record("good")]], ["取消了", "cancelled", []], ["重开了", "todo", []]] as const) {
    const change = moved(detail({ deliveries: [first], completion: served([...records]) }), state);
    await box(name, change.task, change.history, 0, records.length);
  }
  const reworded = moved(detail({ deliveries: [first], completion: served([]) }), "in_progress");
  await box("交了以后改了任务", reworded.task, reworded.history, 0);
  await box("记了不好用、退回了", detail({ deliveries: [first], completion: served([record("bad")], null) }), begun, 0);
  await box("自己交过这件任务", detail({ deliveries: [{ ...first, actorId: me }], completion: served([]) }), begun, 0);
});

test("a Task in a queue says what it waits for, not that it can be started", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const todo = detail({ task: { ...detail().task, state: "todo" } });
  const line = (entry: unknown) => ({ resources: { [`resource:taskLine:${taskId}`]: read({ entry }) } });
  // The words the queue keeps: `apps/coordinator/src/capability-trial/service.ts`.
  // What the line says in a dot and two or three words, and the whole of it on the pointer. null: nothing is written beside the button.
  const cases: Array<[string, unknown, [words: string, whole?: string] | null, number]> = [
    ["缺能力", { state: "suspended", suspendReason: "CAPABILITY_LACKING: 缺能力，不派：看图（试过，读不出图里的字）。四条路选一条：1 换一个做得了的会话，跑命令的那个。" }, ["缺能力", "在等：看图"], 0],
    ["试不了", { state: "suspended", suspendReason: "CAPABILITY_UNTRIED: 看图、打开页面暂时试不了：额度用完了。" }, ["缺能力", "在等：看图、打开页面"], 0],
    ["排着", { state: "queued", suspendReason: null }, ["排队中"], 0],
    ["停在别的事上", { state: "suspended", suspendReason: "CONFIRMATION_TIMEOUT: no answer in time" }, ["停住了", "开工停住了，要统筹处理"], 1],
    ["不在队伍里", null, null, 1],
  ];
  // A queue that was not read is not a queue the Task is not in.
  const unread = (code: string | null) => ({ data: null, readAt: null, freshness: code ? "failed" : "checking", error: code ? { code, message: "读不到" } : null });
  const start = (main: any) => main.getByRole("button", { name: "让统筹开工" });
  await t.test("还在读", async t => {
    const { page, sent } = await open(t, dist, scene(todo, { resources: { [`resource:taskLine:${taskId}`]: unread(null) } }));
    await toTask(page);
    const main = page.locator("main");
    await main.getByRole("status", { name: "正在读" }).waitFor({ timeout: 5_000 });
    // Nothing is asked of the lead while it is being read.
    await start(main).click({ force: true });
    assert.deepEqual(await sent("chat.send"), []);
  });
  await t.test("读不到", async t => {
    const { page, sent } = await open(t, dist, scene(todo, { resources: { [`resource:taskLine:${taskId}`]: unread("CLIENT_ERROR") } }));
    await toTask(page);
    const main = page.locator("main");
    await start(main).and(main.locator('[aria-disabled="true"][aria-description="没读到开工队伍，还不知道能不能开工"]')).waitFor({ timeout: 5_000 });
    await start(main).click({ force: true });
    assert.deepEqual(await sent("chat.send"), []);
  });
  await t.test("服务没有队伍这回事", async t => {
    const { page, sent } = await open(t, dist, scene(todo, { resources: { [`resource:taskLine:${taskId}`]: unread("HTTP_404") } }));
    await toTask(page);
    const main = page.locator("main");
    await start(main).and(main.locator(":not([aria-disabled])")).waitFor({ timeout: 5_000 });
    assert.equal(await main.getByRole("status", { name: "正在读" }).count(), 0, "it is not still reading");
    await start(main).click();
    await page.waitForFunction(() => (window as any).sent.some((item: any) => item[0] === "chat.send"), undefined, { timeout: 5_000 });
    assert.equal((await sent("chat.send")).length, 1);
  });
  for (const [name, entry, said, buttons] of cases) await t.test(name, async t => {
    const { page } = await open(t, dist, scene(todo, line(entry)));
    await toTask(page);
    const main = page.locator("main");
    if (said) {
      const word = main.getByRole("status").filter({ hasText: new RegExp(`^${said[0]}$`) });
      await word.waitFor({ timeout: 5_000 });
      assert.equal(await word.getAttribute("title"), said[1] ?? null);
    } else {
      await start(main).and(main.locator(":not([aria-disabled])")).waitFor({ timeout: 5_000 });
      assert.equal(await main.getByRole("status", { name: "正在读" }).count(), 0, "it is not still reading");
    }
    assert.equal(await start(main).count(), buttons);
  });
});

test("the queue's words to have a Task done are one line in the chat, and whole when opened", { skip, timeout: 60_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const from = (id: string, body: string) => ({ ...words(id, body), author: { kind: "actor", id: "lead", label: "统筹" } });
  // As `apps/coordinator/src/session-line/dispatch-text.ts` writes them.
  const confirm = `Session 队伍轮到任务「把「导出」改对」（${taskId}），请先做执行确认，系统在你确认后才开 Run。\n1. 读 Task 当前修订（evoloop task ${taskId} --project ${uuid(1)}）。\n2. 提交 task.assignment.acknowledge，verdict=confirm。`;
  const run = `Session 队伍排到了：按本 Run 绑定的固定 Task 修订执行「改首页」（修订号以本 Run 交接信息里的 taskRevisionId 为准）。`;
  const { page } = await open(t, dist, scene(detail(), { chat: chatOf([from("a", confirm), from("b", run), from("c", "Session 队伍的事，明天再说")], [turn()]) }));
  const chat = page.locator("main");
  await chat.getByText("派了任务：把「导出」改对").waitFor({ timeout: 5_000 });
  await chat.getByText("派了任务：改首页").waitFor({ timeout: 5_000 });
  await chat.getByText("Session 队伍的事，明天再说").waitFor({ timeout: 5_000 });
  assert.equal(await chat.getByText("task.assignment.acknowledge", { exact: false }).isVisible(), false);
  await chat.getByText("派了任务：把「导出」改对").click();
  await chat.getByText("task.assignment.acknowledge", { exact: false }).waitFor({ state: "visible", timeout: 5_000 });
});

const places = [{ how: "导出一份", expect: "对得上" }, { how: "再点一次导出", expect: "还是一份" }];
const two = detail({ revision: { ...detail().revision, acceptance: "1. 甲\n2. 乙" }, proposal: { ...detail().proposal, acceptanceItems: places }, deliveries: [first] });
const verdictGone: Array<[string, { task: any; history?: unknown[] }]> = [["换交付", { task: { ...two, deliveries: [first, second] } }], ["取消", moved(two, "cancelled")]];
const reasonAt = (page: any, place: number) => page.getByRole("textbox", { name: `第 ${place} 处哪里不对` });
const saidAt = (page: any, words: string) => page.locator("main").getByText(`你说：${words}`, { exact: true });

async function press(page: any, name: string) {
  await stood(page);
  await page.locator("main").getByRole("button", { name, exact: true }).click();
}
async function leftAndBack(page: any) {
  await toToday(page);
  await toTask(page);
}
/** One note, with each place once and its words once. */
async function oneNote(page: any, parts: Array<[number, string]>) {
  const notes = page.getByRole("alert").filter({ hasText: "写了一半的话没发出去" });
  await notes.first().waitFor({ timeout: 5_000 });
  await page.waitForFunction((wanted: string[]) => wanted.every(line => document.body.innerText.includes(line)), parts.map(([place, words]) => `第 ${place} 处：${words}`), { timeout: 5_000 });
  await stood(page);
  assert.equal(await notes.count(), 1, "one note");
  const text: string = await notes.innerText();
  for (const [place, words] of parts) {
    assert.equal(text.split(`第 ${place} 处：`).length - 1, 1, `place ${place} once`);
    assert.equal(text.split(words).length - 1, 1, `${words} once`);
  }
}

test("a reason not said is a draft in its box; a said one comes back into its box to be changed", { skip, timeout: 60_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const { page } = await open(t, dist, scene(two));
  await toTask(page);
  const box = reasonAt(page, 1), again = page.locator("main").getByRole("button", { name: "重看第 1 处" });
  await press(page, "不对");
  await box.fill("甲处");
  await leftAndBack(page);
  assert.equal(await box.inputValue(), "甲处", "not pressed: still a draft in its box");
  assert.deepEqual([await saidAt(page, "甲处").count(), await again.count()], [0, 0]);
  await press(page, "这处不对");
  await saidAt(page, "甲处").waitFor({ timeout: 5_000 });
  await leftAndBack(page);
  await saidAt(page, "甲处").waitFor({ timeout: 5_000 });
  assert.equal(await box.count(), 0);
  await stood(page);
  await again.click();
  assert.equal(await box.inputValue(), "甲处", "changing what was said brings it back");
  await box.press("End");
  await box.pressSequentially("，还有一点");
  await press(page, "这处不对");
  await saidAt(page, "甲处，还有一点").waitFor({ timeout: 5_000 });
  await stood(page);
  await again.click();
  await box.pressSequentially("。");
  assert.equal(await box.inputValue(), "甲处，还有一点。", "typing goes on at the end");
  // Emptied, it may still turn out to be there.
  assert.equal(await page.locator("main").getByRole("button", { name: "看到了", exact: true }).count(), 0, "not while there are words to lose");
  await box.fill("");
  await press(page, "看到了");
  await page.locator("main").getByRole("img", { name: "看到了" }).or(page.locator("main [aria-label=看到了]")).first().waitFor({ timeout: 5_000 });
  assert.equal(await box.count(), 0);
});

test("draft or said, left and come back to, changed: whatever then takes the box, the words are told once", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  for (const stand of ["草稿", "按过", "按过又点改"] as const) for (const [cause, change] of verdictGone) await t.test(`${stand}，${cause}`, async t => {
    const { page, sent } = await open(t, dist, scene(two));
    await toTask(page);
    await press(page, "不对");
    await reasonAt(page, 1).fill("甲处写的话");
    if (stand !== "草稿") await press(page, "这处不对");
    await leftAndBack(page);
    if (stand === "按过又点改") {
      await press(page, "重看第 1 处").catch(async () => { await page.getByRole("button", { name: "重看第 1 处" }).click(); });
      assert.equal(await reasonAt(page, 1).inputValue(), "甲处写的话");
    }
    if (change.history) await push(page, history, read(change.history));
    await changed(page, change.task);
    await oneNote(page, [[1, "甲处写的话"]]);
    assert.deepEqual(typedKeys(await drafts(sent)), []);
  });
});

test("the reasons of one delivery are one note, however they were written", { skip, timeout: 120_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const first_ = async (t: TestContext) => {
    const opened = await open(t, dist, scene(two));
    await toTask(opened.page);
    await press(opened.page, "不对");
    await reasonAt(opened.page, 1).fill("甲处写的话");
    await press(opened.page, "这处不对");
    return opened;
  };
  const second_ = async (page: any) => {
    await press(page, "不对");
    await reasonAt(page, 2).fill("乙处写的话");
  };
  const gone = async (page: any, change: { task: any; history?: unknown[] }) => {
    if (change.history) await push(page, history, read(change.history));
    await changed(page, change.task);
  };

  for (const [cause, change] of verdictGone) await t.test(`写一处、切走回来写另一处，${cause}`, async t => {
    const { page, sent } = await first_(t);
    await leftAndBack(page);
    await second_(page);
    await gone(page, change);
    await oneNote(page, [[1, "甲处写的话"], [2, "乙处写的话"]]);
    assert.deepEqual(typedKeys(await drafts(sent)), []);
  });

  for (const [cause, change] of verdictGone) await t.test(`一处写、另一处写、回来再写第一处，${cause}`, async t => {
    const { page } = await first_(t);
    await second_(page);
    await stood(page);
    await page.locator("main").getByRole("button", { name: "重看第 1 处" }).click();
    await reasonAt(page, 1).pressSequentially("，又补了一句");
    await gone(page, change);
    await oneNote(page, [[1, "甲处写的话，又补了一句"], [2, "乙处写的话"]]);
  });

  await t.test("说过一回以后框又回来、又写、又没了：还是一条，按处列全", async t => {
    const { page } = await first_(t);
    await second_(page);
    const away = { task: { ...two, observations: [observation({ observer: other, observerKind: "agent", actorId: other, result: "failed" })] } };
    await gone(page, away);
    await oneNote(page, [[1, "甲处写的话"], [2, "乙处写的话"]]);
    await changed(page, two);
    await press(page, "不对");
    await reasonAt(page, 1).fill("甲处写的话，回来又写长了");
    await gone(page, away);
    await oneNote(page, [[1, "甲处写的话，回来又写长了"], [2, "乙处写的话"]]);
  });
});

test("many notes are one line until asked for, and never cover what is being done", { skip, timeout: 60_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const kept = Object.fromEntries(Array.from({ length: 12 }, (_, n) => [`task-lost:${n + 10}`, JSON.stringify({ line: `任务“第 ${n + 10} 件”上写了一半的话没发出去：任务取消了`, words: `记下的第 ${n + 10} 段` })]));
  const { page } = await open(t, dist, scene(detail(), { drafts: kept }));
  const line = page.getByRole("button", { name: "有 12 段写了一半的话没发出去" }), list = page.getByRole("list", { name: "没发出去的话" });
  await line.waitFor({ timeout: 5_000 });
  assert.equal(await list.count(), 0);
  assert.ok((await line.boundingBox())!.height < 60, "a line");
  await toTask(page);
  await line.click();
  assert.equal(await list.getByRole("listitem").count(), 12);
  const height = page.viewportSize()!.height, bar = (await line.boundingBox())!, shown = (await list.boundingBox())!;
  assert.ok(shown.y + shown.height - bar.y <= height / 3 + 1, `${shown.y + shown.height - bar.y} of ${height}`);
  assert.ok(await list.evaluate((element: HTMLElement) => element.scrollHeight > element.clientHeight), "the list scrolls itself");
  await list.getByRole("listitem").filter({ hasText: "记下的第 21 段" }).getByRole("button", { name: "知道了" }).click();
  await page.getByRole("button", { name: "有 11 段写了一半的话没发出去" }).waitFor({ timeout: 5_000 });
  // Down to one, it is said whole again.
  for (let left = 11; left > 1; left--) {
    await list.getByRole("listitem").first().getByRole("button", { name: "知道了" }).click();
    await page.waitForFunction((count: number) => document.querySelectorAll('[aria-label="没发出去的话"] [role=listitem]').length === (count > 2 ? count - 1 : 0), left, { timeout: 5_000 });
  }
  assert.equal(await page.getByRole("alert").filter({ hasText: "写了一半的话没发出去：任务取消了" }).count(), 1);
});

test("the one line does not call unsent what may have got there", { skip, timeout: 60_000 }, async t => {
  assert.ok(modulePath, "EVOLOOP_BROWSER_TEST_PLAYWRIGHT_MODULE is required when EVOLOOP_BROWSER_TEST_REQUIRED=1");
  const dist = await pages();
  const unsent = { line: "任务“甲”上写了一半的话没发出去：任务取消了", words: "没发的" };
  const unsure = { line: "任务“乙”上说的话，不知道发出去没有，到对话里看一眼", words: "可能到了的" };
  const { page } = await open(t, dist, scene(detail(), { drafts: { "task-lost:1": JSON.stringify(unsent), "task-lost:2": JSON.stringify(unsure) } }));
  const line = page.getByRole("button", { name: "有 2 段话要你看一下" });
  await line.waitFor({ timeout: 5_000 });
  assert.equal(await page.getByRole("button", { name: /没发出去/ }).count(), 0);
  await line.click();
  const list = page.getByRole("list", { name: "要你看一下的话" });
  assert.equal(await list.getByRole("listitem").count(), 2);
  await list.getByRole("listitem").filter({ hasText: "不知道发出去没有" }).getByRole("button", { name: "知道了" }).click();
  // Down to the one that was not sent: it is said whole, as it is.
  await page.getByRole("alert").filter({ hasText: unsent.line }).waitFor({ timeout: 5_000 });
});
