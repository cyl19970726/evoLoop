// What the picture viewer works out without a page: paths beside a document, the size a picture is shown at, what is said when it cannot be read.
import assert from "node:assert/strict";
import { test } from "node:test";
import { beside, folderOf, isDocument, isPicture, picturesIn, withoutSettings } from "../src/renderer/pages/view/paths";
import { fileSize, unreadable } from "../src/renderer/pages/view/words";
import { svgPicture } from "../src/renderer/pages/view/svg";
import { clampOffset, clampScale, fitScale, pannable, stepFrom, zoomAbout } from "../src/renderer/pages/view/zoom";

test("a picture named beside a document is looked for from the document's folder, never outside the session's own", () => {
  assert.deepEqual(beside("docs/a/note.md", "img/x.png"), { path: "docs/a/img/x.png" });
  assert.deepEqual(beside("docs/a/note.md", "./x.png"), { path: "docs/a/x.png" });
  assert.deepEqual(beside("docs/a/note.md", "../x.png"), { path: "docs/x.png" });
  assert.deepEqual(beside("docs/a/note.md", "../../x.png"), { path: "x.png" });
  assert.deepEqual(beside("note.md", "x.png?raw=1#top"), { path: "x.png" });
  // markdown-it hands an address percent-encoded.
  assert.deepEqual(beside("文档/说明.md", "%E6%88%AA%E5%9B%BE.png"), { path: "文档/截图.png" });
  assert.deepEqual(beside("a.md", "100%.png"), { path: "100%.png" });
  for (const out of ["../x.png", "../../x.png", "a/../../x.png", "%2e%2e/x.png"]) assert.deepEqual(beside("a.md", out), { outside: true }, out);
  for (const absolute of ["/etc/x.png", "~/x.png", ""]) assert.deepEqual(beside("docs/a.md", absolute), { outside: true }, absolute);
  for (const away of ["https://example.com/a.png", "http://example.com/a.png", "//example.com/a.png", "data:image/png;base64,AA==", "file:///etc/passwd"])
    assert.deepEqual(beside("a.md", away), { address: true }, away);
});

test("what is a picture and what a document goes by the name, and the strip lists the pictures of one folder", () => {
  for (const name of ["a.png", "a.JPG", "a.jpeg", "b/c.gif", "a.webp", "a.svg"]) assert.ok(isPicture(name), name);
  for (const name of ["a.pdf", "a.png.txt", "png", "a.md"]) assert.ok(!isPicture(name), name);
  assert.ok(isDocument("README.md") && isDocument("a/b.MARKDOWN") && !isDocument("a.mdx"));
  assert.deepEqual([folderOf("a/b/c.png"), folderOf("c.png")], ["a/b", ""]);
  const entries = [{ name: "sub.png", kind: "directory" as const }, { name: "1.png", kind: "file" as const }, { name: "note.md", kind: "file" as const }, { name: "2.svg", kind: "file" as const }];
  assert.deepEqual(picturesIn("shots", entries), ["shots/1.png", "shots/2.svg"]);
  assert.deepEqual(picturesIn("", entries), ["1.png", "2.svg"]);
});

test("the settings at the head of a document are not part of the page laid out, a rule at its head is", () => {
  assert.equal(withoutSettings("---\ntitle: 一\ntags: [a]\n---\n# 正文\n"), "# 正文\n");
  assert.equal(withoutSettings("\uFEFF---\r\nname: x\r\n---\r\n正文"), "正文");
  assert.equal(withoutSettings("---\n\n# 这是两条横线\n\n---\n"), "---\n\n# 这是两条横线\n\n---\n");
  assert.equal(withoutSettings("正文\n---\na: 1\n---\n"), "正文\n---\na: 1\n---\n");
  assert.equal(withoutSettings("---\ntitle: 没合上"), "---\ntitle: 没合上");
});

