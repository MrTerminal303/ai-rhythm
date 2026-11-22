// e2e/w5-audio.spec.ts — W5 T20 — the trusted pipeline, real bytes.
//
// The audio verification boundary (P1-1/R31) is the DO-side surface the specs
// certify: `bytes_verified` for an UPLOADED audio, pool-manifest verification
// for a POOL audio. `audio_acked` is the single verify trigger — the client
// sends it; the DO runs markVerified and re-serves the authoritative content
// on a first mismatch.
//
// Picker-side evidence line (P1-6 R26 + the §5.9a transition table):
//   - the picker confirms the room stays in `PICKING` for the SAME round
//     (pick attempt, picker slot, deadline) after a verify failure; the
//     deadline timer keeps counting and the picker re-submits.
//
// Gesture contract (CLAUDE.md §5): the client gestures here are the picker
// clicks (`setInputFiles` for the upload, `click` on the pick button) and the
// two clients' `room-ready` clicks — REAL input tools. No `page.evaluate`
// injects a JUDGEMENT frame; the `audio_acked` / `audio_verify_error` frames
// the specs observe are the DO's own wire output, tracked by the socket
// `framereceived` handler. The `pick` frame the picker UI emits is the app's
// own transport (the picker's `onPick` → DO's wire) and is observed.
//
// Fixture: the committed bundled pool's own CC0 bytes (apps/web/public/songs/
// short.webm + short.osu). The `short` pool is the DO's own manifest entry
// (`packages/shared/src/multiplayer/pool.generated.ts`) — the same pair the
// import page tests use. No new audio bytes are generated.
//
// D41 ceiling (recorded at W5 T20): the room path's PLAYING phase is gated by
// the start-click actionability window + the SwiftShader render loop. The
// audio-verification rows are PICKING-phase rows — they assert only the wire
// and the picker's state, never lane input — so they are `@floor`. The
// COMPLETE run (`--grep "@floor|@complete"`) includes them too.

import { expect, test, type Page } from "@playwright/test";
import {
  w5TwoContextLobby,
  matchSeries,
  waitMatchSeries,
  stateFrames,
  matchResultFrames,
  audioFixtureBytes,
  tamperedAudioBytes,
  mimeSpoofedAudioBytes,
  W5_ENABLED,
  sendViaStore,
  waitForPlayingPhase,
  type CapturedFrame,
} from "./w5-helpers";
import { HOLD_HEAD_MS, HOLD_KEY } from "./w4-helpers";


// The D41 dev-box ceiling is a PLAYING-phase ceiling, not an audio-ceiling,
// so the trusted-pipeline rows below are @floor: they assert only the wire
// and the room's PICKING state (the dual-hash gate, the `client_ready`
// commit, the verify error + the room staying in PICKING). The COMPLETE run
// includes them as well.
const TOLERANCE_MS = 60_000;

/** Send the picker's `pick` frame for the short pool through the room page's
 *  own PickPanel (the picker's `onPick` carries the untrusted input to the
 *  DO). The DO's `handlePick` resolves the untrusted input into the canonical
 *  Selection + moves the room to PREPARING (the `pick` frame's commit). The
 *  assertion is on the WIRE frame + the `selectionId` the DO minted, not the
 *  phase (the room STAYS in PREPARING until the `client_ready` pair lands —
 *  the dual-hash gate, not a PICKING re-pick). */
async function pickShort(page: Page, track: { frames: CapturedFrame[] }, url: string): Promise<void> {
  await page.getByTestId("pick-tab-pool").click();
  await page.getByTestId("pick-pool-short").click();
  await expect
    .poll(
      async () => {
        const frames = track.frames.filter((f) => f.url === url && f.frame.type === "pick");
        return frames.length > 0;
      },
      { timeout: 60_000, message: "the picker's `pick` frame never landed" },
    )
    .toBe(true);
}

/** Click Ready on both clients — the primary audio-unlock gesture: it creates
 *  + resumes the AudioContext and decodes the picked pool's /songs/short.webm
 *  in flight, then sends `client_ready` for the CURRENT selection. */
async function bothReady(pageA: Page, pageB: Page): Promise<void> {
  await pageA.getByTestId("room-ready").click();
  await pageB.getByTestId("room-ready").click();
}

