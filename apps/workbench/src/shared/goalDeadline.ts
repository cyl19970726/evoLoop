/** Goal has no deadline field. Its opening date is the project's existing convention for recording a deadline. */
export function goalDeadlineDate(outcome: string): string | undefined {
  return /^(?:到|截至)\s*(\d{4}-\d{2}-\d{2})(?=[\s，、。])/u.exec(outcome)?.[1];
}
