#!/usr/bin/env node
// scripts/check-w5-test-tags.mjs — the P1-3 R10→R11 W5 e2e tag validator.
//
// EVERY W5 e2e test MUST carry EXACTLY ONE of `@floor` or `@complete` in its
// Playwright tag — a test carrying BOTH is a violation just as much as an
// untagged test. Because the project is developed from Windows PowerShell,
// the validator is a small Node script (not a `grep` pipeline) so it works
// identically in CI.
//
// CLI contract (P2-8 R36):
//   node scripts/check-w5-test-tags.mjs                     # NORMAL mode
//   node scripts/check-w5-test-tags.mjs --dry-run --fixtures-dir <dir>   # DRY-RUN mode
//
// NORMAL mode: runs `playwright test --list --reporter=json` in the W5
// working tree, parses the JSON test list, and applies the exactly-one-tag
// rule. Non-zero exit + the offending test ids on stdout if any W5 test
// fails the rule; exit 0 otherwise.
//
// DRY-RUN mode: does NOT invoke Playwright — it reads the spec files in
// `<dir>` directly, extracts the `test("<id>", ...)` titles + the `tags`
// array on each test call, and applies the SAME exactly-one-tag rule. This
// is how the validator's own test (check-w5-test-tags.test.mjs) exercises
// the rule without a real Playwright project.
//
// Invalid CLI arguments (e.g. `--dry-run` without `--fixtures-dir`, an
// unknown flag, or `--fixtures-dir` pointing at a nonexistent path): a
// non-zero exit + a usage message — NOT a silently-passed validation.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url)); // scripts/ (abs)
const ROOT = resolve(HERE, ".."); // web_app/game

// The Playwright JSON reporter STRIPS the `@` from each tag (`test.tags.map
// tag => tag.substring(1)`); the dry-run path reads the raw source strings.
// Both paths are normalized to the `@`-stripped form below.
const FLOOR = "floor";
const COMPLETE = "complete";

function usage() {
  process.stderr.write(
    [
      "usage:",
      "  node scripts/check-w5-test-tags.mjs",
      "  node scripts/check-w5-test-tags.mjs --dry-run --fixtures-dir <dir>",
      "",
      "W5 e2e tag validator: every `w5-*.spec.ts` test MUST carry EXACTLY ONE of",
      "`@floor` or `@complete` in its Playwright `tags` — both, or neither, is a violation.",
    ].join("\n"),
  );
  process.exit(2);
}

// Parse the CLI. `--dry-run` + `--fixtures-dir <dir>` is DRY-RUN; no flags is
// NORMAL; anything else (unknown flag, `--dry-run` without `--fixtures-dir`,
// missing/invalid `<dir>`) is a usage error.
function parseArgs(argv) {
  let dryRun = false;
  let fixturesDir = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") {
      dryRun = true;
    } else if (a === "--fixtures-dir") {
      if (i + 1 >= argv.length) {
        process.stderr.write("error: --fixtures-dir requires a <dir> argument\n");
        usage();
      }
      fixturesDir = resolve(argv[++i]);
    } else {
      process.stderr.write(`error: unknown argument "${a}"\n`);
      usage();
    }
  }
  if (fixturesDir !== null && dryRun) {
    if (!existsSync(fixturesDir)) {
      process.stderr.write(`error: --fixtures-dir does not exist: ${fixturesDir}\n`);
      usage();
    }
  } else if (fixturesDir !== null) {
    // --fixtures-dir without --dry-run is not a documented combination.
    process.stderr.write("error: --fixtures-dir is only valid with --dry-run\n");
    usage();
  }
  return { dryRun, fixturesDir };
}

/**
 * Collect the W5 tests' `id` + `tags` from a `playwright test --list` JSON
 * report. `list` is the parsed `--reporter=json` output: `{ suites: [...] }`,
 * each suite carrying `specs: [{ title, file, tags }]`. Only the W5 specs
 * (`w5-*.spec.ts`) are collected.
 */
function collectFromPlaywrightList(list) {
  const out = [];
  const visit = (suite) => {
    if (suite.specs !== undefined) {
      for (const spec of suite.specs) {
        if (!/w5-.*\.spec\.ts$/.test(spec.file ?? "")) continue;
        out.push({ id: `${spec.file}:${spec.title}`, tags: spec.tags ?? [] });
      }
    }
    if (suite.suites !== undefined) {
      for (const child of suite.suites) visit(child);
    }
  };
  for (const s of list.suites ?? []) visit(s);
  return out;
}

/** Run `playwright test --list --reporter=json` in the web app's dir. */
function listViaPlaywright() {
  const webDir = join(ROOT, "apps", "web");
  const cli = join(webDir, "node_modules", "@playwright", "test", "cli.js");
  const res = spawnSync(process.execPath, [cli, "test", "--list", "--reporter=json"], {
    cwd: webDir,
    encoding: "utf-8",
    maxBuffer: 1024 * 1024 * 256,
  });
  if (res.status !== 0 || res.stdout === undefined || res.stdout === "") {
    process.stderr.write(
      `playwright test --list failed (exit ${res.status ?? "?"}):\n${res.stderr ?? ""}\n${res.stdout ?? ""}`,
    );
    process.exit(1);
  }
  const parsed = JSON.parse(res.stdout);
  return collectFromPlaywrightList(parsed);
}