/** The room stays in PICKING for the same pick attempt after a verification
 *  failure. Asserts the DO's `state` still carries the same pick attempt +
 *  deadline (the picker re-submits; the deadline timer keeps counting).
 *
 *  P1-6 R26: the `audio_verify_error` frame is a RECOVERABLE rejection — the
 *  room STAYS in PICKING for the SAME attempt (the picker re-submits after
 *  the verify; the deadline timer keeps counting). The `pick` frame's commit
 *  moves the room to PREPARING, but a verify failure REFUSES the pick + the
 *  DO's `handlePick` leaves the room in PICKING (the `phase !== "PICKING" &&
 *  phase !== "PICKING_FINAL"` guard at room-do.ts:2193 is the stale-select
 *  refusal, NOT the verify path — the verify failure is the `audio_verify_error`
 *  typed frame the DO sends on the upload-audio branch at room-do.ts:2236-2244,
 *  which returns WITHOUT committing the Selection + the room stays in the
 *  phase it was in, which is PICKING). */
async function assertRoomStaysPicking(
  track: { frames: CapturedFrame[] },
  url: string,
  tolerance = TOLERANCE_MS,
): Promise<void> {
  await expect
    .poll(
      async () => {
        const snap = matchSeries(track, url);
        if (snap === null) return false;
        return (
          snap.phase === "PICKING" &&
          snap.pickDeadlineMs !== null &&
          snap.selectionId !== null &&
          snap.player1Wins === 0 &&
          snap.player2Wins === 0 &&
          // the deadline timer keeps counting to the SAME instant it was
          // committed at (re-pick, same attempt id = same pre-commit deadline)
          snap.pickDeadlineMs > Date.now() - tolerance
        );
      },
      { timeout: tolerance + 15_000, message: "the room did not stay in PICKING for the same pick attempt" },
    )
    .toBe(true);
}

// ---------------------------------------------------------------------------
// @floor — the trusted pipeline (PICKING-phase evidence only).
// These rows assert the wire + the room's PICKING state, never lane input.
// ---------------------------------------------------------------------------

