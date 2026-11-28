import assert from "node:assert/strict";
import test from "node:test";
import { renderSummary } from "../../../scripts/overnight/runner.mjs";

const base = { mode: "live", outcome: "no_issue", detail: "No open issue labeled factory:overnight is eligible tonight.", night: "2026-11-15" };

test("summary header names the night, mode and outcome", () => {
  const text = renderSummary(base);
  assert.match(text, /^# MyFactory overnight — night of 2026-11-15\n/);
  assert.match(text, /- Mode: live/);
  assert.match(text, /- Outcome: \*\*no_issue\*\*/);
  assert.doesNotMatch(text, /Your morning decision/);
});

test("a run outside the window says so instead of printing a night", () => {
  assert.match(renderSummary({ ...base, night: null }), /night of \(outside window\)/);
});

test("spend line shows settled, ceiling and any UNKNOWN exposure", () => {
  const settled = renderSummary({ ...base, spend: { status: "KNOWN", settledMicrousd: 420_000, ceilingMicrousd: 1_350_000 } });
  assert.match(settled, /- Spend: KNOWN · 0\.4200 USD settled of 1\.35 USD ceiling/);
  assert.doesNotMatch(settled, /UNKNOWN exposure/);
  const unknown = renderSummary({ ...base, spend: { status: "UNKNOWN", settledMicrousd: 0, ceilingMicrousd: 1_350_000, unknownExposureMicrousd: 336_864 } });
  assert.match(unknown, /UNKNOWN exposure 0\.3369 USD/);
});

test("missing issue sections, skipped issues and notes get their own headings", () => {
  const text = renderSummary({ ...base, outcome: "needs_clarification",
    missing: ["## Allowed paths", "## Checks"],
    skipped: [{ number: 12, reason: "held by factory:hold" }, { number: 9, reason: "author not allowed" }],
    notes: ["Policy unreadable: ECONNREFUSED"] });
  assert.match(text, /## Issue needs\n- ## Allowed paths\n- ## Checks/);
  assert.match(text, /## Skipped issues\n- #12: held by factory:hold\n- #9: author not allowed/);
  assert.match(text, /## Notes\n- Policy unreadable: ECONNREFUSED/);
});

test("empty sections are left out entirely", () => {
  const text = renderSummary({ ...base, missing: [], skipped: [], notes: [] });
  assert.doesNotMatch(text, /## Issue needs|## Skipped issues|## Notes/);
});

test("a ready night with a publication request points at Touch ID approval, not a new request", () => {
  const text = renderSummary({ ...base, outcome: "ready_for_review", publication: { id: "pub-1" } });
  assert.match(text, /Publication request created: `pub-1`/);
  assert.match(text, /2\. Approve the publication request \(Touch ID\), then publish the draft PR\./);
  assert.match(text, /3\. Review and merge the draft PR on GitHub yourself\. MyFactory never merges\./);
});

test("a ready night without a publication request tells the owner to request one", () => {
  const text = renderSummary({ ...base, outcome: "ready_for_review", publication: null });
  assert.match(text, /2\. Request publication, approve it \(Touch ID\), then publish the draft PR\./);
  assert.doesNotMatch(text, /Publication request created/);
});

test("the issue line links the issue and the WorkOrder line includes the run", () => {
  const text = renderSummary({ ...base, issue: { number: 41, title: "Tighten docs", url: "https://github.com/jaydubya818/MyFactory/issues/41" },
    workOrderId: "wo-1", runId: "run-1", state: "COMPLETED" });
  assert.match(text, /- Issue: \[#41 Tighten docs\]\(https:\/\/github\.com\/jaydubya818\/MyFactory\/issues\/41\)/);
  assert.match(text, /- WorkOrder: `wo-1` · run `run-1`/);
  assert.match(text, /- Factory state: COMPLETED/);
});

test("a dry run embeds the planned request as JSON", () => {
  const text = renderSummary({ ...base, mode: "dry-run", outcome: "planned", plan: { maxSpendUsd: 1.35 } });
  assert.match(text, /## Planned request \(dry run\)\n```json\n\{\n  "maxSpendUsd": 1\.35\n\}\n```/);
});
