// A decision request's brief as the card reads it: the advice line, the option it names, and facts written as 标签：值.
/** A decision's facts with the proposer's own advice taken out ("…；建议：算达成"), so the page can set the advice apart from the facts. */
export function splitAdvice(facts: readonly string[], detail = ""): { facts: string[]; advice: string | null } {
  const kept: string[] = [];
  let advice: string | null = null;
  for (const fact of facts) {
    const match: RegExpExecArray | null = advice === null ? /(?:^|[；;。，,]\s*)建议[:：]\s*(\S.*)$/u.exec(fact) : null;
    if (!match) { kept.push(fact); continue; }
    advice = (match[1] ?? "").replace(/[。；;\s]+$/u, "");
    const before = fact.slice(0, match.index).trim();
    if (before) kept.push(before);
  }
  if (advice === null) {
    advice = /(?:^|[\r\n；;。]\s*)建议[:：]\s*([^\r\n；;。]+)/u.exec(detail)?.[1]?.trim() || null;
  }
  return { facts: kept, advice };
}

export function suggestedAnswer(advice: string | null, options: readonly string[]): string | null {
  if (!advice || !options.length) return advice;
  const choices = [...new Set(options)];
  const normalize = (value: string) => value.replace(/[‐‑–—−]/gu, "-").replace(/[。；;\s]+$/u, "").trim();
  const text = normalize(advice);
  const exact = choices.filter(option => normalize(option) === text);
  if (exact.length) return exact.length === 1 ? exact[0]! : null;
  // An option may be followed by context, but a partial or ambiguous option must never be submitted.
  const annotated = choices.filter(option => {
    const prefix = normalize(option);
    return text.startsWith(prefix) && /^[，,。；;（(]/u.test(text.slice(prefix.length).trimStart());
  });
  return annotated.length === 1 ? annotated[0]! : null;
}

/** A fact written as 标签：值 (the duty rule for requests: 对象, 金额或影响, 能否撤回) is a labelled tile; any other fact stays a line. */
export function labelledFacts(facts: readonly string[]): { tiles: { label: string; value: string }[]; lines: string[] } {
  const tiles: { label: string; value: string }[] = [], lines: string[] = [];
  for (const fact of facts) {
    const match = /^\s*([^：:，,。；;\s]{1,8})[：:]\s*(\S[\s\S]*)$/u.exec(fact);
    if (match) tiles.push({ label: match[1]!, value: match[2]!.replace(/[。；;\s]+$/u, "") });
    else lines.push(fact);
  }
  return { tiles, lines };
}
