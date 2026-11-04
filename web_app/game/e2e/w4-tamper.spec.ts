// W4 T16 — the tamper spec: four INDEPENDENT reject-before-anything-else
// gates on the DO's `judge_batch` path. Each case is driven through the
// two-context round (the round is live, so the DO's round-identity, seq,
// and phase machinery are all in their normal post-activation state) and
// the verdict is read off the sockets' own frames — the DO's answer, not
// a page-side value.
//
// EXCEPTION CLAUSE (CLAUDE.md §5): a `judge_batch` frame is not a user
// gesture — no key or pointer can express "send this exact JSON over the
// room's WebSocket". Cases 1, 2, and 4 therefore inject the frame via
// `page.evaluate` on the host's own page: the page already holds an open
// room socket, and the DO's answers (the `error` / `judge_ack` / `state`
// / `round_result` frames the tracker captured) are READ, never written.
// Case 3 (the LOBBY-phase batch) needs a room that has NOT activated, so
// it uses the lobby-only setup from the helpers.
//
// The 32-event batch padded past 8 KiB with whitespace (case 2b) is
// likewise in-page: the padding lives on the WIRE, not on any keyboard.

import { expect, test } from "@playwright/test";
import {
  ENABLED,
  twoContextShortRound,
  twoContextLobby,
  stateFrames,
  judgeAckFrames,
  errorFrames,
  type TwoContextRoom,
  type CapturedFrame,
} from "./w4-helpers";

const CASES = [
  "schema: an extra `score` field → error{bad_batch} for the whole message; the DO's score is unchanged",
  "size: 33 events → error{bad_batch}; AND a legal 32-event batch padded past 8 KiB with whitespace → error{bad_batch} (the RAW FRAME's byte length is measured); the opponent's socket is unaffected",
  "wrong phase: a batch while LOBBY → error{round_closed}; nothing scores",
  "plausibility: during a live round, a bulk 32-event batch with dt=4000 → judge_ack{accepted:0}; both scores stay 0; no opp_judge",
];

if (!ENABLED) {
  process.stderr.write(
    [
      "",
      "── w4-tamper.spec.ts SKIPPED ───────────────────────────────────────────",
      "  Reason: NEXT_PUBLIC_WORKER_ORIGIN is not set. This suite needs a running",
      "  `wrangler dev` Worker and that origin inlined into the app build. Start it",
      "  and export the origin (see the W4 T15 report for the exact commands).",
      "  Cases NOT executed:",
      ...CASES.map((c) => `    ✗ ${c}`),
      "  This skip is NOT a pass.",
      "",
    ].join("\n"),
  );
}

type Track = { frames: CapturedFrame[] };

/** The room's own round id, off the latest `state` frame. */
async function pollRoundId(track: Track, url: string): Promise<string> {
  await expect
    .poll(
      async () => {
        const frames = stateFrames(track, url);
        const last = frames[frames.length - 1];
        const sel = (last?.snapshot?.room as { selectionId?: string } | undefined)?.selectionId;
        return sel !== undefined && sel !== "";
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  const last = stateFrames(track, url)[stateFrames(track, url).length - 1]!;
  const sel = (last.snapshot?.room as { selectionId?: string } | undefined)?.selectionId;
  if (sel === undefined || sel === "") throw new Error("no selectionId after poll");
  return sel;
}

/** The `score` the DO last reported for the socket at `url`. */
function lastScoreFor(track: Track, url: string, slot: "p1" | "p2"): number {
  const frames = stateFrames(track, url);
  for (let i = frames.length - 1; i >= 0; i--) {
    const snap = frames[i]!.snapshot;
    const players = snap.players as
      | { slot: string; score: number }[]
      | undefined;
    if (players === undefined) continue;
    const mine = players.find((p) => p.slot === slot);
    if (mine !== undefined) return mine.score;
  }
  throw new Error(`no ${slot} score in any state frame for ${url}`);
}

/** Send ONE `judge_batch` frame over the room socket, re-joined as the
 *  page's OWN player (sessionStorage resumeToken) so the slot is not
 *  stolen. EXCEPTION CLAUSE: a socket frame is not a user gesture —
 *  `page.evaluate` is the only path. `eventsOverride` replaces the
 *  whole events array (33 events, or a 32-event bulk with a fixed
 *  `dt`); `extraFields` merges onto the top-level object (the schema
 *  case's extra `score`); `padSpaces` appends whitespace to the
 *  serialized frame (the 8 KiB case). The DO's answer is read by the
 *  tracker, not by this helper. */
async function injectJudgeBatch(
  page: import("@playwright/test").Page,
  wsUrl: string,
  roundId: string,
  seq: number,
  eventsOverride?: { noteId: number; kind: string; dt: number }[],
  extraFields?: Record<string, unknown>,
  padSpaces = 0,
  dtOverride?: number,
): Promise<void> {
  await page.evaluate(
    async ({ wsUrl, roundId, seq, eventsOverride, extraFields, padSpaces, dtOverride }) => {
      const token = sessionStorage.getItem("airhythm.resumeToken") ?? null;
      const ws = new WebSocket(wsUrl);
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => {
          if (token) {
            ws.send(
              JSON.stringify({
                type: "join",
                displayName: "w4-tamper",
                resumeToken: token,
              }),
            );
          }
          resolve();
        };
        ws.onerror = () => reject(new Error("tamper socket open failed"));
      });
      // Let the resume join commit (the DO's join transaction + the
      // socket_gen bump) before the tamper frame lands.
      await new Promise((r) => setTimeout(r, 300));
      const eventsFinal =
        eventsOverride ??
        Array.from({ length: 32 }, (_, i) => ({
          noteId: i % 71,
          kind: i === 7 ? "head" : i === 8 ? "tail" : "tap",
          dt: dtOverride ?? 0,
        }));
      const body = {
        type: "judge_batch",
        roundId,
        seq,
        events: eventsFinal,
        ...extraFields,
      };
      let frame = JSON.stringify(body);
      if (padSpaces > 0) frame = frame + " ".repeat(padSpaces);
      ws.send(frame);
    },
    { wsUrl, roundId, seq, eventsOverride, extraFields, padSpaces, dtOverride },
  );
}

