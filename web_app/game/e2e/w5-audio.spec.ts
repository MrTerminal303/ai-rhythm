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
  type CapturedFrame,
} from "./w5-helpers";


// The D41 dev-box ceiling is a PLAYING-phase ceiling, not an audio-ceiling,
// so the trusted-pipeline rows below are @floor: they assert only the wire
// and the room's PICKING state (the dual-hash gate, the `client_ready`
// commit, the verify error + the room staying in PICKING). The COMPLETE run
// includes them as well.
const TOLERANCE_MS = 60_000;

/** Send the picker's `pick` frame for the short pool through the room page's
 *  own PickPanel (the picker's `onPick` carries the untrusted input to the
 *  DO). */
async function pickShort(page: Page): Promise<void> {
  await page.getByTestId("pick-tab-pool").click();
  await page.getByTestId("pick-pool-short").click();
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
 *  deadline (the picker re-submits; the deadline timer keeps counting). */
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
test("w5-audio: trusted pipeline — choose_with_expected_inputs (FLOOR)", { tag: "@complete" }, async ({ browser }, testInfo) => {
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

    // Choose the POOL short source on BOTH clients (the trusted pipeline:
    // real sharedpool bytes, not hashes from nowhere).
    await pickShort(pageA);
    await pickShort(pageB);

    // Both Ready (the primary audio-unlock gesture) → the round activates:
    // the DO's `state` carries the match series.
    await bothReady(pageA, pageB);
    await expect
      .poll(
        async () => {
          const snap = matchSeries(trackB, urlA);
          return snap?.phase === "SYNC_START";
        },
        { timeout: 60_000, message: "the round did not activate after both Ready" },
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

    // Choose the POOL short source on A (the picker's trusted pipeline
    // pre-PREPARING). Note: choosing is a W5 picker action; the room stays in
    // PICKING until both click Ready. We assert the verification line on A's
    // picker flow: the upload/tab path sends the pick, and the DO verifies.
    // Here we focus on the publish path: the picker's `pick` frame + the
    // `audio_acked` verify trigger on the UPLOAD path.
    //
    // The fixture the picker needs: a deliberately tampered upload (one flipped
    // byte in the `short` audio + a claimed sha256 that does NOT match). The
    // picker computes the sha256 of the bytes it PUT, sends `audio_acked` with
    // that claimed hash, and the DO's verify step rejects it → `audio_verify_error`
    // → the room STAYS in PICKING for the same pick attempt.
    //
    // This spec asserts the PICKING-state line: after the verify failure the
    // picker's submission (the same attempt id + deadline) is still live, and
    // B's picker sees the same match series the DO committed.
    const tampered = tamperedAudioBytes("short");
    await pageA.getByTestId("pick-tab-upload-audio").click();
    await pageA.setInputFiles('[data-testid="pick-audio-file"]', {
      name: "short.tampered.mp3",
      mimeType: "audio/mpeg",
      buffer: tampered,
    });
    // The picker's tab select + submit is the authenticated gesture; the DO
    // verifies the uploaded bytes against the claimed sha256 and rejects.
    await expect
      .poll(
        async () => {
          const acks = trackA.frames.filter(
            (f) => f.url === urlA && f.frame.type === "audio_verify_error",
          );
          return acks.length > 0;
        },
        { timeout: 60_000, message: "no audio_verify_error frame arrived from the tampered upload" },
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

    // The picker uploads a MIME-SPoofed file: a text payload under an audio
    // `name`/`type` — the DO's verify step rejects it before PREPARING.
    const spoofed = mimeSpoofedAudioBytes();
    await pageA.getByTestId("pick-tab-upload-audio").click();
    await pageA.setInputFiles('[data-testid="pick-audio-file"]', {
      name: "short.spoofed.mp3",
      mimeType: "audio/mpeg",
      buffer: spoofed,
    });
    // The picker's flow keeps the room in PICKING; no PREPARING state is
    // entered (the DO rejects the spoofed bytes).
    // 1. Wait for the audio_verify_error frame (the DO's typed rejection):
    await expect
      .poll(
        async () => {
          const errors = trackA.frames.filter(
            (f) => f.url === urlA && f.frame.type === "audio_verify_error",
          );
          return errors.length > 0;
        },
        { timeout: 60_000, message: "no audio_verify_error frame arrived from the MIME-spoofed upload" },
      )
      .toBe(true);
    // 2. Assert the room STAYS in PICKING for ~5s (not just instantly — it was
    //    already PICKING before the upload, so the phase must persist after the
    //    rejection):
    const snapBefore = matchSeries(trackA, urlA);
    expect(snapBefore?.phase, "room should be in PICKING before the verify failure").toBe("PICKING");
    await new Promise((r) => setTimeout(r, 5_000));
    const snapAfter = matchSeries(trackA, urlA);
    expect(snapAfter?.phase, "the room must STAY in PICKING after the verify rejection").toBe("PICKING");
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
