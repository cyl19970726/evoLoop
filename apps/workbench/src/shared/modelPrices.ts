// Public unit prices for the models this project's agents run on, for the agent page's 花了多少 estimate only. The owner allowed an
// estimate here, labelled 估算, as the one exception to "no reliable source, no number" (2026-12-15). These are the provider's published
// Standard-tier, short-context prices per million tokens; they are not a bill (Codex runs under an account plan, not per token).
// Update `readOn` and the rows together, from the same page.

export interface ModelPrice { input: number; cachedInput: number; output: number }
export const modelPriceSource = { label: "OpenAI 公开价目（标准档、短上下文）", url: "https://developers.openai.com/api/docs/pricing", readOn: "2026-12-14" } as const;
const prices: Readonly<Record<string, ModelPrice>> = {
  "gpt-6.2-astra": { input: 8, cachedInput: 0.4, output: 40 },
  "gpt-6.2-sol": { input: 2, cachedInput: 0.1, output: 10 },
  "gpt-6.1-terra": { input: 1, cachedInput: 0.05, output: 5 },
};

export function modelPrice(model: string | null | undefined): ModelPrice | null {
  const key = model?.trim().toLowerCase();
  return key && Object.hasOwn(prices, key) ? prices[key]! : null;
}

/**
 * Dollars for one day's counts. `input` includes the re-read (cached) part, as the runtime reports it; that part is priced at the cached
 * rate. Null when the model has no listed price or a count is missing.
 */
export function estimateUsd(model: string | null | undefined, day: { inputTokens: number | null; cachedInputTokens: number | null; outputTokens: number | null }): number | null {
  const price = modelPrice(model);
  const { inputTokens: input, cachedInputTokens: cached, outputTokens: output } = day;
  if (!price || input === null || cached === null || output === null || ![input, cached, output].every(Number.isFinite)) return null;
  const fresh = Math.max(0, input - cached);
  return (fresh * price.input + Math.min(cached, input) * price.cachedInput + output * price.output) / 1_000_000;
}
