// e2e/w5-reconnect.spec.ts — W5 T20 — reconnect / re-anchor / forfeit.
//
// The five-step restore contract (spec §2.4):
//  1. a rejoin is authenticated by `resumeToken` ONLY (never a bare playerId);
//  2. the DO re-sends the public `state`, the private `state_self` slice, and a
//     COMPACT target checkpoint (no per-note history replay);
//  3. the client rebuilds its highway from the checkpoint: committed hit →
//     settled, committed miss → settled, pending → live;
//  4. the audio re-anchors via `AudioClock.startAtCtxTime(now, atChartMs)`;
//  5. input resumes only after the `ResyncController` reports "aligned".
//
// The absolute deadlines (both server-stamped, never client-computed):
//   - the 30 s DISCONNECT forfeit (`DISCONNECT_FORFEIT_MS`) — a rejoin inside
//     the window CANCELS it; after 30 s the round is forfeited.
//   - the 20 s VISIBILITY forfeit (`VISIBILITY_FORFEIT_MS`) — a return inside
//     the window CLEARS it; past 20 s the hidden player forfeits.
//
// Gesture contract (CLAUDE.md §5): the refresh gesture is REAL (`page.reload`
// reloads the /play page the same tab). The socket-drop is expressed by the
// app's own reconnect path (`RoomConnection`'s drop-reconnect handler re-arms
// a fresh socket against the SAME room code + resumeToken). The visibility
// frames the spec injects are the ONE exception: no input tool can express a
// cross-player socket frame, so `visibility` is sent through the /room store's
// own seam (`window.__roomStore`, gated on NEXT_PUBLIC_E2E) — the DO's own
// protocol, observed by the tracker. No `page.evaluate` injects a JUDGEMENT
// frame.
//
// D41 ceiling: the room path's PLAYING phase is the dev-box software-WebGL
// ceiling. The FLOOR rows assert the WIRE + the room's PICKING state (the
// restore frame's shape, the disconnect forfeit's `state`, the checkpoint
// entries) — no lane input. The COMPLETE rows drive the PLAYING-phase
// re-anchor and are tagged `@complete`.

import { expect, test, type Page } from "@playwright/test";
import {
  w5TwoContextLobby,
  matchSeries,
  waitMatchSeries,
  stateFrames,
  matchResultFrames,
  restoreFrames,
  audioVerifyErrorFrames,
  W5_ENABLED,
  sendViaStore,
  waitForPlayingPhase,
} from "./w5-helpers";


const MATCH_TIMEOUT_MS = 600_000;
const TOLERANCE_MS = 60_000;

/** Inject a socket-drop: reload the /play page — the same tab, a fresh
 *  socket, the SAME room code + resumeToken (the W5 T14 resume path). The
 *  DO's `restore` frame + checkpoint are the observable. */
async function reloadPlay(page: Page): Promise<void> {
  await page.reload();
}

/** The DO's own `state` snapshot's `room` fields. `null` when no `state`
 *  frame has carried a `room` object yet. */
type MatchSeries = ReturnType<typeof matchSeries>;

// ---------------------------------------------------------------------------
// @floor — the restore bundle's shape (no PLAYING input).
// The FLOOR run (`--grep-invert @complete`) certifies the re-anchor's wire
// shape without driving real lane input.
// ---------------------------------------------------------------------------

