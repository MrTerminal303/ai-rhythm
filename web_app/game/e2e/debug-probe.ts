// e2e/debug-probe.ts — reusable runtime diagnostics for the failed e2e rows.
// Attach to any page, and on a failing test it dumps console/page errors, the
// last N WebSocket frames, and a DOM+store snapshot to testInfo.outputPath +
// attaches the JSON to the HTML report. This surfaces residual state issues
// (inert left on a lobby container, a disabled pick button, a missing DO
// frame, a WebKit audio-unsupported state) without re-running a trace.

import fs from "node:fs";
import path from "node:path";
import type { Page, TestInfo } from "@playwright/test";

export interface PageDiagnostics {
  consoleErrors: string[];
  pageErrors: string[];
  wsFrames: Array<{ dir: "in" | "out"; ts: number; payload: string }>;
  dumpState: (label: string) => Promise<void>;
  flushToTestInfo: (testInfo: TestInfo) => Promise<void>;
}

export function attachDiagnostics(page: Page, tag: string): PageDiagnostics {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const wsFrames: Array<{ dir: "in" | "out"; ts: number; payload: string }> = [];
  const snapshots: Array<Record<string, unknown>> = [];

  page.on("console", (msg) => {
    if (msg.type() === "error" || msg.type() === "warning") {
      consoleErrors.push(`[${msg.type()}] ${msg.text()}`);
    }
  });

  page.on("pageerror", (err) => {
    pageErrors.push(err.stack ?? String(err.message));
  });

  page.on("websocket", (ws) => {
    ws.on("framesent", (f) => {
      wsFrames.push({ dir: "out", ts: Date.now(), payload: String(f.payload).slice(0, 500) });
    });
    ws.on("framereceived", (f) => {
      wsFrames.push({ dir: "in", ts: Date.now(), payload: String(f.payload).slice(0, 500) });
    });
  });

  const dumpState = async (label: string) => {
    const dom = await page
      .evaluate(() => {
        const safe = <T>(fn: () => T): T | "threw" => {
          try {
            return fn();
          } catch {
            return "threw";
          }
        };
        const w = window as unknown as {
          __w2?: Record<string, () => unknown>;
          __roomStore?: { getState?: () => unknown };
        };
        const inertEls = Array.from(document.querySelectorAll("[inert]")).map(
          (el) => `${el.tagName.toLowerCase()}#${el.id || "none"}`,
        );
        const disabledBtns = Array.from(document.querySelectorAll("button[disabled]")).map(
          (el) => el.getAttribute("data-testid") ?? el.textContent?.trim() ?? "button",
        );
        const testIds = Array.from(document.querySelectorAll("[data-testid]")).map((el) =>
          el.getAttribute("data-testid"),
        );
        return {
          url: location.href,
          visibilityState: document.visibilityState,
          inertEls,
          disabledBtns,
          visibleTestIds: testIds,
          w2: w.__w2
            ? {
                // Each __w2 method may throw (the clock is only created once a run
                // starts) — read them defensively so a pre-start snapshot still works.
                phase: safe(() => w.__w2?.phase?.()),
                chartTimeMs: safe(() => w.__w2?.chartTimeMs?.()),
                atlas: safe(() => w.__w2?.atlas?.()),
              }
            : null,
          roomStore: w.__roomStore?.getState ? safe(() => w.__roomStore?.getState?.()) : null,
        };
      })
      .catch((e) => ({ evalError: String(e) }));

    snapshots.push({ label, ts: Date.now(), ...dom });
  };

  const flushToTestInfo = async (testInfo: TestInfo) => {
    // Always dump: the caller's `finally` runs while the test body is still
    // executing, so `testInfo.status` is still the default "passed" — a
    // status-guard here would skip the very failure we want to diagnose.
    // Attaching on a passing test just adds an inert artifact.
    await dumpState("on-flush");
    const report = {
      tag,
      title: testInfo.title,
      project: testInfo.project.name,
      consoleErrors,
      pageErrors,
      lastWsFrames: wsFrames.slice(-40),
      snapshots,
    };
    const outPath = testInfo.outputPath(`diag-${tag}.json`);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2), "utf8");
    await testInfo.attach(`diag-${tag}`, {
      path: outPath,
      contentType: "application/json",
    }).catch(() => {});
  };

  return { consoleErrors, pageErrors, wsFrames, dumpState, flushToTestInfo };
}
