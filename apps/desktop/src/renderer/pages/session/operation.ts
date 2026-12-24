/** The number a change to a session goes under: pressed again with nothing changed, it is the same request, and the service does it once. */
const numbers = new Map<string, string>();

export function operationFor(about: string): string {
  const number = numbers.get(about) ?? crypto.randomUUID();
  numbers.set(about, number);
  return number;
}