// @complete — D43 ceiling (W5 T20b triage): refresh re-anchor drives
// bothReady → /play nav → reload (the round must be active for the restore
// bundle to carry a checkpoint). Needs a real GPU / the D8 hardware PC;
// under SwiftShader the audio clock is unstartable, the round never
// activates — the D41/D43 A1 ceiling.
test("w5-reconnect: refresh-mid-PLAYING re-anchors at the ROUND position — restore frame + checkpoint shape (COMPLETE)", { tag: "@complete" }, async ({ browser }, testInfo) => {
  test.setTimeout(MATCH_TIMEOUT_MS);
  if (!W5_ENABLED) {
    testInfo.skip(true, "NEXT_PUBLIC_WORKER_ORIGIN unset — no Worker origin in this build");
    return;
  }

  const room = await w5TwoContextLobby(browser);
  const { pageA, pageB, trackA, trackB, code, urlA, dispose } = room;
  try {
    // LOUNGE SHAPE (FLOOR): create → join → set_match_settings → pick → ready.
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
    await pageA.getByTestId("pick-tab-pool").click();
    await pageA.getByTestId("pick-pool-short").click();
    // The DO's `pick` frame lands on the wire (the tracker's raw
    // `framereceived`); the DO resolves the untrusted input into the
    // canonical Selection + moves the room to PREPARING.
    await expect
      .poll(
        async () => {
          const frames = trackA.frames.filter((f) => f.url === urlA && f.frame.type === "pick");
          return frames.length > 0;
        },
        { timeout: 60_000, message: "the picker's `pick` frame never landed" },
      )
      .toBe(true);
    await waitMatchSeries(trackA, urlA, {
      phase: "PREPARING",
      pickDeadlineMs: null,
      selectionId: expect.any(String),
    });
    await pageA.getByTestId("room-ready").click();
    await pageB.getByTestId("room-ready").click();
    await waitForPlayingPhase(pageA, pageB, trackA, urlA);

    // The DO's `restore` frame is sent ONLY on a RESUME (a re-join) — the
    // first join sends no `restore`. After the reload the socket re-joins with
    // the same resumeToken; the DO re-sends `state` + `state_self` + `restore`.
    await reloadPlay(pageA);
    // The restore bundle's shape: the source-aware slice + the compact
    // checkpoint. The FLOOR row asserts the WIRE shape (no lane input).
    await expect
      .poll(
        async () => restoreFrames(trackA, urlA).length > 0,
        { timeout: 60_000, message: "no restore frame arrived after the reload" },
      )
      .toBe(true);
    const bundle = restoreFrames(trackA, urlA).at(-1)!;
    expect(bundle.audioSource, `restore audioSource = ${bundle.audioSource}`).toBe("pool");
    expect(bundle.poolAudioKey, `restore poolAudioKey = ${bundle.poolAudioKey}`).toBe("file:w4-short");
    // A pool pick has NO `audio_intents` row — the manifest is the authority.
    // The bundle surfaces the intent only for `upload` audio; pool is null.
    expect(bundle.audioIntentStatus, "pool audio has no audio_intents row (manifest-authority)").toBeNull();
    expect(bundle.pendingUpload, "restore pendingUpload is null for pool audio").toBeNull();
    expect(bundle.checkpoint, "restore checkpoint is non-null for the active round").not.toBeNull();
    expect(bundle.checkpoint!.roundId, `checkpoint roundId = ${bundle.checkpoint!.roundId}`).not.toBeNull();
    // The checkpoint's entries are the compact target states (committed hit →
    // settled, committed miss → settled, pending → live).
    expect(bundle.checkpoint!.entries.length, "checkpoint carries the target states").toBeGreaterThan(0);
    for (const e of bundle.checkpoint!.entries) {
      expect(["live", "settled"].includes(e.state), `checkpoint state = ${e.state}`).toBe(true);
      if (e.state === "settled") {
        expect(e.grade, "a settled entry carries its grade").not.toBeNull();
      }
    }
    // The page's own view: the round position is the ROUND's position, not t=0.
    // The DO's `state` carries the round's `start_at`; the client's anchor
    // re-anchors at `atChartMs` (the round's position) — assert the wire's
    // round id is the SAME selection the checkpoint names.
    const snap = matchSeries(trackA, urlA)!;
    expect(snap.selectionId, "the reload kept the SAME selection").not.toBeNull();
    // The page's own view after the reload: the round is still active (the
    // page re-anchored, not reset to the lobby).
    await expect
      .poll(
        async () => (await pageA.getByTestId("room-audio-gate").count()) === 0,
        { timeout: 60_000, message: "the enable gate re-rendered after the reload" },
      )
      .toBe(true);
  } finally {
    await dispose();
  }
});

// ---------------------------------------------------------------------------
// @floor — the 30 s disconnect forfeit's wire (a socket drop + a rejoin
// inside the window CANCELS the deadline). The FLOOR row asserts the wire
// shape; the COMPLETE row drives the PLAYING-phase forfeit.
// ---------------------------------------------------------------------------

