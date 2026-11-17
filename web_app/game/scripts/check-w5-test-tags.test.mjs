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

// C-1 (fix round 1): the SUGAR forms the real specs use — the template-literal
// title `test(`w5-...`, ...)` + the singular `{ tag: "@floor" }` key. These
// mirror `e2e/w5-design.spec.ts` / `e2e/w5-viewport.spec.ts` verbatim; the
// validator must read them exactly as it reads the array form.
test("sugar forms — template-literal title + `tag:` key (the real spec syntax)", () => {
  const dir = join(tmp, "sugar");
  dirNeeds(dir);
  const floorFile = join(dir, "w5-floor-sugar.spec.ts");
  writeFileSync(
    floorFile,
    `import { test } from "@playwright/test";\ntest(\`w5-sugar: floor-only via the singular tag key (FLOOR)\`, { tag: "@floor" }, async () => {\n  // fixture body\n});\n`,
  );
  const bothFile = join(dir, "w5-both-sugar.spec.ts");
  writeFileSync(
    bothFile,
    `import { test } from "@playwright/test";\n` +
      `test("w5-sugar: both-tagged via array + singular key", { tags: ["@floor"], tag: "@complete" }, async () => {\n  // fixture body\n});\n` +
      `test("w5-sugar: singular-sugar floor-only row", { tag: "@floor" }, async () => {\n  // fixture body\n});\n` +
      `test("w5-sugar: untagged row", {}, async () => {\n  // fixture body\n});\n`,
  );
  const { code, stdout } = runValidator(dir);
  // The both-tagged + untagged rows fail; the singular-sugar floor-only row
  // passes (exactly one of floor / complete).
  assert.notEqual(code, 0, `the violating sugar rows must fail (got exit ${code}):\n${stdout}`);
  assert.ok(
    stdout.includes("w5-both-sugar.spec.ts:w5-sugar: both-tagged via array + singular key"),
    `the both-tagged sugar id is listed:\n${stdout}`,
  );
  assert.ok(
    stdout.includes("w5-both-sugar.spec.ts:w5-sugar: untagged row"),
    `the untagged sugar id is listed:\n${stdout}`,
  );
  assert.ok(
    !stdout.includes("w5-sugar: singular-sugar floor-only row"),
    `the singular-sugar floor-only row is NOT listed:\n${stdout}`,
  );
});