test("a picture fits the frame and is never blown up to fill it", () => {
  assert.equal(fitScale({ w: 1000, h: 2000 }, { w: 500, h: 500 }), 0.25);
  assert.equal(fitScale({ w: 1000, h: 500 }, { w: 500, h: 500 }), 0.5);
  assert.equal(fitScale({ w: 20, h: 20 }, { w: 500, h: 500 }), 1, "a small one stays its own size");
  assert.equal(fitScale({ w: 0, h: 0 }, { w: 500, h: 500 }), 1);
  assert.equal(fitScale({ w: 100, h: 100 }, { w: 0, h: 0 }), 1);
});

test("the buttons step through round sizes, within what can be looked at", () => {
  assert.equal(stepFrom(1, 1, 1), 1.5);
  assert.equal(stepFrom(1, -1, 1), 0.75);
  assert.equal(stepFrom(0.34, 1, 0.34), 0.5);
  assert.equal(stepFrom(0.34, -1, 0.34), 0.25);
  assert.equal(stepFrom(8, 1, 1), 8);
  assert.equal(stepFrom(0.05, -1, 0.05), 0.05, "no smaller than the fit of a very large one");
  assert.equal(clampScale(100, 1), 8);
  assert.equal(clampScale(0.001, 1), 0.1);
  assert.equal(clampScale(0.001, 0.05), 0.05);
});

test("a picture is dragged only as far as its edges, and not at all where it fits", () => {
  const box = { w: 400, h: 300 };
  assert.deepEqual(clampOffset({ x: 999, y: -999 }, { w: 1000, h: 200 }, 1, box), { x: 300, y: 0 });
  assert.deepEqual(clampOffset({ x: -999, y: 999 }, { w: 200, h: 1000 }, 1, box), { x: 0, y: 350 });
  assert.deepEqual(clampOffset({ x: 5, y: 5 }, { w: 100, h: 100 }, 1, box), { x: 0, y: 0 });
  assert.ok(pannable({ w: 1000, h: 100 }, 1, box) && !pannable({ w: 1000, h: 100 }, 0.4, box));
});

test("zooming keeps what is under the pointer where it is", () => {
  // The pointer 100 right of the middle, over a point 100 of the picture from its middle: it stays there at twice the size.
  assert.deepEqual(zoomAbout({ x: 0, y: 0 }, 1, 2, { x: 100, y: 0 }), { x: -100, y: 0 });
  assert.deepEqual(zoomAbout({ x: -100, y: 0 }, 2, 1, { x: 100, y: 0 }), { x: 0, y: 0 });
  assert.deepEqual(zoomAbout({ x: 30, y: -20 }, 1, 1, { x: 7, y: 9 }), { x: 30, y: -20 });
});

test("a size is written as a person reads it", () => {
  assert.equal(fileSize(0), "0 B");
  assert.equal(fileSize(900), "900 B");
  assert.equal(fileSize(212 * 1024), "212 KB");
  assert.equal(fileSize(1.25 * 1024 * 1024), "1.3 MB");
});

