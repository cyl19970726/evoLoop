// Codex renders retry times in the native process's local timezone. Anchor an undated
// clock to the failed Turn, including when its history is read on a different day.
function nextLocalMinute(failure: Date, hour: number, minute: number): Date | null {
  const first = Math.ceil(failure.getTime() / 60_000) * 60_000;
  // Look along actual instants: local minutes can repeat or be skipped at a clock change.
  for (let time = first; time <= first + 48 * 3_600_000; time += 60_000) {
    const candidate = new Date(time);
    if (candidate.getHours() === hour && candidate.getMinutes() === minute) return candidate;
  }
  return null;
}

export function quotaResetEvidence(raw: unknown, message: string, completedAt?: Date | null) {
  if (typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0 && raw <= 253402300799)
    return { quotaResetText: String(raw), quotaResetAt: new Date(raw * 1000).toISOString() };
  if (typeof raw === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/i.test(raw) && Number.isFinite(Date.parse(raw)))
    return { quotaResetText: raw, quotaResetAt: new Date(raw).toISOString() };

  // Retain the exact reset expression, without copying unrelated provider error details.
  const retry = /\btry again at ((?:(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{1,2})(?:st|nd|rd|th)?, (\d{4}),? )?(\d{1,2}):(\d{2})(?: (AM|PM))?)(?=[.!\s]*$)/i.exec(message);
  const absent = { quotaResetText: null, quotaResetAt: null };
  if (!retry) return absent;
  const [, source, month, day, year, hours, minutes, period] = retry;
  const h = Number(hours), m = Number(minutes);
  if (m > 59 || (period ? h < 1 || h > 12 : h > 23)) return absent;
  const localHour = period ? h % 12 + (period.toUpperCase() === "PM" ? 12 : 0) : h;
  let at: Date | null = null;
  if (month) {
    const index = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ").indexOf(month.toLowerCase());
    const candidate = new Date(Number(year), index, Number(day), localHour, m);
    if (candidate.getMonth() !== index || candidate.getDate() !== Number(day) || candidate.getHours() !== localHour) return absent;
    at = candidate;
  } else if (completedAt) {
    at = nextLocalMinute(completedAt, localHour, m);
  }
  return { quotaResetText: source!, quotaResetAt: at?.toISOString() ?? null };
}
