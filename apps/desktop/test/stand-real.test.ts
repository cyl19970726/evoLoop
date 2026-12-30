import assert from "node:assert/strict";
import test from "node:test";
import { entryOf } from "../scripts/stand/real.ts";

const bundled = [
  { slug: "gpt-new", display_name: "GPT New", description: "its own", priority: 4, visibility: "hide", tool_mode: "code_mode_only", use_responses_lite: true, base_instructions: "its own words", model_messages: { a: 1 },
    apply_patch_tool_type: "freeform", supports_search_tool: true, context_window: 500_000, max_context_window: 872_000, input_modalities: ["text", "image"],
    supported_reasoning_levels: [{ effort: "low", description: "quick" }, { effort: "medium", description: "" }, { effort: "ultra", description: "long" }], default_reasoning_level: "medium" },
  { slug: "gpt-old", display_name: "GPT Old", priority: 9, visibility: "list", use_responses_lite: false, base_instructions: "edit files only with the patch tool", model_messages: { b: 1 },
    apply_patch_tool_type: "freeform", supports_search_tool: true, upgrade: { model: "gpt-new" }, availability_nux: { message: "new" }, service_tiers: [{ id: "priority" }], additional_speed_tiers: ["fast"],
    context_window: 272_000, max_context_window: 272_000, supported_reasoning_levels: [{ effort: "medium", description: "" }], default_reasoning_level: "medium" },
];

test("a model the engine carries keeps the engine's own entry behind the gateway: only its name changes, and what the gateway gives less of", () => {
  const own = bundled[0]!, entry = entryOf(bundled, { id: "codex/gpt-new", context_window: 600_000, reasoning_levels: ["low", "medium", "ultra"], modalities: { input: ["text", "image"] } });
  assert.deepEqual(entry, { ...own, slug: "codex/gpt-new", visibility: "list", max_context_window: 600_000 });
  assert.equal(entryOf(bundled, { id: "gateway/codex/gpt-new" }).base_instructions, "its own words", "the name is what stands after the last slash");
  assert.equal(entryOf(bundled, { id: "codex/gpt-new", context_window: 500_000, max_context_window: 872_000 }).max_context_window, 872_000, "the gateway's own upper limit, where it says one");
  const less = entryOf(bundled, { id: "codex/gpt-new", context_window: 300_000, reasoning_levels: ["ultra", "low"], modalities: { input: ["text"] } });
  assert.deepEqual([less.context_window, less.max_context_window], [300_000, 300_000], "the smaller window of the two");
  assert.deepEqual([less.supported_reasoning_levels, less.default_reasoning_level, less.input_modalities], [[{ effort: "low", description: "quick" }, { effort: "ultra", description: "long" }], "low", ["text"]], "nothing the gateway does not take");
  assert.throws(() => entryOf(bundled, { id: "codex/gpt-new", reasoning_levels: ["other"] }), /at none of the depths/);
  for (const said of [{}, { context_window: 0, max_context_window: 0, reasoning_levels: [], modalities: { input: [] } }])
    assert.deepEqual(entryOf(bundled, { id: "codex/gpt-new", ...said }), { ...own, slug: "codex/gpt-new", visibility: "list" }, "a gateway that says nothing takes nothing away");
});

test("a model the engine does not carry is made from a plain entry, with the patch tool and without another model's words", () => {
  const entry = entryOf(bundled, { id: "kimi/k-new", context_window: 1_000_000, reasoning_levels: ["none", "low", "high"], modalities: { input: ["text", "image", "video"] } });
  assert.equal(entry.slug, "kimi/k-new"); assert.equal(entry.base_instructions, "edit files only with the patch tool");
  assert.deepEqual([entry.apply_patch_tool_type, entry.supports_search_tool, entry.model_messages, entry.context_window], ["freeform", false, null, 272_000]);
  assert.deepEqual([entry.input_modalities, entry.default_reasoning_level], [["text", "image"], "low"]);
  assert.deepEqual([entry.upgrade, entry.availability_nux, entry.service_tiers, entry.additional_speed_tiers], [null, null, [], []]);
  assert.throws(() => entryOf([bundled[0]!], { id: "kimi/k-new" }), /no plain model entry/);
});
