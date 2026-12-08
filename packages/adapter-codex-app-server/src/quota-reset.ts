// Codex's UsageLimitReachedError renders the reset in the native process's local zone.
// Its shorter form omits the date only when it is the day of the failure. Readback can happen days later.
export function quotaResetAt(raw: unknown, message: string, completedAt?: Date | null): string | null {
  if (typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0 && raw <= 253402300799)
    return new Date(raw * 1000).toISOString(); // provider error.resets_at is Unix seconds
  if (typeof raw === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/i.test(raw) && Number.isFinite(Date.parse(raw)))
    return new Date(raw).toISOString();

  const retry = /\btry again at (?:(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{1,2})(?:st|nd|rd|th)?, (\d{4}),? )?(\d{1,2}):(\d{2}) (AM|PM)\.?\s*$/i.exec(message);
  if (!retry || (!retry[1] && !completedAt)) return null;
  const month = retry[1] ? "jan feb mar apr may jun jul aug sep oct nov dec".split(" ").indexOf(retry[1].toLowerCase()) : completedAt!.getMonth();
  const year = retry[3] ? Number(retry[3]) : completedAt!.getFullYear();
  const day = retry[2] ? Number(retry[2]) : completedAt!.getDate();
  const hour = Number(retry[4]), minute = Number(retry[5]);
  if (hour < 1 || hour > 12 || minute > 59) return null;
  const localHour = hour % 12 + (retry[6]!.toUpperCase() === "PM" ? 12 : 0);
  const at = new Date(year, month, day, localHour, minute);
  if (at.getMonth() !== month || at.getDate() !== day || at.getHours() !== localHour) return null;
  // A repeated wall time at the end of daylight saving does not identify one instant.
  const tomorrow = new Date(year, month, day + 1, localHour, minute);
  const repeatedMinutes = tomorrow.getTimezoneOffset() - at.getTimezoneOffset();
  if (repeatedMinutes > 0 && new Date(+at + repeatedMinutes * 60000).getHours() === localHour &&
      new Date(+at + repeatedMinutes * 60000).getMinutes() === minute) return null;
  return at.toISOString();
}