/**
 * Extract the W5 tests' `id` + `tags` straight from the spec FILES in `dir`
 * (the dry-run path — no Playwright). Matches `test("title", ...)` AND
 * `` test(`title`, ...) `` calls (the real specs' template-literal titles)
 * and reads the options object's `tags: [...]` array OR the singular
 * `tag: "..."` sugar key (the two are equivalent in Playwright).
 *
 * The id is `<rel-path>:<title>` so it lines up with the normal-mode ids.
 * Tags come from the `tags:` array's string members + a singular `tag: "..."`
 * key, read within a bounded window after the title string (the fixture
 * cases the validator's own test constructs put the options object
 * immediately after the title).
 */
function collectFromFiles(dir) {
  const out = [];
  const files = readdirSync(dir, { recursive: true })
    .map(String)
    .filter((f) => /w5-.*\.spec\.[cm]?[jt]s$/.test(f));
  for (const rel of files) {
    const text = readFileSync(join(dir, rel), "utf-8");
    // Straight quotes (' / ") OR backticks for the title argument.
    // The title is single-line; the next arg (the options object / handler)
    // starts immediately after the closing quote.
    const callRe = /\btest\s*\(\s*(['"`])([^\n`'"]*)\1/g;
    let m;
    while ((m = callRe.exec(text)) !== null) {
      const title = m[2];
      // The options object (`{ tag: ... }` / `{ tags: [...] }`) sits between
      // the title's closing quote and the test BODY's `=> {`. A bounded
      // 4000-char tail window would bleed into the NEXT test's options and
      // double-attribute its tags; cut at the first `=>` after the options.
      const afterTitle = m.index + m[0].length;
      const tail = text.slice(afterTitle, afterTitle + 4000);
      const window = tail.slice(0, tail.indexOf("=>"));
      out.push({ id: `${rel}:${title}`, tags: extractTagsArray(window) });
      callRe.lastIndex = afterTitle;
    }
  }
  return out;
}

/** Normalize a tag to the `@`-stripped form (the JSON reporter's form). */
function normTag(t) {
  return String(t).replace(/^@/, "");
}

/** Read the `tags: [...]` array's string members (OR the singular
 *  `tag: "..."` sugar key — equivalent in Playwright) from a source window. */
function extractTagsArray(window) {
  const members = [];
  const m = /\btags\s*:\s*\[([^\]]*)\]/.exec(window);
  if (m !== null) {
    const strRe = /(['"])([\s\S]*?)\1/g;
    let sm;
    while ((sm = strRe.exec(m[1])) !== null) members.push(normTag(sm[2]));
  }
  // Singular sugar form: `{ tag: "@floor" }` — bounded by `[^A-Za-z]tag` so
  // it does NOT match inside `tags:`, `tags`, or `staggered`. A real array
  // key `tags: [...]` is NOT a singular key — its members are read above.
  const singular = window.replace(/tags\s*:\s*\[[^\]]*\]/g, "");
  const s = /[^A-Za-z]tag\s*:\s*(['"])((?:[^'\\]|\\.)+)\1/.exec(singular);
  if (s !== null) members.push(normTag(s[2]));
  return members;
}

/** The exactly-one-tag rule: `hasFloor XOR hasComplete` (both paths
 *  normalized to the `@`-stripped form). */
function violations(tests) {
  const bad = [];
  for (const t of tests) {
    const tags = t.tags.map(normTag);
    const hasFloor = tags.includes(FLOOR);
    const hasComplete = tags.includes(COMPLETE);
    // XOR: exactly one must hold. Both (or neither) → offending id.
    if (hasFloor === hasComplete) bad.push(t.id);
  }
  return bad;
}

function main() {
  const args = process.argv.slice(2);
  const { dryRun, fixturesDir } = parseArgs(args);
  // DRY-RUN with no valid dir is a usage error above; guard here too so a
  // direct call cannot reach collectFromFiles(null).
  if (dryRun && fixturesDir === null) usage();
  const tests = dryRun ? collectFromFiles(fixturesDir) : listViaPlaywright();
  const bad = violations(tests);
  if (bad.length === 0) {
    process.stdout.write(
      `OK — ${tests.length} W5 test(s), every one carries exactly one of ${FLOOR} / ${COMPLETE}.\n`,
    );
    process.exit(0);
  }
  process.stdout.write(
    [
      `FAIL — ${bad.length} of ${tests.length} W5 test(s) do not satisfy "exactly one of ${FLOOR} / ${COMPLETE}" (both-tagged and untagged are both violations):`,
      ...bad.map((id) => `  - ${id}`),
      "",
    ].join("\n"),
  );
  process.exit(1);
}

main();
