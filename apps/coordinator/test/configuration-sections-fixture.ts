// What the tests of the private configuration say about one that is partly wrong (configuration-sections.ts).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { copyFile, rm } from "node:fs/promises";
import { loadIntegrations } from "../src/configuration.js";
import { ConfigurationRefused, ConfigurationSectionClosed } from "../src/configuration-sections.js";

export type Integrations = Awaited<ReturnType<typeof loadIntegrations>>;
/** Reads a section by its name, as a reader of it does. */
export const readSection = (loaded: Integrations, section: string): unknown =>
  section.split(".").reduce<unknown>((at, key) => (at as Record<string, unknown> | undefined)?.[key], loaded);
/** What is wrong there is not in effect: that section alone is closed, by its name, and whoever reads it is refused. */
export async function closes(load: Integrations | Promise<Integrations>, section: string, what?: string): Promise<Integrations> {
  const loaded = await load;
  assert.deepEqual(loaded.problems.map(problem => [problem.section, problem.state]), [[section, "closed"]], what);
  assert.throws(() => readSection(loaded, section), (error: unknown) => error instanceof ConfigurationSectionClosed && error.section === section, what);
  return loaded;
}
/** The whole file is refused, and says where it is wrong. */
export const refused = (...sections: string[]) => (error: unknown): boolean => {
  assert.ok(error instanceof ConfigurationRefused, String(error));
  assert.match(error.message, /^Invalid integration configuration/);
  assert.deepEqual(error.sections, sections);
  return true;
};
/** What is wrong there is not in effect: the running service goes on with `runtime` as it last was right, and one that starts with this file is refused. */
export async function keepsRuntime(file: string, before: Integrations["runtime"], what?: string): Promise<void> {
  const loaded = await loadIntegrations(file), fresh = `${file}.${randomUUID()}`;
  assert.deepEqual(loaded.problems.map(problem => [problem.section, problem.state]), [["runtime", "previous"]], what);
  assert.deepEqual(loaded.runtime, before, what);
  await copyFile(file, fresh);
  try { await assert.rejects(loadIntegrations(fresh), refused("runtime"), what); } finally { await rm(fresh, { force: true }); }
}
