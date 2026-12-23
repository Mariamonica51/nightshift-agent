import test from "node:test";
import assert from "node:assert/strict";
import { isAllowedChangedPath, validateChangedPaths, parseDiffStat } from "../src/safety.mjs";
import { parseCommand } from "../src/process.mjs";

test("allows ordinary source and test files", () => {
  assert.equal(isAllowedChangedPath("src/service.js"), true);
  assert.equal(isAllowedChangedPath("tests/service.test.js"), true);
});

test("blocks secrets, CI, dependencies and paths outside source roots", () => {
  for (const file of [".env", ".env.production", ".github/workflows/ci.yml", "node_modules/a.js", "infra/main.tf", "README.md", "../escape.js"]) {
    assert.equal(isAllowedChangedPath(file), false, file);
  }
});

test("validates a list of changed paths", () => {
  assert.deepEqual(validateChangedPaths(["src/a.js"]), { ok: true, rejected: [] });
  assert.equal(validateChangedPaths(["src/a.js", ".env"]).ok, false);
});

test("parses git diff stat", () => {
  assert.deepEqual(parseDiffStat(" 2 files changed, 10 insertions(+), 3 deletions(-)"), {
    files: 2, insertions: 10, deletions: 3, changedLines: 13
  });
});

test("rejects shell operators in configured commands", () => {
  assert.throws(() => parseCommand("npm test && rm -rf ."), /Unsafe command syntax/);
  assert.deepEqual(parseCommand("python -m pytest -q"), {
    command: "python", args: ["-m", "pytest", "-q"]
  });
});
