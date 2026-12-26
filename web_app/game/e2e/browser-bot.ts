// Two-player browser bot driver.
//
// This deliberately uses Playwright's real keyboard API. It does NOT inject
// WebSocket frames, call the scoring endpoint, or invoke the game's internal
// judgement functions. The only clock seam is __w2.chartTimeMs(), which is an
// E2E/dev-only observation surface already used by the timing suite.

import type { Page } from "@playwright/test";
import { poolSlot } from "@airhythm/shared";

const LANE_KEYS = ["d", "f", "j", "k"] as const;
const CLOCK_LEAD_MS = 8;
const TAP_HOLD_MS = 55;
const HOLD_TAIL_EARLY_MS = 50;
const MAX_LATE_DOWN_MS = 115;

type LaneKey = (typeof LANE_KEYS)[number];
type BotEvent = {
  atMs: number;
  action: "down" | "up";
  noteId: number;
  lane: number;
  key: LaneKey;
};

export interface BrowserBotOptions {
  /** Small deterministic deviation from the chart time, in milliseconds. */
  timingOffsetMs: number;
  /** A label carried into the test evidence. */
  name: string;
}

export interface BrowserBotStats {
  name: string;
  timingOffsetMs: number;
  chartNoteCount: number;
  alreadyPassedNotes: number;
  scheduledNotes: number;
  startedNotes: number;
  skippedLateNotes: number;
  keyDownEvents: number;
  keyUpEvents: number;
  maxLateDownMs: number;
  firstObservedChartTimeMs: number;
  lastTargetTimeMs: number;
}

async function chartTime(page: Page): Promise<number> {
  return page.evaluate(() => {
    const w = window as unknown as { __w2?: { chartTimeMs(): number } };
    if (!w.__w2) throw new Error("The E2E chart clock (__w2) is unavailable");
    return w.__w2.chartTimeMs();
  });
}

async function waitForChartTime(page: Page, targetMs: number): Promise<number> {
  // Sleep most of the interval in Node, then poll only the final window.
  // This keeps the bot from spending many browser round trips waiting for
  // notes that are hundreds of milliseconds apart (important when both
  // browser contexts share one GPU/CPU).
  const now = await chartTime(page);
  const bulkWaitMs = targetMs - now - 25;
  if (bulkWaitMs > 15) await page.waitForTimeout(bulkWaitMs);

  await page.waitForFunction(
    (target) => {
      const w = window as unknown as { __w2?: { chartTimeMs(): number } };
      if (!w.__w2) return false;
      try {
        return w.__w2.chartTimeMs() >= target;
      } catch {
        return false;
      }
    },
    targetMs,
    { polling: 10, timeout: 8_000 },
  );
  return chartTime(page);
}

/**
 * Play every still-reachable note in the canonical `short` multiplayer chart.
 * Inputs are paced against the live audio clock, not wall-clock guesses.
 */
