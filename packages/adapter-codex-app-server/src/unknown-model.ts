/**
 * The model Codex says it does not know, from the sentence of a `warning`: its name, null when the sentence has none, undefined when it is
 * another sentence. The words are Codex's own and no part of its schema: `npm run codex:troubles` tells whether a new version still says them.
 */
export function unknownModel(message: unknown): string | null | undefined {
  const start = "Model metadata for ", end = typeof message === "string" ? message.indexOf("not found") : -1;
  if (typeof message !== "string" || !message.startsWith(start) || end < 0) return undefined;
  return message.slice(start.length, end).trim().replace(/^[`'"]+|[`'"]+$/g, "").slice(0, 256) || null;
}
