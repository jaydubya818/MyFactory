import assert from "node:assert/strict";
import test from "node:test";
import { assertCompletionEvent } from "../src/completion-events.ts";

test("completion accepts only text items and the model-metadata diagnostic", () => {
  assert.doesNotThrow(() => assertCompletionEvent(undefined));
  assert.doesNotThrow(() => assertCompletionEvent({ type: "agent_message" }));
  assert.doesNotThrow(() => assertCompletionEvent({ type: "reasoning" }));
  // Exact diagnostic seen on the hosted run 09eeeb4c (codex 0.163.0, gpt-5.4-mini-2026-03-17).
  assert.doesNotThrow(() => assertCompletionEvent({ type: "error",
    message: "Model metadata for `gpt-5.4-mini-2026-03-17` not found. Defaulting to fallback metadata; this can degrade performance and cause issues." }));
});

test("completion still refuses tools and every other error", () => {
  for (const item of [{ type: "command_execution" }, { type: "file_change" }, { type: "mcp_tool_call" }, { type: "web_search" },
    { type: "error", message: "stream disconnected" }, { type: "error", message: "Model metadata for `x` not found" }, { type: "error" },
    { type: "error", message: "prefix Model metadata for `x` not found. " }])
    assert.throws(() => assertCompletionEvent(item), /Completion tools are not permitted/);
});
