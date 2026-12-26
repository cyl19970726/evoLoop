// What the main process checks before it writes a picture into the downloads folder, and that it overwrites nothing.
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { imageKind, numbered, saveInto, savedName, saveLimit } from "../src/main/save-picture";

const png = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0);
const bytes = (text: string) => new TextEncoder().encode(text);

test("a file is a picture by its first bytes, or is SVG text; a name says nothing", () => {
  assert.equal(imageKind(png), "image/png");
  assert.equal(imageKind(Uint8Array.of(0xff, 0xd8, 0xff, 0xe0)), "image/jpeg");
  assert.equal(imageKind(bytes("GIF89a...")), "image/gif");
  assert.equal(imageKind(bytes("RIFF\0\0\0\0WEBPVP8 ")), "image/webp");
  assert.equal(imageKind(bytes(`<svg xmlns="http://www.w3.org/2000/svg"/>`)), "image/svg+xml");
  assert.equal(imageKind(bytes(`\uFEFF<?xml version="1.0"?>\n<!-- a -->\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "x">\n<svg>`)), "image/svg+xml");
  for (const not of [bytes("#!/bin/sh\nrm -rf x"), bytes("<html><svg/></html>"), bytes("RIFF\0\0\0\0WAVEfmt "), bytes("<svgx>"), new Uint8Array(0)]) assert.equal(imageKind(not), null);
});

test("only the last part of a name, without control characters, short, and ending as what it is", () => {
  assert.equal(savedName("登录页-390.png", "image/png"), "登录页-390.png");
  assert.equal(savedName("../../etc/passwd", "image/png"), "passwd.png");
  assert.equal(savedName("a\\b\\c.jpg", "image/jpeg"), "c.jpg");
  assert.equal(savedName("pic\u0000\u001f\u007f\u202e:.gif", "image/gif"), "pic.gif");
  assert.equal(savedName("..hidden", "image/png"), "hidden.png");
  assert.equal(savedName("", "image/webp"), "图片.webp");
  assert.equal(savedName("...", "image/png"), "图片.png");
  assert.equal(savedName("run.command", "image/png"), "run.command.png", "a name that would be run keeps none of that");
  assert.equal(savedName("photo.JPEG", "image/jpeg"), "photo.JPEG");
  assert.equal(savedName("a.png", "image/jpeg"), "a.png.jpg");
  assert.equal(savedName("icon", "image/svg+xml"), "icon.svg");
  const long = savedName(`${"长".repeat(200)}.png`, "image/png");
  assert.ok(new TextEncoder().encode(long).length <= 200 && long.endsWith(".png"), long);
});

test("a name already there gets (1), (2) before its ending", () => {
  assert.equal(numbered("a.png", 0), "a.png");
  assert.equal(numbered("a.png", 2), "a (2).png");
  assert.equal(numbered("a", 1), "a (1)");
});

test("saving writes beside what is there and never over it", async t => {
  const folder = await mkdtemp(join(tmpdir(), "evoloop-save-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await writeFile(join(folder, "a.png"), "mine");
  assert.equal(await saveInto(folder, "a.png", png), "a (1).png");
  assert.equal(await saveInto(folder, "a.png", png), "a (2).png");
  assert.equal(await readFile(join(folder, "a.png"), "utf8"), "mine");
  assert.deepEqual((await readdir(folder)).sort(), ["a (1).png", "a (2).png", "a.png"]);
});

test("what is not a picture, or too large, is not written", async t => {
  const folder = await mkdtemp(join(tmpdir(), "evoloop-save-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await assert.rejects(saveInto(folder, "a.png", bytes("#!/bin/sh")), { code: "NOT_AN_IMAGE" });
  const large = new Uint8Array(saveLimit + 1);
  large.set(png);
  await assert.rejects(saveInto(folder, "a.png", large), { code: "TOO_LARGE" });
  assert.deepEqual(await readdir(folder), []);
});