test("a picture that cannot be looked at is said in a sentence of ours, one for each reason, never the service's own", () => {
  const said = (code: string | null, message = "原句") => unreadable(code, message);
  assert.equal(said("TOO_LARGE").words, "这张图超过 10 MB，这里看不了。");
  assert.equal(said("IMAGE_TOO_LARGE").words, said("TOO_LARGE").words);
  assert.match(said("MEDIA_REFUSED", "这个 Session 的图片和附件已达 256 MB 上限，没有保存").words, /这个会话存的图满了（256 MB）/);
  assert.match(said("MEDIA_REFUSED", "整个实例的图片和附件已达 8192 MB 上限，没有保存").words, /服务里存图片的地方满了/);
  assert.match(said("MEDIA_REFUSED", "磁盘剩余空间不足，暂时不保存图片和附件，先清理磁盘").words, /磁盘/);
  assert.match(said("READ_ONLY").words, /服务现在只读/);
  for (const code of ["OFFLINE", "UNREACHABLE"]) assert.match(said(code).words, /连不上服务/);
  assert.match(said("NOT_FOUND").words, /找不到/);
  for (const code of ["SOMETHING_NEW", null]) {
    assert.equal(said(code, "内部原句").words, "这张图现在看不了。");
    assert.ok(said(code).again);
  }
  for (const code of ["TOO_LARGE", "IMAGE_TOO_LARGE", "NOT_AN_IMAGE"]) assert.ok(!said(code).again, `${code}: trying again cannot help`);
  // Said over an old picture that could not be read anew: a few words, and nothing where it cannot be told whether the picture changed.
  assert.equal(said("MEDIA_REFUSED", "这个 Session 的图片和附件已达 256 MB 上限，没有保存").short, "会话存的图满了");
  assert.equal(said("MEDIA_REFUSED", "整个实例的图片和附件已达 8192 MB 上限，没有保存").short, "服务存的图满了");
  assert.equal(said("MEDIA_REFUSED", "磁盘剩余空间不足，暂时不保存图片和附件，先清理磁盘").short, "服务那台电脑磁盘不够了");
  for (const code of ["TOO_LARGE", "IMAGE_TOO_LARGE"]) assert.equal(said(code).short, "新的超过 10 MB");
  assert.equal(said("NOT_FOUND").short, "文件不在了");
  assert.equal(said("FORBIDDEN").short, "没有权限看新的");
  for (const code of ["MEDIA_REFUSED", "NOT_AN_IMAGE", "SOMETHING_NEW", null]) assert.equal(said(code).short, "新的没读到");
  for (const code of ["OFFLINE", "UNREACHABLE"]) assert.equal(said(code).short, null);
});

test("a vector picture is given a size by its viewBox when it states none, and its namespace when it lacks one", () => {
  const size = (text: string) => { const found = svgPicture(text); return [found.w, found.h]; };
  assert.deepEqual(size(`<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60px"></svg>`), [120, 60]);
  assert.deepEqual(size(`<svg width="100" viewBox="0 0 10 5"/>`), [100, 50]);
  assert.deepEqual(size(`<svg height="100" viewBox="0,0,10,5"/>`), [200, 100]);
  assert.deepEqual(size(`<svg viewBox="0 0 24 24"/>`), [480, 480]);
  assert.deepEqual(size(`<svg viewBox='0 0 200 100'/>`), [480, 240]);
  assert.deepEqual(size(`<svg width="100%" height="100%" viewBox="0 0 4 8"/>`), [240, 480]);
  assert.deepEqual(size(`<svg/>`), [300, 150]);
  assert.deepEqual(size(`<?xml version="1.0"?>\n<!-- <svg width="1"> -->\n<!DOCTYPE svg>\n<svg width="30" height="30" data-note="a > b"/>`), [30, 30]);
  assert.equal(svgPicture(`<svg viewBox="0 0 1 1"><rect width="1"/></svg>`).text,
    `<svg width="480" height="480" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1"/></svg>`);
  assert.equal(svgPicture(`<!-- a --><svg width="100%" height='50%' viewBox="0 0 2 1" xmlns="http://www.w3.org/2000/svg"/>`).text,
    `<!-- a --><svg width="480" height="240" viewBox="0 0 2 1" xmlns="http://www.w3.org/2000/svg"/>`);
  const whole = `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"/>`;
  assert.equal(svgPicture(whole).text, whole);
  assert.match(svgPicture(`<svg width="1" height="1"><use xlink:href="#a"/></svg>`).text, /xmlns:xlink=/);
});

test("a vector file written wrong is answered at once: a root or a comment that never closes", () => {
  for (const text of ["<svg ".repeat(20_000), "<!-- ".repeat(100_000)]) {
    const began = performance.now();
    assert.deepEqual(svgPicture(text), { text, w: 300, h: 150 });
    assert.ok(performance.now() - began < 500, `${text.slice(0, 4)}…`);
  }
  // What stands inside a comment that never closes is no root.
  assert.deepEqual(svgPicture(`<!-- <svg width="1" height="1"/>`).w, 300);
});