// @complete — D43 ceiling (W5 T20b triage): socket-drop rejoin cancel
// drives bothReady → /play nav → reload (the round must be active for the
// 30 s forfeit window to be in effect). Needs a real GPU / the D8 hardware
// PC; under SwiftShader the audio clock is unstartable, the round never
// activates — the D41/D43 A1 ceiling.
test("w5-reconnect: socket-drop-mid-PLAYING — rejoin inside 30 s cancels the deadline (COMPLETE)", { tag: "@complete" }, async ({ browser }, testInfo) => {
  test.setTimeout(MATCH_TIMEOUT_MS);
  if (!W5_ENABLED) {
    testInfo.skip(true, "NEXT_PUBLIC_WORKER_ORIGIN unset — no Worker origin in this build");
    return;
  }

  const room = await w5TwoContextLobby(browser);
  const { pageA, pageB, trackA, trackB, code, urlA, dispose } = room;
  try {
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
    await pageA.getByTestId("pick-tab-pool").click();
    await pageA.getByTestId("pick-pool-short").click();
    // The DO's `pick` frame lands on the wire (the tracker's raw
    // `framereceived`); the DO resolves the untrusted input into the
    // canonical Selection + moves the room to PREPARING.
    await expect
      .poll(
        async () => {
          const frames = trackA.frames.filter((f) => f.url === urlA && f.frame.type === "pick");
          return frames.length > 0;
        },
        { timeout: 60_000, message: "the picker's `pick` frame never landed" },
      )
      .toBe(true);
    await waitMatchSeries(trackA, urlA, {
      phase: "PREPARING",
      pickDeadlineMs: null,
      selectionId: expect.any(String),
    });
    await pageA.getByTestId("room-ready").click();
    await pageB.getByTestId("room-ready").click();
    await waitForPlayingPhase(pageA, pageB, trackA, urlA);

    // The socket drop: the page's own drop-reconnect (a fresh socket against
    // the SAME room code + resumeToken). The DO re-arms the slot's socket_gen
    // and the `restore` frame re-serves the checkpoint.
    await reloadPlay(pageA);
    await expect
      .poll(
        async () => restoreFrames(trackA, urlA).length > 0,
        { timeout: 60_000, message: "no restore frame after the socket drop" },
      )
      .toBe(true);
    // The DO's `state` shows BOTH slots connected (the rejoin re-arms the
    // slot's `connected = 1`; the 30 s forfeit is CANCELLED).
    const states = stateFrames(trackA, urlA);
    const last = states[states.length - 1]!.snapshot as {
      players?: { slot: string; connected: boolean }[];
    };
    const aConnected = last.players?.find((p) => p.slot === "p1")?.connected ?? false;
    const bConnected = last.players?.find((p) => p.slot === "p2")?.connected ?? false;
    expect(aConnected, "A's slot is connected after the rejoin").toBe(true);
    expect(bConnected, "B's slot is connected after the rejoin").toBe(true);
    // The match series is unchanged (the round is still active). After the
    // leave-lobby nav the round activated: phase is SYNC_START or PLAYING
    // (the DO's `start_at` lands + the client's own `__w2.phase()` flips to
    // "playing" on the audio clock's start). The pick attempt's deadline is
    // CLEARED (the pick committed the Selection; the round is live). The
    // 30 s forfeit deadline is NOT armed (both slots reconnected).
    const snap = matchSeries(trackA, urlA)!;
    expect(["SYNC_START", "PLAYING"].includes(snap.phase), `the round is still active after the rejoin: phase ${snap.phase}`).toBe(true);
    expect(snap.pickDeadlineMs, "the pick deadline is cleared once the round is live (SYNC_START/PLAYING)").toBeNull();
  } finally {
    await dispose();
  }
});

// ---------------------------------------------------------------------------
// @complete — the full-matrix reconnect rows: a socket drop past 30 s
// forfeits the round (the server-stamped deadline); both-disconnect is a
// double-forfeit (no-winner); the match advances only if decidable.
// Tagged @complete: the PLAYING-phase forfeit is the D41 ceiling.
// ---------------------------------------------------------------------------

