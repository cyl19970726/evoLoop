// What the tests of one moment share: a canvas with two boards, and somebody else's writing right before a certain call to the system.
import assert from "node:assert/strict";
import fs, { writeFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { Folder, hash } from "../src/service/folder.mjs";
import { fresh } from "./kit.mjs";

export const page = (one, two) => `<!doctype html>\n<html><body><div><p>${one}</p>\n<p>${two}</p></div>\n</body></html>\n`, A = "A.dc.html", B = "B.dc.html", pause = ms => new Promise(done => setTimeout(done, ms));
export const was = page("第一段", "预览怎么开"), first = page("我写的话", "预览怎么开"), mine = page("我写的话，又加一句", "预览怎么开"), theirs = page("第一段", "预览这样开"), both = page("我写的话，又加一句", "预览这样开");
export const list = (more = {}) => ({ v: 3, title: "一张", pages: [], order: [A, B], boards: { [A]: { x: 0, y: 0, w: 600, h: 300, title: "甲" }, [B]: { x: 700, y: 0, w: 600, h: 300, title: "乙" } }, notes: {}, ...more });
export const canvas = async () => {
  const made = await fresh(); await writeFile(join(made, "canvas.json"), JSON.stringify(list())); for (const path of [A, B]) await writeFile(join(made, path), was);
  const folder = await Folder.open(made), dir = folder.root, at = path => join(dir, path);
  return { dir, folder, at, text: path => readFile(at(path), "utf8"), index: async () => JSON.parse(await readFile(at("canvas.json"), "utf8")), save: (text, from) => folder.save({ files: [{ path: A, text, base: hash(from), from }] }) };
};
/** Once, right before this call to the system is made for this file. @param {import("node:test").TestContext} t */
export function once(t, call, at, work) {
  const real = fs[call]; let done = false;
  t.mock.method(fs, call, (...given) => { if (!done && given.includes(at)) { done = true; work(); } return real(...given); }); syncBuiltinESMExports();
  return () => { t.mock.restoreAll(); syncBuiltinESMExports(); assert.ok(done, `${call} was to be made for ${at}`); };
}
const { renameSync } = fs;
export const ways = { "over the old one": ["renameSync", at => writeFileSync(at, theirs)], "another in its place": ["renameSync", at => { writeFileSync(`${at}.agent`, theirs); renameSync(`${at}.agent`, at); }], "anew, while there is none": ["linkSync", at => writeFileSync(at, theirs)] };
