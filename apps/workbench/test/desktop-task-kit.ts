// What the tests of the desktop client's Task page set their scenes with. See desktop-pages-harness.ts.
import { uuid, sessionId, sessionKey, taskId, at, read, words, turn, chatOf, type Scene, stood } from "./desktop-pages-harness";

/** The goal map that says one Task of no goal waits for the person: what the list shows it from. */
export const waitingMap = () => ({ asOf: "2026-01-15T04:00:00.000Z", today: "2026-01-15", timeZone: "UTC", goals: [], stages: [], truncated: false,
  tasks: [{ id: taskId, title: "把导出改对", goalId: null, stageId: null, place: "waiting_you", since: null, waitingOn: null, waitingTaskId: null, owner: uuid(100), forYou: true,
    closed: false, useDueAt: null, sessionId: null, pullRequest: null }] });

/** A Task to walk on its page, and what is read for it. */
export function taskKit() {
  const detail = (more: Record<string, unknown> = {}) => ({
    task: { id: taskId, title: "把导出改对", state: "todo", owner: uuid(100), content: "## 出了什么事\n导出对不上", currentRevisionId: "rev", version: 4 },
    revision: { id: "rev", content: "## 出了什么事\n导出对不上", acceptance: "1. 甲", createdAt: at(1), basisSetId: null }, basis: null,
    proposal: { consumer: "owner", acceptanceMode: "human_required", completionBoundary: "used", acceptanceItems: [{ how: "导出一份", expect: "对得上" }] },
    deliveries: [], observations: [], closures: [], links: [], impacts: [], decisions: [], judgements: [],
    completion: { boundary: "used", met: false, handedOver: null, liveUse: { plan: { by: "owner", dueAt: at(50), where: "下一次对账" }, records: [] } }, ...more,
  });
  const delivery = { id: uuid(302), taskRevisionId: "rev", technicalResult: "passed", createdAt: at(3), artifactRef: "repo:docs/export.md", artifactRevision: "1", projectId: uuid(1), actorId: uuid(100) };
  const resource = `resource:task:${taskId}`, assignment = `resource:taskAssignment:${taskId}`;
  const scene = (task: unknown, more: Partial<Scene> = {}): Scene => ({ chat: chatOf([words("q", "看一下")], [turn()]), ...more, resources: {
    "resource:goalMap": read(waitingMap()), [resource]: read(task), [assignment]: read({ assignment: null }),
    "resource:me": read({ mayRelease: true, mayMessage: true, mayAccept: true, mayClose: true, identityKind: "human" }),
    "resource:team": read({ members: [{ id: "m1", name: "开发甲", roleId: uuid(100), chat: { sessionKey }, sessionId, state: "idle", sessionIds: [sessionId] },
      { id: "m2", name: "统筹", roleId: uuid(101), chat: { sessionKey: "owned:lead" }, sessionId: uuid(201), state: "idle", sessionIds: [uuid(201)] }] }),
  } });
  const toTask = async (page: any) => {
    await page.getByRole("navigation", { name: "入口" }).getByRole("button", { name: /目标与任务/ }).click();
    const list = page.getByRole("button", { name: "列表", exact: true });
    await list.or(page.locator("main li button").first()).first().waitFor({ timeout: 5_000 });
    if (await list.count() && await list.getAttribute("aria-pressed") === "false") await list.click();
    const row = page.locator("main li button").filter({ hasText: "把导出改对" }).first();
    await row.waitFor({ timeout: 5_000 });
    // By the keyboard: a list that has just come up takes no press of the pointer for a moment, and this is only the way there.
    await row.press("Enter");
    await page.getByRole("region", { name: "说明和验收" }).or(page.getByRole("region", { name: "请你看" })).or(page.getByRole("region", { name: "真用下来" })).first().waitFor({ timeout: 5_000 });
    await stood(page);
  };
  const commands = async (sent: (name: string) => Promise<any[]>) => (await sent("command.run")).map(input => input.command);
  const kept = async (sent: (name: string) => Promise<any[]>) => {
    const drafts: Record<string, string> = {};
    for (const written of await sent("draft.write")) if (written.text) drafts[written.key] = written.text; else delete drafts[written.key];
    return drafts;
  };
  return { detail, delivery, resource, assignment, scene, toTask, commands, kept };
}
