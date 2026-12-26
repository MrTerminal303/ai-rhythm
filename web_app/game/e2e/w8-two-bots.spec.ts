// W8 — real two-browser automated multiplayer match.
// Both players use independent browser contexts and real Playwright keyboard
// input, paced against each page's live audio clock. The Worker remains the
// authority: test assertions read its judge_ack/state/opp_judge/round_result
// frames as received by the two clients.

import { expect, test } from "@playwright/test";
import { poolSlot } from "@airhythm/shared";
import {
  ENABLED,
  judgeAckFrames,
  oppJudgeFrames,
  roundResultFrames,
  twoContextShortRound,
} from "./w4-helpers";
import { playShortChartAsBrowserBot } from "./browser-bot";

const WORKER = (process.env.NEXT_PUBLIC_WORKER_ORIGIN ?? "").trim();

test.describe("W8 — two automated browser players", () => {
  test.skip(!ENABLED, "Requires a running local Cloudflare Worker and NEXT_PUBLIC_WORKER_ORIGIN");

  test("two independent bots complete the short multiplayer chart through real keyboard input", async ({ browser }, testInfo) => {
    test.setTimeout(180_000);
    const room = await twoContextShortRound(browser);
    const { pageA, pageB, trackA, trackB, urlA } = room;

    try {
      // Keep both renderers active. Chromium is configured without background
      // timer throttling; bringing each page to the foreground once also
      // prevents browser focus state from affecting initial audio startup.
      await pageA.bringToFront().catch(() => {});
      await pageB.bringToFront().catch(() => {});

      const [botA, botB] = await Promise.all([
        playShortChartAsBrowserBot(pageA, { name: "player-1", timingOffsetMs: -2 }),
        playShortChartAsBrowserBot(pageB, { name: "player-2", timingOffsetMs: 4 }),
      ]);

      const ackA = judgeAckFrames(trackA, urlA);
      const ackB = judgeAckFrames(trackB, urlA);
      const resultsA = ackA.flatMap((ack) => ack.results ?? []);
      const resultsB = ackB.flatMap((ack) => ack.results ?? []);
      const nonMissA = resultsA.filter((result) => result.grade !== "miss").length;
      const nonMissB = resultsB.filter((result) => result.grade !== "miss").length;

      // Each side must have driven a substantial portion of the canonical
      // chart through the browser's real key event path.
      expect(botA.startedNotes, `Player 1 bot did not start enough notes: ${JSON.stringify(botA)}`).toBeGreaterThan(35);
      expect(botB.startedNotes, `Player 2 bot did not start enough notes: ${JSON.stringify(botB)}`).toBeGreaterThan(35);
      expect(nonMissA, `Player 1 has too few non-miss server judgements: ${JSON.stringify({ botA, resultsA })}`).toBeGreaterThan(30);
      expect(nonMissB, `Player 2 has too few non-miss server judgements: ${JSON.stringify({ botB, resultsB })}`).toBeGreaterThan(30);

      // The other browser must observe the authoritative judgement events.
      const opponentForA = oppJudgeFrames(trackB, urlA);
      const opponentForB = oppJudgeFrames(trackA, urlA);
      expect(opponentForA.length, "Player 2 received Player 1's opponent judgement stream").toBeGreaterThan(20);
      expect(opponentForB.length, "Player 1 received Player 2's opponent judgement stream").toBeGreaterThan(20);

      // Wait for the Durable Object to publish its terminal result to both
      // browsers. The final scores must match between independent snapshots.
      await expect.poll(() => roundResultFrames(trackA, urlA).length, { timeout: 45_000 }).toBeGreaterThan(0);
      await expect.poll(() => roundResultFrames(trackB, urlA).length, { timeout: 45_000 }).toBeGreaterThan(0);
      const finalA = roundResultFrames(trackA, urlA).at(-1)!;
      const finalB = roundResultFrames(trackB, urlA).at(-1)!;
      const scores = (value: typeof finalA) => value.players.map((p) => ({ playerId: p.playerId, score: p.score })).sort((a, b) => a.playerId.localeCompare(b.playerId));
      expect(scores(finalA), "Both clients received the same authoritative final scores").toEqual(scores(finalB));
      expect(finalA.players).toHaveLength(2);
      expect(finalA.players.every((player) => player.score > 0), "Both players scored points").toBe(true);

      await testInfo.attach("w8-two-bot-evidence.json", {
        contentType: "application/json",
        body: JSON.stringify({
          test: "two automated browser players",
          workerOrigin: WORKER,
          roomCode: room.code,
          pool: "short",
          chartNotes: poolSlot("short")?.chart.notes.length ?? null,
          botA,
          botB,
          player1: { ackBatches: ackA.length, results: resultsA.length, nonMiss: nonMissA, opponentEventsSeenByPlayer2: opponentForA.length },
          player2: { ackBatches: ackB.length, results: resultsB.length, nonMiss: nonMissB, opponentEventsSeenByPlayer1: opponentForB.length },
          finalResult: finalA,
          bothClientsFinalScoresMatch: JSON.stringify(scores(finalA)) === JSON.stringify(scores(finalB)),
        }, null, 2),
      });
    } finally {
      await room.dispose();
    }
  });
});
