// What the two files of tests of one's own sessions share: the made-up answers of the service, and the ways into a session.
import { at, read, uuid, words, turn, chatOf } from "./desktop-pages-harness";

export const chat = () => chatOf([words("q", "看一下")], [turn()]);
export const options = (allowed: boolean) => read({ allowed, reason: allowed ? null : "只有项目所有者能开。", repositories: [], models: [], terminal: false });
export const session = (n: number, title: string, more: Record<string, unknown> = {}) => ({ projectId: uuid(1), id: uuid(600 + n), seatId: uuid(700 + n), sessionId: uuid(800 + n), sessionKey: `owned:${uuid(800 + n)}`,
  title, mode: "branch_new", repository: { id: "r", name: "示例仓库" }, branch: "fix/x", model: { model: "m", name: "示例模型", runtime: "claude" }, state: "open", problem: null,
  firstMessage: null, activity: "idle", waitingYou: false, changes: null, pullRequest: null, createdAt: at(0), lastAt: "2025-12-31T02:00:00Z", version: 1, ...more });
export const sessions = read([session(1, "导出退款记录", { waitingYou: true }), session(2, "登录页修一下", { activity: "working" }), session(3, "还在建的", { state: "preparing" }),
  session(4, "没建成的", { state: "failed" }), session(5, "核对口径"), session(6, "先放下的", { state: "kept" }), session(7, "结束了的", { state: "ended" })]);
export const own = { "resource:ownOptions": options(true), "resource:ownSessions": sessions };
export const enter = async (page: any, title: string) => {
  await page.getByRole("navigation", { name: "我的会话" }).getByRole("button", { name: new RegExp(title) }).click();
  await page.getByRole("heading", { name: title }).waitFor({ timeout: 5_000 });
};
/** What was written down on this machine about each session, said when it is asked for. */
export const remembered = (page: any, kept: unknown) => page.evaluate((text: string) => {
  const bridge = (window as any).evoloop, request = bridge.request;
  bridge.request = async (name: string, input: unknown) => { const reply = await request(name, input); return name === "place.read" ? { ok: true, value: { text } } : reply; };
}, JSON.stringify(kept));
export const offered = (repositories: unknown[]) => read({ allowed: true, reason: null, repositories, terminal: false,
  models: [{ model: "m", name: "示例模型", runtime: "claude", default: true }, { model: "n", name: "另一个模型", runtime: "codex", default: false }] });
export const starting = { "resource:ownOptions": offered([{ id: "r", name: "示例仓库", defaultBranch: "main" }]), "resource:ownSessions": sessions };
/** The service's side of making one: `window.lost` while no answer comes back. */
export const making = (page: any) => page.evaluate((made: unknown) => {
  const bridge = (window as any).evoloop, request = bridge.request;
  bridge.request = async (name: string, input: any) => {
    const reply = await request(name, input);
    if (name === "own.branches") return { ok: true, value: [{ name: "fix/a", lastAt: "2025-12-31T02:00:00Z", checkedOutAt: null }, { name: "fix/b", lastAt: "2025-12-30T02:00:00Z", checkedOutAt: "/elsewhere" }] };
    if (name !== "own.create") return reply;
    return (window as any).lost ? { ok: false, error: { code: "UNREACHABLE", message: "连不上服务。" } } : { ok: true, value: { ...made as object, id: input.create.id } };
  };
}, session(20, "金额换行了", { state: "preparing", firstMessage: { messageId: uuid(2), text: "金额换行了，修一下" } }));
