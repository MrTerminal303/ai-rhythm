#!/usr/bin/env node
// scripts/check-w5-test-tags.test.mjs — the validator's OWN test (P2-11 R12).
//
// A Node `node --test` file that constructs THREE deliberately-constructed
// fixture spec cases in a temp directory —
//   (a) untagged      (no `@floor` and no `@complete` → validator FAILS),
//   (b) both-tagged   (`@floor` AND `@complete` → validator FAILS),
//   (c) exactly-one   (`@floor` alone or `@complete` alone → validator PASSES),
// — invokes the validator as a subprocess with `--dry-run --fixtures-dir
// <dir>`, and asserts the exit code + the offending-id list.
//
// Run: `node --test scripts/check-w5-test-tags.test.mjs`
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url)); // scripts/
const VALIDATOR = join(HERE, "check-w5-test-tags.mjs");
const NODE = process.execPath;

/** Write a fixture spec file `w5-<case>.spec.ts` with a single test call
 *  carrying the given `tags` array, into `dir`. Returns the file's
 *  `<rel>:<title>` id the validator will report. */
function writeFixture(dir, name, title, tags) {
  const tagBody = tags.length === 0 ? "" : ` { tags: [${tags.map((t) => JSON.stringify(t)).join(", ")}] },`;
  const file = join(dir, `w5-${name}.spec.ts`);
  writeFileSync(
    file,
    `import { test } from "@playwright/test";\ntest("${title}"${tagBody}, async () => {\n  // fixture body\n});\n`,
  );
  return `w5-${name}.spec.ts:${title}`;
}

function runValidator(fixturesDir) {
  const res = spawnSync(NODE, [VALIDATOR, "--dry-run", "--fixtures-dir", fixturesDir], {
    encoding: "utf-8",
    maxBuffer: 1024 * 1024 * 32,
  });
  return { code: res.status, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
}

const tmp = mkdtempSync(join(tmpdir(), "w5-tag-fixtures-"));
try {
  test("(a) untagged → validator FAILS (non-zero exit, the untagged id listed)", () => {
    const dir = join(tmp, "untagged");
    dirNeeds(dir);
    const id = writeFixture(dir, "untagged", "an untagged W5 test", []);
    const { code, stdout } = runValidator(dir);
    assert.notEqual(code, 0, `untagged fixture must fail (got exit ${code}):\n${stdout}`);
    assert.ok(stdout.includes(id), `offending id not in output:\n${stdout}`);
  });

  test("(b) both-tagged → validator FAILS (non-zero exit, the both-tagged id listed)", () => {
    const dir = join(tmp, "both");
    dirNeeds(dir);
    const id = writeFixture(dir, "both", "a both-tagged W5 test", ["@floor", "@complete"]);
    const { code, stdout } = runValidator(dir);
    assert.notEqual(code, 0, `both-tagged fixture must fail (got exit ${code}):\n${stdout}`);
    assert.ok(stdout.includes(id), `offending id not in output:\n${stdout}`);
  });

  test("(c) exactly-one-tagged → validator PASSES (exit 0, no offending ids)", () => {
    const dir = join(tmp, "exact");
    dirNeeds(dir);
    writeFixture(dir, "floor-only", "a @floor-only W5 test", ["@floor"]);
    writeFixture(dir, "complete-only", "a @complete-only W5 test", ["@complete"]);
    const { code, stdout } = runValidator(dir);
    assert.equal(code, 0, `exactly-one-tagged fixture must pass:\n${stdout}\n${""}`);
    assert.ok(!/FAIL/.test(stdout), `no offending ids on a clean tree:\n${stdout}`);
  });

  test("invalid CLI (--dry-run without --fixtures-dir) → non-zero + usage, not a pass", () => {
    const res = spawnSync(NODE, [VALIDATOR, "--dry-run"], { encoding: "utf-8" });
    assert.notEqual(res.status, 0, `--dry-run without --fixtures-dir must be a usage error, not a pass`);
    const all = (res.stdout ?? "") + (res.stderr ?? "");
    assert.ok(/usage/.test(all), `a usage message is printed:\n${all}`);
  });
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

function dirNeeds(dir) {
  mkdirSync(dir, { recursive: true });
}
