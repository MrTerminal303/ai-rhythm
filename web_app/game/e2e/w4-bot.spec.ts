// e2e/w4-bot.spec.ts — W4 T16 Stage 3D CI gate: headless DO correctness.
//
// Spawns the bot CLI in a child process (no direct module import — the bot
// is a Node --experimental-strip-types script outside this project's module
// graph). No browser, no audio clock, no jank. This is the PRIMARY
// DO-correctness gate in CI; the Playwright w4-round.spec.ts is the
// human-in-the-loop smoke test and is expected to be flaky on weak
// hardware (§5.3).
//
// Pre-requisites (same as the other w4 specs):
//   - wrangler dev running on 8788
//   - NEXT_PUBLIC_WORKER_ORIGIN exported into the build (gate: skip if unset)
//   - node available on PATH

import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";

const WORKER = (process.env.NEXT_PUBLIC_WORKER_ORIGIN ?? "").trim();
const ENABLED = WORKER !== "";

// Fixed relative path: this file lives in e2e/, the bot in tools/w4-bots/src/.
// No import.meta.url (e2e/ is not a module root; Node refuses it — see the
// "Failed to load ES module" error the import.meta version hit).
const BOT_SCRIPT = join(__dirname, "..", "tools", "w4-bots", "src", "bot.ts");

test.describe("W4 bot — headless DO correctness gate (CI primary)", () => {
  test.skip(!ENABLED, "NEXT_PUBLIC_WORKER_ORIGIN unset — no Worker origin in this build");

  test("two-player HOLD round: head+tail grade non-miss, opponent receives opp_judge", async () => {
    const origin = WORKER.replace(/^ws/, "http");
    let out = "";
    let exitCode = 0;
    try {
      out = execFileSync("node", ["--experimental-strip-types", BOT_SCRIPT, origin], {
        env: { ...process.env, W4_BOT_ORIGIN: origin },
        encoding: "utf-8",
        timeout: 120_000,
      });
    } catch (e: unknown) {
      const err = e as { status?: number; stdout?: string; stderr?: string; message?: string };
      exitCode = err.status ?? 1;
      out = `${err.stdout ?? ""}\n${err.stderr ?? ""}\n${err.message ?? ""}`;
    }
    process.stderr.write(out);
    expect(exitCode, `bot exited ${exitCode}:\n${out}`).toBe(0);
    expect(out).toMatch(/PASS/);
  });
});
