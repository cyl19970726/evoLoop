import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { toldApart } from "../src/renderer/shell/apart";

const row = (id: string, name: string, runtime: "claude" | "codex", title = "登录页") => ({ id, title, model: { model: name, name, runtime } });
const said = (...rows: Array<ReturnType<typeof row>>) => Object.fromEntries(toldApart(rows));

describe("rows of one's own Sessions that go by one name", () => {
  it("says nothing of a row alone under its name", () => assert.deepEqual(said(row("a", "甲", "claude"), row("b", "乙", "codex", "导出")), {}));
  it("says the company where the two are not of one", () => assert.deepEqual(said(row("a", "甲", "claude"), row("b", "乙", "codex")), { a: "Claude Code", b: "Codex" }));
  it("says the model where they are of one company", () => assert.deepEqual(said(row("a", "甲", "claude"), row("b", "乙", "claude")), { a: "甲", b: "乙" }));
  it("says nothing where the model does not tell them apart either", () => assert.deepEqual(said(row("a", "甲", "claude"), row("b", "甲", "claude")), {}));
  it("says of each what tells it from the others of its name", () => {
    assert.deepEqual(said(row("a", "甲", "claude"), row("b", "乙", "claude"), row("c", "丙", "codex")), { a: "甲", b: "乙", c: "Codex" });
    assert.deepEqual(said(row("a", "甲", "claude"), row("b", "甲", "claude"), row("c", "丙", "codex")), { c: "Codex" });
  });
});