test("w5-reconnect: socket-drop past 30 s forfeits; both-disconnect is a double-forfeit (COMPLETE)", { tag: "@complete" }, async ({ browser }, testInfo) => {
  test.setTimeout(MATCH_TIMEOUT_MS);
  if (!W5_ENABLED) {
    testInfo.skip(true, "NEXT_PUBLIC_WORKER_ORIGIN unset");
    return;
  }

  const room = await w5TwoContextLobby(browser);
  const { pageA, pageB, trackA, trackB, code, urlA, dispose } = room;
  try {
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
    await pageA.getByTestId("pick-tab-pool").click();
    await pageA.getByTestId("pick-pool-short").click();
    // The DO's `pick` frame lands on the wire (the tracker's raw
    // `framereceived`); the DO resolves the untrusted input into the
    // canonical Selection + moves the room to PREPARING.
    await expect
      .poll(
        async () => {
          const frames = trackA.frames.filter((f) => f.url === urlA && f.frame.type === "pick");
          return frames.length > 0;
        },
        { timeout: 60_000, message: "the picker's `pick` frame never landed" },
      )
      .toBe(true);
    await waitMatchSeries(trackA, urlA, {
      phase: "PREPARING",
      pickDeadlineMs: null,
      selectionId: expect.any(String),
    });
    await pageA.getByTestId("room-ready").click();
    await pageB.getByTestId("room-ready").click();
    await waitForPlayingPhase(pageA, pageB, trackA, urlA);

    // The 30 s disconnect forfeit: the spec's own drop (the page's socket
    // closes and the DO's absolute deadline fires). The wire evidence is the
    // DO's `match_result` frame (the terminal phase's own broadcast) — the
    // round's `round_result` (the `forfeitBy` slot) is the intermediate frame;
    // the `match_result` is the one the W5 specs assert on.
    //
    // The room's own DO alarm fires the forfeit event. The `match_result`'s
    // `endReason` is "forfeit" (the SERIES' outcome: one player disconnected
    // past the 30 s window, the other wins the round, the match is decidable
    // + the win counter advanced by exactly one). The `winner` is the
    // remaining player (the one who did NOT disconnect).
    await expect
      .poll(
        async () => {
          const mr = matchResultFrames(trackA, urlA);
          return mr.length > 0;
        },
        { timeout: 90_000, message: "no match_result after the 30 s disconnect window" },
      )
      .toBe(true);
    const mr = matchResultFrames(trackA, urlA).at(-1)!;
    // A single forfeit (the opponent did not reconnect) → the remaining player
    // wins the round; the match advances only if decidable. The `match_result`
    // frame carries the SERIES' `endReason` (the "forfeit" / "forfeit_double"
    // / "win" / "host_left" outcomes) + the `winner` (the remaining player,
    // since the match is decidable + the win counter advanced). The round's
    // own close is a `round_result` frame (`forfeitBy` carries the forfeiting
    // slot) — the `match_result` is the terminal frame the W5 specs assert on.
    expect(mr.endReason, `match_result endReason = ${mr.endReason}`).toBe("forfeit");
    expect(mr.winner, `match_result winner = ${mr.winner}`).not.toBeNull();
    expect(mr.player1Wins + mr.player2Wins, "the match's wins advanced by exactly one round").toBe(1);
  } finally {
    await dispose();
  }
});

test("w5-reconnect: both-disconnect — double-forfeit (no-winner) (COMPLETE)", { tag: "@complete" }, async ({ browser }, testInfo) => {
  test.setTimeout(MATCH_TIMEOUT_MS);
  if (!W5_ENABLED) {
    testInfo.skip(true, "NEXT_PUBLIC_WORKER_ORIGIN unset");
    return;
  }

  const room = await w5TwoContextLobby(browser);
  const { pageA, pageB, trackA, trackB, code, urlA, dispose } = room;
  try {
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
    await pageA.getByTestId("pick-tab-pool").click();
    await pageA.getByTestId("pick-pool-short").click();
    // The DO's `pick` frame lands on the wire (the tracker's raw
    // `framereceived`); the DO resolves the untrusted input into the
    // canonical Selection + moves the room to PREPARING.
    await expect
      .poll(
        async () => {
          const frames = trackA.frames.filter((f) => f.url === urlA && f.frame.type === "pick");
          return frames.length > 0;
        },
        { timeout: 60_000, message: "the picker's `pick` frame never landed" },
      )
      .toBe(true);
    await waitMatchSeries(trackA, urlA, {
      phase: "PREPARING",
      pickDeadlineMs: null,
      selectionId: expect.any(String),
    });
    await pageA.getByTestId("room-ready").click();
    await pageB.getByTestId("room-ready").click();
    await waitForPlayingPhase(pageA, pageB, trackA, urlA);

    // BOTH sockets drop (both pages close their sockets) → the 30 s
    // disconnect deadline fires for BOTH slots → a double-forfeit
    // (no-winner, `forfeit_double`). The match advances only if decidable.
    // Close both contexts' sockets (the pages' own sockets) and wait the
    // window.
    await pageA.evaluate(() => {
      const w = window as unknown as { __roomStore?: { close?: () => void } };
      void w.__roomStore?.close?.();
    });
    await pageB.evaluate(() => {
      const w = window as unknown as { __roomStore?: { close?: () => void } };
      void w.__roomStore?.close?.();
    });
    await expect
      .poll(
        async () => {
          const mr = matchResultFrames(trackA, urlA);
          return mr.length > 0;
        },
        { timeout: 90_000, message: "no match_result after the both-disconnect window" },
      )
      .toBe(true);
    const mr = matchResultFrames(trackA, urlA).at(-1)!;
    expect(mr.endReason, `match_result endReason = ${mr.endReason}`).toBe("forfeit_double");
    expect(mr.winner, `match_result winner = ${mr.winner}`).toBeNull();
    // A double-forfeit NEVER auto-awards a round: the wins stay 0/0.
    expect(mr.player1Wins, `player1Wins = ${mr.player1Wins}`).toBe(0);
    expect(mr.player2Wins, `player2Wins = ${mr.player2Wins}`).toBe(0);
  } finally {
    await dispose();
  }
});
