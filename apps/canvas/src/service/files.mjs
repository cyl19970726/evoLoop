// Files, whole or not at all.
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export const hash = (/** @type {string | Buffer} */ text) => createHash("sha256").update(text).digest("hex").slice(0, 16);
export const readText = async (/** @type {string} */ path) => readFile(path, "utf8").catch(error => { if (error.code === "ENOENT") return null; throw error; });
export async function writeWhole(/** @type {string} */ path, /** @type {string | Buffer} */ body) {
  await mkdir(dirname(path), { recursive: true });
  const beside = `${path}.${process.pid}.${randomUUID().slice(0, 6)}.tmp`;
  try { await writeFile(beside, body); await rename(beside, path); } catch (error) { await rm(beside, { force: true }); throw error; }
}
export const parsed = (/** @type {string | null} */ text, /** @type {any} */ other) => { if (text === null) return other; try { return JSON.parse(text); } catch { return other; } };
