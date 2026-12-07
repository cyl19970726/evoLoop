/** Goal has no deadline field. Its opening date is the project's existing convention for recording a deadline. */
export function goalDeadlineDate(outcome: string): string | undefined {
  const date = /^(?:到|截至)\s*(\d{4}-\d{2}-\d{2})(?=[\s，、。])/u.exec(outcome)?.[1];
  if (!date) return undefined;
  const time = Date.parse(date);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date ? date : undefined;
}