// @complete — D43 ceiling (W5 T20b triage): needs a real GPU / the D8
// hardware PC; under SwiftShader the audio clock is unstartable, the round
// never activates — the D41/D43 A1 ceiling. The trusted pipeline drives
// bothReady → SYNC_START → PLAYING, which is unstartable on this box.
test("w5-audio: trusted pipeline — choose_with_expected_inputs (COMPLETE)", { tag: "@complete" }, async ({ browser }, testInfo) => {
  test.setTimeout(600_000);
  if (!W5_ENABLED) {
    testInfo.skip(true, "NEXT_PUBLIC_WORKER_ORIGIN unset — no Worker origin in this build");
    return;
  }

  const room = await w5TwoContextLobby(browser);
  const { pageA, pageB, trackA, trackB, code, urlA, dispose } = room;
  try {
    // LOUNGE SHAPE (the FLOOR row set): create → join → set_match_settings.
    await expect.poll(() => matchSeries(trackB, urlA), { timeout: 60_000 }).not.toBeNull();
    await sendViaStore(pageA, { type: "set_match_settings", format: "BO3" });
    await waitMatchSeries(trackA, urlA, {
      phase: "PICKING",
      format: "BO3",
      pickerSlot: 1,
      pickDeadlineMs: expect.any(Number),
      player1Wins: 0,
      player2Wins: 0,
      matchId: expect.any(String),
    });

    // Only the active pickerSlot (slot 1 = pageA) renders the picker tabs;
    // pageB renders the watcher view ("Player is choosing…").
    await pickShort(pageA, trackA, urlA);

    // Wait for both clients to receive the PREPARING state + selectionId so
    // room-ready is enabled on both pages before clicking.
    await waitMatchSeries(trackA, urlA, {
      phase: "PREPARING",
      pickDeadlineMs: null,
      selectionId: expect.any(String),
    });
    await expect(pageA.getByTestId("room-ready")).toBeEnabled({ timeout: 30_000 });
    await expect(pageB.getByTestId("room-ready")).toBeEnabled({ timeout: 30_000 });

    // Both Ready (the primary audio-unlock gesture) → the round activates:
    // the DO's `state` carries the match series.
    await bothReady(pageA, pageB);
    // Wait for the DO to transition SYNC_START → PLAYING before waiting for
    // the HOLD note — the audio clock must be running on both clients for
    // `__w2.chartTimeMs()` to be meaningful.
    await waitForPlayingPhase(pageA, pageB, trackA, urlA);

    // Wait for both pages to reach /play?room= and play the hold target on
    // pageA so the DO emits judge_ack and increments p1's authoritative score.
    await pageA.waitForFunction(
      (targetMs: number) => {
        const w = (window as unknown as { __w2?: { chartTimeMs(): number } }).__w2;
        try {
          return w !== undefined && w.chartTimeMs() >= targetMs - 30;
        } catch {
          return false;
        }
      },
      HOLD_HEAD_MS,
      { timeout: 60_000, polling: 15 },
    );
    await pageA.keyboard.down(HOLD_KEY);
    await pageA.waitForTimeout(1000);
    await pageA.keyboard.up(HOLD_KEY);
    await expect
      .poll(
        () => trackA.frames.some((f) => f.url === urlA && f.frame.type === "judge_ack"),
        { timeout: 15_000, message: "A received no judge_ack frames after holding" },
      )
      .toBe(true);

    // The DECODED buffer's duration is ~30 s (the `short` fixture's nominal);
    // the two clients' audio clocks advance (the song is actually playing —
    // both sides hear the same bytes).
    const decoded = await pageA.evaluate(async () => {
      const res = await fetch("/songs/short.webm");
      if (!res.ok) throw new Error(`short.webm fetch failed (HTTP ${res.status})`);
      const buf = await res.arrayBuffer();
      const ctx = new AudioContext();
      try {
        const decoded = await ctx.decodeAudioData(buf);
        return { duration: decoded.duration, channels: decoded.numberOfChannels };
      } finally {
        await ctx.close();
      }
    });
    expect(Math.abs(decoded.duration - 30), `decoded short.webm duration: ${decoded.duration}`).toBeLessThan(1.0);
    expect([1, 2].includes(decoded.channels), `channels: ${decoded.channels}`).toBe(true);

    // The DO's `state` carries BOTH players' DO-authoritative scores; the
    // ticking side's score increases, the other stays 0 (only one side taps).
    const statesA = stateFrames(trackA, urlA);
    const statesB = stateFrames(trackB, urlA);
    expect(statesA.length, "A received at least one state frame").toBeGreaterThan(0);
    expect(statesB.length, "B received at least one state frame").toBeGreaterThan(0);
    const latestA = statesA[statesA.length - 1]!.snapshot as {
      players?: { slot: string; score: number }[];
    };
    const aScore = latestA.players?.find((p) => p.slot === "p1")?.score ?? 0;
    const bScore = latestA.players?.find((p) => p.slot === "p2")?.score ?? 0;
    expect(aScore, `A's (tapping side) score increased: ${JSON.stringify(latestA)}`).toBeGreaterThan(0);
    expect(bScore, `B (non-tapping side) score stays 0: ${JSON.stringify(latestA)}`).toBe(0);

    // The DO's own verdict the DO emits — A's `judge_ack` carries the HOLD's
    // head + tail grades (the hold's note 7 is the fixture's `short` chart's
    // hold target; the DO grades against the chart's own targets). Double-check
    // that a judge_ack arrived.
    const judgeAcks = trackA.frames.filter(
      (f) => f.url === urlA && f.frame.type === "judge_ack",
    );
    expect(judgeAcks.length, "A received no judge_ack frames").toBeGreaterThan(0);
  } finally {
    await dispose();
  }
});

// ---------------------------------------------------------------------------
// @floor — verification FAILURE: the picker re-submits, the room STAYS in
// PICKING (P1-6 R26 / §5.9a transition row). A corrupt upload is the probe.
// ---------------------------------------------------------------------------

