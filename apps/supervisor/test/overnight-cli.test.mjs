import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../../../scripts/overnight-run.mjs", import.meta.url));

function run(args, overrides = {}, dataDir) {
  const env = {
    PATH: process.env.PATH,
    FACTORY_OVERNIGHT_REPOSITORY: "owner/repo",
    FACTORY_OVERNIGHT_REPOSITORY_PATH: "/tmp/checkout",
    FACTORY_OVERNIGHT_DATA_DIR: dataDir,
    ...overrides,
  };
  return spawnSync(process.execPath, [script, ...args], { env, encoding: "utf8", timeout: 30_000 });
}

test("a bad configuration exits 2 with a readable message and no stack trace", () => {
  const dir = mkdtempSync(join(tmpdir(), "overnight-cli-"));
  try {
    const result = run([], { FACTORY_OVERNIGHT_REPOSITORY: "not-a-repo" }, dir);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /^overnight: FACTORY_OVERNIGHT_REPOSITORY must be owner\/repo/);
    assert.doesNotMatch(result.stderr, /\n\s+at /);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("--ignore-window is refused unless the run is a dry run", () => {
  const dir = mkdtempSync(join(tmpdir(), "overnight-cli-"));
  try {
    const live = {
      FACTORY_OVERNIGHT_LIVE: "1",
      FACTORY_OVERNIGHT_TOKEN_FILE: "/tmp/token",
      FACTORY_OVERNIGHT_PRICING_REVISION: "test-revision",
    };
    const result = run(["--ignore-window"], live, dir);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /--ignore-window is only allowed with a dry run/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a fresh run lock makes the runner exit 0 without acting", () => {
  const dir = mkdtempSync(join(tmpdir(), "overnight-cli-"));
  try {
    mkdirSync(join(dir, "overnight"), { recursive: true });
    writeFileSync(join(dir, "overnight", "run.lock"), "");
    const result = run(["--dry-run"], {}, dir);
    assert.equal(result.status, 0);
    assert.match(result.stderr, /another overnight run holds the lock; exiting without action/);
    assert.equal(result.stdout, "");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
