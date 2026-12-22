// What the turn observer recognises in one settled Turn's native items (docs/architecture/group-assistant-harness.md §4). Pure functions:
// no command text or full output leaves here, only the recognised fields.
import type { PlatformRecognizer } from "./configuration.js";

/** One call to the platform as its output reports it. */
export interface PlatformResult {
  source: "envelope" | "pattern";
  ok: boolean;
  /** The platform's error code; for a rejection without one, `HTTP_<status>`; null for a success. */
  code: string | null;
  operation: string | null; orderRef: string | null; accountRef: string | null; step: string | null;
  httpStatus: number | null; write: boolean;
}
export interface CommandRecord { command: string; output: string; exitCode: number | null }
export interface TurnFacts { itemCount: number; commands: CommandRecord[]; platform: PlatformResult[] }

/** The standard line a platform CLI prints for each call (§8): `EVOLOOP-PLATFORM {"op","ok","code","status","order","account","step","write"}`. */
export const ENVELOPE_PREFIX = "EVOLOOP-PLATFORM ";
const CODE = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,99}$/;
const object = (value: unknown): Record<string, unknown> | null => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const text = (value: unknown, max: number): string | null => {
  if (typeof value === "number" && Number.isFinite(value)) value = String(value);
  if (typeof value !== "string") return null;
  const trimmed = value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  return trimmed ? trimmed.slice(0, max) : null;
};
const status = (value: unknown): number | null => {
  const n = typeof value === "string" && /^\d{3}$/.test(value) ? Number(value) : value;
  return typeof n === "number" && Number.isInteger(n) && n >= 100 && n <= 599 ? n : null;
};
/** A rejection's code as the card keys it: the platform's code when it is a well-formed token, else the HTTP status, else none. */
export function rejectionCode(code: unknown, httpStatus: number | null): string | null {
  const given = text(code, 100);
  if (given && CODE.test(given)) return given;
  return httpStatus !== null && httpStatus >= 400 ? `HTTP_${httpStatus}` : null;
}

/** A command item's text and output, for both shapes the native runtime uses (string or argument list). */
export function commandOf(item: unknown): CommandRecord | null {
  const x = object(item);
  if (x?.type !== "commandExecution") return null;
  const command = typeof x.command === "string" ? x.command : Array.isArray(x.command) ? x.command.filter(part => typeof part === "string").join(" ") : "";
  const output = typeof x.aggregatedOutput === "string" ? x.aggregatedOutput : "";
  const exitCode = typeof x.exitCode === "number" && Number.isSafeInteger(x.exitCode) ? x.exitCode : null;
  return { command, output, exitCode };
}

/** Every standard line in one output, in order. A malformed line is skipped, not guessed. */
export function envelopeResults(output: string): PlatformResult[] {
  const results: PlatformResult[] = [];
  for (const line of output.split(/\r?\n/)) {
    const start = line.indexOf(ENVELOPE_PREFIX);
    if (start < 0) continue;
    let parsed: unknown;
    try { parsed = JSON.parse(line.slice(start + ENVELOPE_PREFIX.length)); } catch { continue; }
    const x = object(parsed);
    if (!x || typeof x.ok !== "boolean") continue;
    const httpStatus = status(x.status);
    const code = x.ok ? null : rejectionCode(x.code, httpStatus);
    if (!x.ok && !code) continue;
    results.push({ source: "envelope", ok: x.ok, code, operation: text(x.op, 200), orderRef: text(x.order, 200), accountRef: text(x.account, 320),
      step: text(x.step, 200), httpStatus, write: x.write === true });
  }
  return results;
}

/** Rejections the configured patterns find in one command's output; only used for output that carries no standard line. */
export function patternResults(record: CommandRecord, recognizers: readonly PlatformRecognizer[]): PlatformResult[] {
  const results: PlatformResult[] = [];
  for (const recognizer of recognizers) {
    if (recognizer.command && !new RegExp(recognizer.command, "u").test(record.command)) continue;
    for (const match of record.output.matchAll(new RegExp(recognizer.pattern, "gu"))) {
      const groups = match.groups ?? {};
      const httpStatus = status(groups.status);
      const code = rejectionCode(groups.code, httpStatus);
      if (!code) continue;
      results.push({ source: "pattern", ok: false, code, operation: text(groups.op, 200), orderRef: text(groups.order, 200), accountRef: text(groups.account, 320),
        step: null, httpStatus, write: recognizer.write });
      if (results.length >= 50) return results;
    }
  }
  return results;
}

/** Everything the observer needs from one Turn's items. */
export function recognizeTurn(items: readonly unknown[], recognizers: readonly PlatformRecognizer[]): TurnFacts {
  const commands = items.map(commandOf).filter((record): record is CommandRecord => record !== null);
  const platform: PlatformResult[] = [];
  for (const record of commands) {
    const standard = envelopeResults(record.output);
    platform.push(...(standard.length ? standard : patternResults(record, recognizers)));
  }
  return { itemCount: items.length, commands, platform };
}