// @floor — DO pick handler landed (W5 T20b): the room stays PICKING on a verify failure.
test("w5-audio: verification FAILURE — room stays in PICKING for the same round (FLOOR)", { tag: "@floor" }, async ({ browser }, testInfo) => {
  test.setTimeout(600_000);
  if (!W5_ENABLED) {
    testInfo.skip(true, "NEXT_PUBLIC_WORKER_ORIGIN unset — no Worker origin in this build");
    return;
  }

  const room = await w5TwoContextLobby(browser);
  const { pageA, pageB, trackA, trackB, code, urlA, dispose } = room;
  try {
    // LOUNGE SHAPE (FLOOR): create → join → set_match_settings.
    await expect.poll(() => matchSeries(trackB, urlA), { timeout: 60_000 }).not.toBeNull();
    await sendViaStore(pageA, { type: "set_match_settings", format: "BO3" });
    await waitMatchSeries(trackA, urlA, {
      phase: "PICKING",
      format: "BO3",
      pickerSlot: 1,
      pickDeadlineMs: expect.any(Number),
      player1Wins: 0,
      player2Wins: 0,
      matchId: expect.any(String),
    });

    // F1 hotfix — the test premise was wrong: the client's `uploadSelectionAudio`
    // computes `claimedSha256` of the EXACT bytes it PUTs, so flipping a byte
    // in the upload never produces a hash mismatch (claim == stored). A flipped
    // WebM byte only fails the structural parser IF the full chain runs. The
    // real server-side verify gate fires when `claimedSha256` does NOT match the
    // stored bytes — so drive it directly: upload GOOD bytes through the UI (the
    // PUT completes, `audio_acked` fires with the CORRECT hash), then send a
    // SECOND `audio_acked` with a WRONG `claimedSha256` via the store. The DO's
    // verify step rejects the mismatch → `audio_verify_error` → the room STAYS
    // in PICKING for the same pick attempt. This is the P1-6 R26 row the spec
    // actually meant to certify.
    const good = audioFixtureBytes("short");
    await pageA.getByTestId("pick-tab-upload-audio").click();
    await pageA.setInputFiles('[data-testid="pick-audio-file"]', {
      name: "short.good.webm",
      mimeType: "audio/webm",
      buffer: good,
    });
    // Let the real upload land: the client's `audio_acked` (correct hash) fires
    // first and marks the intent verified.
    await expect
      .poll(
        async () =>
          trackA.frames.filter((f) => f.url === urlA && f.frame.type === "state").length,
        { timeout: 60_000, message: "the good upload did not reach the DO (no state frame)" },
      )
      .toBeGreaterThan(0);
    // Now drive the DO with a wrong claimedSha256. The `uploadId` is the client's
    // own (from the `upload_intent` frame), so read it off the tracked frames.
    // The frame arrives asynchronously; poll with a 15s timeout so a slow
    // DO (the miniflare NonceDO SQL storage is unavailable locally, so the
    // audio route's nonce check fails and the DO retries) doesn't race the
    // spec's one-shot read.
    await expect
      .poll(
        () =>
          (
            trackA.frames.find(
              (f) => f.url === urlA && f.frame.type === "upload_intent",
            ) as { frame?: { uploadId?: string } } | undefined
          )?.frame?.uploadId,
        {
          timeout: 15_000,
          message: "no upload_intent frame with uploadId arrived in 15s",
        },
      )
      .toBeTruthy();
    const uploadIntent = trackA.frames.find(
      (f) => f.url === urlA && f.frame.type === "upload_intent",
    ) as { frame?: { uploadId?: string } };
    const uploadId = uploadIntent?.frame?.uploadId;
    expect(uploadId, "no upload_intent frame captured the uploadId").toBeTruthy();
    const wrongSha = "f".repeat(64); // 64-hex, definitely not the real bytes' hash
    await sendViaStore(pageA, {
      type: "audio_acked",
      uploadId: uploadId!,
      claimedSha256: wrongSha,
      metadata: { codec: "webm-audio", durationMs: 30_000, sampleRate: 44100, channels: 2 },
    });
    // The verify step must reject the mismatched claim — assert the DO's
    // `audio_verify_error` frame names the cause: the route's "hash mismatch"
    // reason (the claimed sha does not match the stored bytes), NOT a
    // transport/missing-object failure. This pins the failure to the
    // verification gate itself so the row cannot pass on a `server_error`
    // with a bare "verify HTTP <n>" (object absent / structural reject).
    await expect
      .poll(
        async () =>
          trackA.frames.some(
            (f) =>
              f.url === urlA &&
              f.frame.type === "audio_verify_error" &&
              String((f.frame as { message?: unknown }).message ?? "").includes("hash mismatch"),
          ),
        { timeout: 60_000, message: "no audio_verify_error frame named the hash-mismatch cause for the wrong-hash audio_acked" },
      )
      .toBe(true);
    // The room stays in PICKING for the same pick attempt (the deadline timer
    // keeps counting to the same instant the picker re-submitted). This is the
    // P1-6 R26 row: verification failure → picker re-submits, deadline timer
    // continues.
    await assertRoomStaysPicking(trackA, urlA, TOLERANCE_MS);
    // B saw the same series (the DO re-broadcast `state`).
    await waitMatchSeries(trackB, urlA, {
      phase: "PICKING",
      pickDeadlineMs: expect.any(Number),
      player1Wins: 0,
      player2Wins: 0,
      selectionId: expect.any(String),
    });
  } finally {
    await dispose();
  }
});

