import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { BROWSER_PAGE_CONTEXT_EPILOGUE } from "../src/index.ts";
import { buildFailureReport } from "../src/failure-report.ts";

const context = snapshot => `# Instructions\n\n- fix it\n\n# Test info\n\n- Name: a\n\n# Error details\n\n\`\`\`\nError: no\n\`\`\`\n\n\`\`\`yaml\n${snapshot}\n\`\`\`\n\n# Test source\n\n\`\`\`ts\nawait secretLookingSource();\n\`\`\`\n`;

test("the browser epilogue prints only the page snapshot (not the instructions, error or test source) of each failed test, keeps the exit status, and is silent on success", t => {
  const dir = mkdtempSync(join(tmpdir(), "factory-page-context-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of ["a-desktop", "b-mobile"]) { mkdirSync(join(dir, "test-results", name), { recursive: true }); writeFileSync(join(dir, "test-results", name, "error-context.md"), context(`- generic [ref=e2]: ${name}`)); }
  mkdirSync(join(dir, "test-results", "c-no-context"));
  const run = command => spawnSync("/bin/sh", ["-lc", `${command}${BROWSER_PAGE_CONTEXT_EPILOGUE}`], { cwd: dir, encoding: "utf8" });
  const failed = run("echo ran && sh -c 'exit 3'");
  assert.equal(failed.status, 3);
  assert.equal(failed.stdout, "ran\n" + ["a-desktop", "b-mobile"].map(name =>
    `\n[page-context test-results/${name}/error-context.md]\n\`\`\`yaml\n- generic [ref=e2]: ${name}\n\`\`\`\n\n[/page-context]\n`).join(""));
  const passed = run("echo ran && true");
  assert.equal(passed.status, 0);
  assert.equal(passed.stdout, "ran\n");
  const none = spawnSync("/bin/sh", ["-lc", `false${BROWSER_PAGE_CONTEXT_EPILOGUE}`], { cwd: mkdtempSync(join(dir, "empty-")), encoding: "utf8" });
  assert.equal(none.status, 1);
  assert.equal(none.stdout, "");
});

test("epilogue output is bounded per snapshot and by count, and round-trips into the failure report", async t => {
  const dir = mkdtempSync(join(tmpdir(), "factory-page-context-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (let i = 0; i < 9; i++) { mkdirSync(join(dir, "test-results", `t${i}`), { recursive: true }); writeFileSync(join(dir, "test-results", `t${i}`, "error-context.md"), context(Array.from({ length: 500 }, (_, n) => `- generic [ref=e${n}]: row ${n}`).join("\n"))); }
  const out = spawnSync("/bin/sh", ["-lc", `false${BROWSER_PAGE_CONTEXT_EPILOGUE}`], { cwd: dir, encoding: "utf8" }).stdout;
  assert.equal(out.match(/^\[page-context /gm).length, 6);
  assert(out.length < 6 * 4200);
  const log = join(dir, "check.log");
  writeFileSync(log, `Running 1 test using 1 worker\n\n  1) [desktop] › test/a.spec.ts:3:1 › shows rows ────\n\n    Error: expect(locator).toBeVisible() failed\n\n    Locator: getByText('row 900')\n    Expected: visible\n\n    Error Context: test-results/t0/error-context.md\n\n  1 failed\n${out}`);
  const report = await buildFailureReport({ identity: { workOrderId: "w", runId: "r", step: 1, candidateTree: "a".repeat(40) }, checks: [{ command: "npx playwright test", status: "failed", exitCode: 1, reason: null, logPath: log }] });
  assert.equal(report.failures.length, 1);
  assert.match(report.failures[0].page, /^- generic: row 0\n- generic: row 1\n/);
  assert(report.failures[0].page.length <= 1500);
});