export async function playShortChartAsBrowserBot(
  page: Page,
  options: BrowserBotOptions,
): Promise<BrowserBotStats> {
  const slot = poolSlot("short");
  if (!slot) throw new Error('Canonical multiplayer pool "short" was not found');

  // Wait until the actual /play audio clock is running on this client.
  await page.waitForFunction(
    () => {
      const w = window as unknown as { __w2?: { chartTimeMs(): number } };
      if (!w.__w2) return false;
      try {
        return Number.isFinite(w.__w2.chartTimeMs());
      } catch {
        return false;
      }
    },
    undefined,
    { polling: 10, timeout: 30_000 },
  );

  const initialTime = await chartTime(page);
  // The room→play navigation takes a small, variable amount of time. Do not
  // fabricate misses for targets that had already passed before the bot began.
  const playableNotes = slot.chart.notes.filter((note) => note.t >= initialTime + 100);
  const events: BotEvent[] = [];

  for (const note of playableNotes) {
    const key = LANE_KEYS[note.lane];
    if (!key) throw new Error(`Unsupported lane ${note.lane} in note ${note.id}`);
    const target = note.t + options.timingOffsetMs;
    events.push({ atMs: target, action: "down", noteId: note.id, lane: note.lane, key });
    const releaseAt = note.type === "hold"
      ? target + (note.d ?? 0) - HOLD_TAIL_EARLY_MS
      : target + TAP_HOLD_MS;
    events.push({ atMs: releaseAt, action: "up", noteId: note.id, lane: note.lane, key });
  }

  // At equal chart times release old keys before pressing new ones. This makes
  // the scheduler deterministic for adjacent notes and chords.
  events.sort((a, b) =>
    a.atMs - b.atMs || (a.action === b.action ? a.lane - b.lane : a.action === "up" ? -1 : 1),
  );

  const pressed = new Set<LaneKey>();
  const startedNoteIds = new Set<number>();
  let skippedLateNotes = 0;
  let keyDownEvents = 0;
  let keyUpEvents = 0;
  let maxLateDownMs = 0;

  try {
    for (let cursor = 0; cursor < events.length;) {
      const eventTime = events[cursor]!.atMs;
      const batch: BotEvent[] = [];
      while (cursor < events.length && Math.abs(events[cursor]!.atMs - eventTime) < 0.5) {
        batch.push(events[cursor]!);
        cursor += 1;
      }

      // Wake shortly before the target. The following Playwright keyboard
      // call is the real input; the clock is only used to time that call.
      const observedTime = await waitForChartTime(page, eventTime - CLOCK_LEAD_MS);
      const lateness = Math.max(0, observedTime - eventTime);
      const downEvents = batch.filter((event) => event.action === "down");
      const upEvents = batch.filter((event) => event.action === "up");

      // If a DOWN is already outside the server's useful judgement window,
      // skip it instead of sending a misleading late hit. UPs are never
      // skipped: a previously held key must always be released.
      const viableDowns = downEvents.filter((event) => {
        if (lateness > MAX_LATE_DOWN_MS) {
          skippedLateNotes += 1;
          return false;
        }
        return true;
      });

      await Promise.all(viableDowns.map(async (event) => {
        if (!pressed.has(event.key)) {
          await page.keyboard.down(event.key);
          pressed.add(event.key);
          keyDownEvents += 1;
        }
        startedNoteIds.add(event.noteId);
      }));
      if (viableDowns.length > 0) {
        // This is a conservative upper bound: chart time immediately AFTER
        // the browser input call. The server judgement grade/ACK remains the
        // authoritative measurement of whether each note landed in-window.
        const afterDispatchTime = await chartTime(page);
        maxLateDownMs = Math.max(maxLateDownMs, Math.max(0, afterDispatchTime - eventTime));
      }

      await Promise.all(upEvents.map(async (event) => {
        // For skipped downs there is nothing to release. For a chord or hold,
        // release only once per lane key.
        if (pressed.has(event.key)) {
          await page.keyboard.up(event.key);
          pressed.delete(event.key);
          keyUpEvents += 1;
        }
      }));
    }
  } finally {
    // Teardown safety: never leave a synthetic key held if a timeout/error
    // occurs while the bot is playing.
    await Promise.all([...pressed].map(async (key) => {
      await page.keyboard.up(key).catch(() => {});
      keyUpEvents += 1;
    }));
  }

  return {
    name: options.name,
    timingOffsetMs: options.timingOffsetMs,
    chartNoteCount: slot.chart.notes.length,
    alreadyPassedNotes: slot.chart.notes.length - playableNotes.length,
    scheduledNotes: playableNotes.length,
    startedNotes: startedNoteIds.size,
    skippedLateNotes,
    keyDownEvents,
    keyUpEvents,
    maxLateDownMs,
    firstObservedChartTimeMs: initialTime,
    lastTargetTimeMs: events.at(-1)?.atMs ?? initialTime,
  };
}