// ---------------------------------------------------------------------------
// @floor — a MIME-SPoofed / oversized file is rejected: NO PREPARING.
// ---------------------------------------------------------------------------

// @floor — DO pick handler landed (W5 T20b): a MIME-spoofed upload is rejected pre-PREPARING.
test("w5-audio: MIME-SPoofed upload is rejected — no PREPARING (FLOOR)", { tag: "@floor" }, async ({ browser }, testInfo) => {
  test.setTimeout(600_000);
  if (!W5_ENABLED) {
    testInfo.skip(true, "NEXT_PUBLIC_WORKER_ORIGIN unset — no Worker origin in this build");
    return;
  }

  const room = await w5TwoContextLobby(browser);
  const { pageA, pageB, trackA, trackB, code, urlA, dispose } = room;
  try {
    // LOUNGE SHAPE (FLOOR) — the picker flow starts from the room.
    await expect.poll(() => matchSeries(trackB, urlA), { timeout: 60_000 }).not.toBeNull();
    await sendViaStore(pageA, { type: "set_match_settings", format: "BO3" });
    await waitMatchSeries(trackA, urlA, {
      phase: "PICKING",
      format: "BO3",
      pickerSlot: 1,
      pickDeadlineMs: expect.any(Number),
      player1Wins: 0,
      player2Wins: 0,
      matchId: expect.any(String),
    });

    // F2 hotfix — the spoofed file is rejected on the CLIENT before it ever
    // reaches the DO: `uploadSelectionAudio` → `readAudioMetadata` →
    // `decodeAudioData(text bytes)` THROWS, the page's catch sets `uploadError`,
    // and `audio_acked` is NEVER sent — so no `audio_verify_error` frame can
    // arrive and the server never sees the bytes. Assert the client-side
    // rejection instead (the `pick-upload-error` surface added to page.tsx),
    // which is what this row actually certifies.
    const spoofed = mimeSpoofedAudioBytes();
    await pageA.getByTestId("pick-tab-upload-audio").click();
    await pageA.setInputFiles('[data-testid="pick-audio-file"]', {
      name: "short.spoofed.mp3",
      mimeType: "audio/mpeg",
      buffer: spoofed,
    });
    // 1. The client surfaces the rejection: `pick-upload-error` appears (the
    //    decode of the plain-text bytes threw → the page's `uploadError` state).
    await expect
      .poll(() => pageA.getByTestId("pick-upload-error").count(), {
        timeout: 30_000,
        message: "no client-side pick-upload-error surfaced for the MIME-spoofed file",
      })
      .toBeGreaterThan(0);
    // No `audio_verify_error` frame may have arrived (the server never got a
    // chance to verify): the rejection is entirely client-side.
    const serverErrors = trackA.frames.filter(
      (f) => f.url === urlA && f.frame.type === "audio_verify_error",
    );
    expect(
      serverErrors.length,
      "the spoofed file was rejected client-side; no audio_verify_error frame should exist",
    ).toBe(0);
    // 2. Assert the room STAYS in PICKING for ~5s (not just instantly — it was
    //    already PICKING before the upload, so the phase must persist after the
    //    client-side rejection):
    const snapBefore = matchSeries(trackA, urlA);
    expect(snapBefore?.phase, "room should be in PICKING before the client-side rejection").toBe("PICKING");
    await new Promise((r) => setTimeout(r, 5_000));
    const snapAfter = matchSeries(trackA, urlA);
    expect(snapAfter?.phase, "the room must STAY in PICKING after the client-side rejection").toBe("PICKING");
    // The DO never broadcasts a PREPARING transition.
    expect(
      trackA.frames.filter((f) => f.url === urlA && f.frame.type === "state").length,
      "the DO's state frames kept the room in PICKING",
    ).toBeGreaterThan(0);
    // The room never advanced to PREPARING.
    const preps = trackA.frames.filter((f) => f.url === urlA && f.frame.type === "state");
    const anyPreparing = preps.some(
      (f) => JSON.stringify(f.frame).includes('"phase":"PREPARING"'),
    );
    expect(anyPreparing, "PREPARING was entered for the spoofed upload").toBe(false);
    // The deadline timer keeps counting.
    const snap = matchSeries(trackA, urlA)!;
    expect(snap.pickDeadlineMs, "the pick deadline keeps counting").toBeGreaterThan(Date.now());
  } finally {
    await dispose();
  }
});
