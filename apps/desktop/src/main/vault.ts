import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Encrypts with a key only this application can take from the system keychain (Electron safeStorage). */
export interface Cipher {
  available(): Promise<boolean>;
  encrypt(text: string): Promise<Buffer>;
  decrypt(data: Buffer): Promise<string>;
}
/** Written whole or not at all, readable by this user only. */
export function writePrivate(path: string, data: string | Buffer): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const next = `${path}.next`;
  writeFileSync(next, data, { mode: 0o600 }); chmodSync(next, 0o600);
  renameSync(next, path);
}

/** One token per identity. On disk there is only the encrypted form; the key to it is in the system keychain. */
export class Vault {
  constructor(private readonly dir: string, private readonly cipher: Cipher) {}
  private path(identityId: string): string { return join(this.dir, identityId); }
  available(): Promise<boolean> { return this.cipher.available(); }
  async save(identityId: string, token: string): Promise<void> { writePrivate(this.path(identityId), await this.cipher.encrypt(token)); }
  /** Without asking the keychain, which may put a dialog on screen and wait for the person. */
  has(identityId: string): boolean { return existsSync(this.path(identityId)); }
  /** `locked`: it is there, but the keychain would not open it now (refused in the system's own dialog, for example). It is not lost. */
  async load(identityId: string): Promise<{ token: string } | "none" | "locked"> {
    if (!this.has(identityId)) return "none";
    try { return { token: await this.cipher.decrypt(readFileSync(this.path(identityId))) }; } catch { return "locked"; }
  }
  remove(identityId: string): void { rmSync(this.path(identityId), { force: true }); rmSync(`${this.path(identityId)}.next`, { force: true }); }
}
