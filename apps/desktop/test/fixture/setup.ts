import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import type { AppView, LinkView, Snapshot } from "../../src/shared/bridge";
import type { ResourceRef } from "../../src/shared/resources";
import { Client } from "../../src/main/client";
import { Vault, type Cipher } from "../../src/main/vault";
import { fakeService, type FakeService } from "./service";

/** Reversible and not secret: enough to see that what is on disk is not the token as typed. */
export const testCipher: Cipher = {
  available: async () => true,
  encrypt: async text => Buffer.from([...Buffer.from(text)].map(byte => byte ^ 0x5a)),
  decrypt: async data => Buffer.from([...data].map(byte => byte ^ 0x5a)).toString(),
};
export const token = "fixture-owner-token";
export function tempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "evoloop-desktop-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
export async function service(t: TestContext, port = 0): Promise<FakeService> { const made = await fakeService(port); t.after(() => made.close()); return made; }
export function client(t: TestContext, dir: string, cipher = testCipher): Client {
  const made = new Client({ dir, vault: new Vault(join(dir, "keys"), cipher), fetch: (url, init) => fetch(url, init),
    tuning: { gatherMs: 5, spacingMs: 0, link: { firstWaitMs: 20, silenceMs: 2000 } } });
  t.after(() => made.stop());
  return made;
}
/** Collects every message of a topic and waits for one that fits. */
export class Seen<T> {
  readonly all: T[] = [];
  private wake: () => void = () => undefined;
  readonly leave: () => void;
  constructor(watch: (send: (message: unknown) => void) => () => void) { this.leave = watch(message => { this.all.push(message as T); this.wake(); }); }
  get last(): T | undefined { return this.all.at(-1); }
  async until(fits: (message: T) => boolean, what = "the expected message"): Promise<T> {
    const limit = Date.now() + 5000;
    for (;;) {
      if (this.last !== undefined && fits(this.last)) return this.last;
      if (Date.now() > limit) throw new Error(`waited in vain for ${what}; last was ${JSON.stringify(this.last)}`);
      await new Promise<void>(done => { this.wake = done; setTimeout(done, 100); });
    }
  }
}
export const seeApp = (from: Client) => new Seen<AppView>(send => from.watch({ kind: "app" }, send));
export const seeLink = (from: Client, spaceId: string) => new Seen<LinkView>(send => from.watch({ kind: "link", spaceId }, send));
export const see = <T>(from: Client, spaceId: string, ref: ResourceRef) => new Seen<Snapshot<T>>(send => from.watch({ kind: "resource", spaceId, ref }, send));
export async function signedIn(from: Client, at: FakeService): Promise<string> {
  const reply = await from.login(at.origin, token);
  if (!reply.ok) throw new Error(reply.error.message);
  return reply.value.spaceId;
}