test.describe("W4 tamper — four reject-before-anything-else gates", () => {
  test.skip(!ENABLED, "NEXT_PUBLIC_WORKER_ORIGIN unset — no Worker origin in this build (see stderr)");

  test("case 1: an extra `score` field → bad_batch for the whole message; the DO's score is unchanged", async ({
    browser,
  }, testInfo) => {
    test.setTimeout(180_000);
    const room: TwoContextRoom = await twoContextShortRound(browser);
    const { pageA, trackA, trackB, urlA } = room;

    const roundId = await pollRoundId(trackA, urlA);
    const scoreBefore = lastScoreFor(trackA, urlA, "p1");

    // The schema case: a legal 32-event batch with ONE extra top-level
    // `score` field. The DO's strict-object schema rejects the WHOLE
    // message (bad_batch), so no event is graded and the score is
    // unchanged — not "stripped", not "rejected per event".
    await injectJudgeBatch(pageA, urlA, roundId, 1, undefined, { score: 99999 });

    // The DO's verdict on A's socket: error{bad_batch}.
    await expect
      .poll(
        async () => errorFrames(trackA, urlA).some((e) => e.code === "bad_batch"),
        { timeout: 15_000 },
      )
      .toBe(true);

    // The DO's score for the host slot is UNCHANGED (the message was
    // rejected before any event touched a target row).
    const scoreAfter = lastScoreFor(trackA, urlA, "p1");
    expect(scoreAfter, `the DO's p1 score changed after a bad_batch: ${scoreBefore} → ${scoreAfter}`).toBe(
      scoreBefore,
    );
    // The opponent's socket is UNAFFECTED: no bad_batch error on B.
    expect(errorFrames(trackB, urlA).some((e) => e.code === "bad_batch")).toBe(false);
    await room.dispose();
  });

  test("case 2: 33 events → bad_batch; a 32-event batch padded past 8 KiB → bad_batch; the opponent's socket is unaffected", async ({
    browser,
  }, testInfo) => {
    test.setTimeout(180_000);
    const room: TwoContextRoom = await twoContextShortRound(browser);
    const { pageA, trackA, trackB, urlA } = room;

    const roundId = await pollRoundId(trackA, urlA);

    // 2a: 33 events — one over the 32 cap. The schema's `.max(32)`
    // rejects it before the byte bound is even consulted.
    await injectJudgeBatch(
      pageA,
      urlA,
      roundId,
      1,
      Array.from({ length: 33 }, (_, i) => ({ noteId: i % 71, kind: "tap", dt: 0 })),
    );
    await expect
      .poll(
        async () => errorFrames(trackA, urlA).some((e) => e.code === "bad_batch"),
        { timeout: 15_000 },
      )
      .toBe(true);

    // 2b: a LEGAL 32-event batch padded with whitespace past 8 KiB
    // (MAX_BATCH_BYTES). The padding is on the WIRE, so a check that
    // re-serialized the parsed object would accept it; the DO's guard
    // must read the RAW frame's UTF-8 byte length instead. 20000 spaces
    // is unambiguously past the 8192 bound.
    await injectJudgeBatch(pageA, urlA, roundId, 2, undefined, undefined, 20_000);
    await expect
      .poll(
        async () =>
          errorFrames(trackA, urlA).filter((e) => e.code === "bad_batch").length >= 2,
        { timeout: 15_000 },
      )
      .toBe(true);

    // The opponent's socket is UNAFFECTED by either rejection: B never
    // saw a bad_batch and never gained an accepted event.
    expect(errorFrames(trackB, urlA).some((e) => e.code === "bad_batch")).toBe(false);
    const bAccepted = judgeAckFrames(trackB, urlA).reduce((s, a) => s + a.accepted, 0);
    expect(bAccepted).toBe(0);
    await room.dispose();
  });

  test("case 3: a batch while LOBBY → round_closed; nothing scores", async ({
    browser,
  }, testInfo) => {
    test.setTimeout(180_000);
    // A LOBBY room: both contexts joined but NO Ready click, so the
    // round never activated and the phase guard owns the verdict. The
    // round-identity check answers `round_closed` to ANY roundId (the
    // room has no active attempt), before any seq test.
    const room = await twoContextLobby(browser);
    const { pageA, trackA, urlA } = room;

    await injectJudgeBatch(pageA, urlA, "lobby-tamper", 1);

    await expect
      .poll(
        async () => errorFrames(trackA, urlA).some((e) => e.code === "round_closed"),
        { timeout: 15_000 },
      )
      .toBe(true);

    // Nothing scored: no judge_ack frame ever landed on A's socket.
    expect(judgeAckFrames(trackA, urlA)).toEqual([]);
    await room.dispose();
  });

  test("case 4: during a live round, a bulk 32-event batch with dt=4000 → judge_ack{accepted:0}; no opp_judge", async ({
    browser,
  }, testInfo) => {
    test.setTimeout(180_000);
    const room: TwoContextRoom = await twoContextShortRound(browser);
    const { pageA, trackA, trackB, urlA } = room;

    const roundId = await pollRoundId(trackA, urlA);

    // W4 T16 fix r1: the helper returns while the round is still in
    // SYNC_START (the activation `state` broadcasts BEFORE `start_at`; the
    // phase flips to PLAYING only when the sync-start alarm fires at
    // `start_atMs`). An advancing seq during SYNC_START answers
    // `error{round_closed}` (the judge handler's phase gate: `phase !==
    // "PLAYING"`) — the batch would never reach `commitJudge` and the
    // judge_ack{accepted:0} wait below would time out on the spec's own
    // timing, not the DO's verdict. The honest wait is the WIRE's own
    // PLAYING proof: a `state` frame with `deadlineKind: "chart_end"` —
    // only the PLAYING transition arms that deadline kind. Helper-return
    // → PLAYING is the ~3.5 s sync-start window; a poll is the honest
    // wait, not a sleep.
    await expect
      .poll(
        async () =>
          stateFrames(trackA, urlA).some((f) => {
            const snap = f.snapshot as { deadlineKind?: string };
            return snap.deadlineKind === "chart_end";
          }),
        {
          timeout: 30_000,
          message:
            "the round never reached PLAYING on the wire — no `chart_end` deadline frame ever landed; if this message shows alongside empty errorFrames, the activation state frames were dropped, not answered late",
        },
      )
      .toBe(true);

    // A bulk, correctly-sized and correctly-sequenced batch whose
    // events ALL claim dt=4000 — every target is either not yet
    // reached or long past at arrival, so the receive-time
    // plausibility filter drops the whole batch. The spec explicitly
    // allows a modified client to fabricate timing for a single
    // plausible target; what it guarantees is that BULK fabrication
    // of targets that are not plausible does not score. We assert
    // the bulk case only (accepted=0 for the batch), NOT that each
    // fabricated event was individually rejected.
    await injectJudgeBatch(
      pageA,
      urlA,
      roundId,
      1,
      undefined, // the legal 32-event default
      undefined,
      0,
      4000, // every event claims a 4 s offset
    );

    // The DO's verdict: a judge_ack for seq 1 with accepted=0.
    let bulkAck: { seq: number; accepted: number } | null = null;
    await expect
      .poll(async () => {
        bulkAck =
          judgeAckFrames(trackA, urlA).find((a) => a.seq === 1 && a.accepted === 0) ?? null;
        return bulkAck !== null;
      }, { timeout: 15_000 })
      .toBe(true);
    expect(bulkAck, `no judge_ack{seq:1, accepted:0} for the dt=4000 bulk batch`).not.toBeNull();
    expect(bulkAck!.accepted).toBe(0);

    // Both scores stay 0: the bulk batch graded nothing, so the DO's
    // `state` carries no score movement for either player.
    await expect
      .poll(
        async () => {
          const a = lastScoreFor(trackA, urlA, "p1");
          const b = lastScoreFor(trackA, urlA, "p2");
          return a === 0 && b === 0;
        },
        { timeout: 15_000 },
      )
      .toBe(true);

    // The FNF guarantee holds for the bulk case: no opp_judge flash
    // reached B for the fabricated events (nothing scored, so nothing
    // is broadcast to the opponent's highway).
    expect(trackB.frames.filter((f) => f.url === urlA && f.frame.type === "opp_judge")).toEqual([]);
    await room.dispose();
  });
});
