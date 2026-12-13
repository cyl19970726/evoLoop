// The one name each identity and duty has on every page (docs/frontend/principles.md 界面用语; the team-page drawing of 2026-12-11): the account and
// duty names the instance stores are system words (Leader, Evocation, User …) or session names (疑难开发会话), and the reader knows them by one plain
// name each. Exact names only: a name that is not in the table is shown as stored, and running text is never rewritten here.
const plain: ReadonlyMap<string, string> = new Map([
  ["Leader", "统筹"], ["Lead", "统筹"], ["项目负责人", "统筹"],
  ["Evocation · 专项组织复盘", "复盘"], ["复盘会话", "复盘"],
  ["User · 独立体验", "独立体验"], ["使用者", "独立体验"],
  ["功能开发会话", "功能开发 · 实现"],
  ["功能开发 · 实现 · 难任务", "功能开发 · 疑难"], ["疑难开发会话", "功能开发 · 疑难"],
  ["独立验收会话", "功能开发 · 验收"],
  ["分工会话", "分工"],
  ["需求会话", "需求"],
]);

/** The reader's name for a stored identity or duty name; the stored name itself when the table has none. */
export function readerName(name: string): string {
  const trimmed = name.trim();
  return plain.get(trimmed) ?? trimmed;
}
