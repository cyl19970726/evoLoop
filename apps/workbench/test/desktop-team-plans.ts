// The plans the made-up team of desktop-team-day.ts runs on, for the tests of 团队 and for the pictures of it.
import type { SubscriptionsToday, SubscriptionToday } from "@evoloop/contracts/subscriptions";
import { uuid } from "./desktop-pages-harness";
import { at } from "./desktop-team-day";

const wan = 10_000, names = { codex: "ChatGPT", claude: "Claude", kimi: "Kimi", deepseek: "DeepSeek" };
/** `used`: ten thousands of tokens, by the number of who used them; `rest`: by nobody of the project. */
export const plan = (id: keyof typeof names, used: Array<[number, number]>, rest: number | null, more: Partial<SubscriptionToday> = {}): SubscriptionToday => {
  const total = (used.reduce((sum, [, tokens]) => sum + tokens, 0) + (rest ?? 0)) * wan;
  return { id, name: names[id], inputTokens: total, outputTokens: 0, answers: used.length, state: "in_use", spentSince: null, instead: null, resumesAt: null, lastAnswerAt: null,
    sessions: used.map(([n, tokens]) => ({ sessionId: uuid(200 + n), roleId: uuid(100 + n), inputTokens: tokens * wan, outputTokens: 0 })), rest: rest === null ? null : { inputTokens: rest * wan, outputTokens: 0 }, ...more };
};
/** As on the canvas: 开发甲 and 开发乙, 统筹 and 独立体验, two assistants of groups, and 复盘. */
export const itsPlans = (changed: SubscriptionToday[] = [], more: Partial<SubscriptionsToday> = {}): SubscriptionsToday => ({
  book: "read", day: "2026-01-01", timeZone: "Asia/Shanghai", from: null, skipped: 0, answeredBy: [], apart: null,
  providers: [plan("codex", [[5, 360], [6, 190]], 90), plan("claude", [[0, 120], [7, 70]], 20), plan("kimi", [[2, 190], [3, 130], [4, 60]], 0), plan("deepseek", [[1, 75]], 15, { state: "spent", spentSince: at("13:20"), resumesAt: at("18:00") })].map(one => changed.find(({ id }) => id === one.id) ?? one), ...more });
