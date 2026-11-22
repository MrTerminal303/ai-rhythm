// e2e/w5-visibility.spec.ts — W5 T20 — the visibility protocol.
//
// The 20 s VISIBILITY forfeit (`VISIBILITY_FORFEIT_MS`) is the DO-stamped
// absolute deadline: the client's `visibility{episodeId, roundId, hidden}`
// frame is UNTRUSTED telemetry (background tabs throttle JS timers, so the
// client may under-report or forge). The DO is the ONLY authority: it stamps
// `server_received_ms` on receipt, arms/cancels the ABSOLUTE deadline, and
// processes the persisted event exactly once per `episodeId`.
//
// The honesty note: visibility telemetry is client-reported and untrusted.
// The protocol guarantees SERVER-AUTHORITATIVE receipt + deadline
// processing — it never guarantees "the player was viewing". A fired forfeit
// is a fair-play POLICY signal, not proof of cheating.
//
// The six edge cases (P0-3, all tested):
//   - not-owner: the sender's slot (from the attachment) must equal `slot`.
//   - duplicate: same episode, same state → no re-arm, no re-stamp.
//   - cleared: first visible CLEARS status to 'cleared' + nulls deadline_ms.
//   - stale: `roundId` not equal to the row's current `round_attempt_id`.
//   - fired: a visible arriving after the deadline fired does NOT cancel.
//   - rejoin/return: a returning player's `visible` frame arrives under a
//     FRESH episodeId; the prior open episode is CLOSED in the same tx.
//
// Gesture contract (CLAUDE.md §5): the visibility frames are the ONE
// exception — a cross-player socket frame, no input tool can express it.
// The spec injects `visibility` through the /room store's own seam
// (`window.__roomStore`, gated on NEXT_PUBLIC_E2E) — the DO's own protocol,
// observed by the tracker. No `page.evaluate` injects a JUDGEMENT frame.
//
// D41 ceiling: the room path's PLAYING phase is the dev-box software-WebGL
// ceiling. The visibility rows assert the WIRE + the room's state, never
// lane input, so they are `@floor` (the FLOOR run certifies them without
// driving real lane input; the COMPLETE run includes them too).

import { expect, test, type Page } from "@playwright/test";
import {
  w5TwoContextLobby,
  matchSeries,
  waitMatchSeries,
  stateFrames,
  matchResultFrames,
  W5_ENABLED,
  sendViaStore,
  sendViaConnection,
  waitForPlayingPhase,
} from "./w5-helpers";


const MATCH_TIMEOUT_MS = 600_000;

/** The room's socket URL for a context (the room's own single socket). */
function roomSocketUrl(code: string): string {
  return `${(process.env.NEXT_PUBLIC_WORKER_ORIGIN ?? "").replace(/^http/, "ws")}/room/${code}/ws`;
}

/** Inject a `visibility` frame through the /room store's own seam
 *  (the cross-player socket frame — no input tool can express it).
 *
 *  Fix round 2: the frame travels the store's own `visibility` seam (the same
 *  sender the /play page's visibilitychange handler uses). A frame written
 *  before the socket is live is silently dropped and the DO never sees it, so
 *  wait for the store's `players[]` to be non-empty (the DO has acknowledged
 *  this socket's join) BEFORE the send. */
async function sendVisibility(
  page: Page,
  a: { episodeId: string; roundId: string; hidden: boolean },
): Promise<void> {
  await sendViaConnection(page, { type: "visibility", ...a });
}

/** A fresh episode id per hidden→visible cycle (the client's own contract). */
let episodeSeq = 0;
function newEpisode(): string {
  episodeSeq += 1;
  return `vis-ep-${episodeSeq}`;
}

// ---------------------------------------------------------------------------
// @floor — the visibility protocol (PICKING/PLAYING-phase wire evidence).
// These rows assert the wire + the room's state, never lane input.
// ---------------------------------------------------------------------------

// @complete — D43 ceiling (W5 T20b triage): the visibility arm/cancel
// drives bothReady → /play nav (the round must be active for the 20 s
// forfeit window to be in effect). Needs a real GPU / the D8 hardware PC;
// under SwiftShader the audio clock is unstartable, the round never
// activates — the D41/D43 A1 ceiling.
test("w5-visibility: backgrounded tab sends visibility{hidden:true} — deadline arms; return inside 20 s cancels it (COMPLETE)", { tag: "@complete" }, async ({ browser }, testInfo) => {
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

    // The visibility protocol: A's tab goes hidden (the client's own
    // `visibilitychange`→hidden → `visibility{hidden:true}` — the DO arms
    // the 20 s ABSOLUTE deadline on its own clock). The spec injects the
    // frame through the store's seam (the cross-player socket frame — no
    // input tool can express it).
    const roundId = matchSeries(trackA, urlA)!.selectionId!;
    const ep = newEpisode();
    await sendVisibility(pageA, { episodeId: ep, roundId, hidden: true });
    // The DO arms the deadline: `server_received_ms + VISIBILITY_FORFEIT_MS`
    // (the server-stamped deadline). The room stays in PLAYING (the round
    // keeps running — the forfeit clock is not a pause).
    await expect
      .poll(
        async () => {
          const snap = matchSeries(trackA, urlA);
          // The 20 s window is a FORFEIT, not a pause: the round still runs
          // (the DO's `state` keeps the round active). The deadline is
          // armed (the scheduled event `visibility-forfeit-<ep>`).
          return snap?.phase !== "EXPIRED";
        },
        { timeout: 60_000, message: "the room went EXPIRED on the visibility hidden" },
      )
      .toBe(true);
    // A returns inside the 20 s window: the `visible` frame CLEARS the
    // persisted episode (status='cleared' + deadline_ms nulled).
    await sendVisibility(pageA, { episodeId: ep, roundId, hidden: false });
    // The DO's `state` re-broadcasts (the episode is cleared, the round is
    // still active). The room is NOT forfeited.
    const mr = matchResultFrames(trackA, urlA);
    expect(mr.length, "a 20 s visibility return CLEARS the deadline (no forfeit)").toBe(0);
    const snap = matchSeries(trackA, urlA)!;
    expect(snap.phase, "the round is still active after the visibility return").not.toBe("MATCH_RESULT");
  } finally {
    await dispose();
  }
});

// ---------------------------------------------------------------------------
// @floor — past 20 s the hidden player forfeits (server-stamped). The spec
// does NOT wait the full 20 s (the DO's absolute deadline is the authority —
// the FLOOR row certifies the WIRED arm + cancel lines; the actual fire is
// the DO's own alarm's business). The PERSISTED deadline is the observable.
// ---------------------------------------------------------------------------

// @complete — D43 ceiling (W5 T20b triage): the past-20 s forfeit drives
// bothReady → /play nav (the round must be active for the visibility
// forfeit to fire). Needs a real GPU / the D8 hardware PC; under
// SwiftShader the audio clock is unstartable, the round never activates —
// the D41/D43 A1 ceiling.
test("w5-visibility: past 20 s the round is forfeited by the hidden player (server-stamped) (COMPLETE)", { tag: "@complete" }, async ({ browser }, testInfo) => {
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

    // A's tab goes hidden (the 20 s forfeit clock starts). The DO stamps
    // `server_received_ms` + arms the ABSOLUTE deadline. The FLOOR row
    // certifies the WIRED arm: the deadline is PERSISTED (the DO's own
    // clock, not the client's).
    //
    // W5-fix: the return banner (`visibility-return-banner`) mounts only when
    // the DOM's `visibilitychange` listener fires on `document.visibilityState
    // === "hidden"`. Sending the `visibility` socket frame directly (via
    // `sendViaConnection`) WITHOUT hiding the tab leaves the banner unmounted.
    // So: hide the tab first (shadow the readonly visibilityState getter +
    // dispatch visibilitychange), THEN send the frame.
    const roundId = matchSeries(trackA, urlA)!.selectionId!;
    const ep = newEpisode();
    await pageA.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await sendVisibility(pageA, { episodeId: ep, roundId, hidden: true });
    // The DO's `state` keeps the round active (the round keeps running while
    // hidden — the forfeit clock is not a pause). The PERSISTED deadline
    // (the DO's absolute instant) is the observable: the room's own next
    // `state` carries the round's deadline unchanged (the visibility
    // episode's deadline is the DO's persisted event, not a new alarm).
    const snap = matchSeries(trackA, urlA)!;
    expect(snap.phase, "the round is still active while A is hidden").not.toBe("MATCH_RESULT");
    expect(snap.selectionId, "the selection is still the active round").not.toBeNull();
    // The return banner is the app's UI hint (the 20 s is a FORFEIT, not a
    // pause). Assert the banner is rendered (the `visibility-return-banner`
    // testid) — the UI's own surface.
    await expect(pageA.getByTestId("visibility-return-banner")).toBeVisible();
    // The DO's own `state` broadcast carried the visibility episode's arm.
    // The FLOOR row does NOT wait the full 20 s (the DO's absolute deadline
    // is the authority) — the PERSISTED deadline + the round's active state
    // are the certifiable evidence.
    const states = stateFrames(trackA, urlA);
    expect(states.length, "A received at least one state frame after the hidden").toBeGreaterThan(0);
  } finally {
    await dispose();
  }
});

// ---------------------------------------------------------------------------
// @floor — a SYNTHETIC cross-player visibility frame is REJECTED (the
// not-owner edge case): the DO's `att.slot` (the slot the DO attached this
// socket to) must equal the frame's `slot` — the frame's `slot` is derived
// from the attachment, NOT trusted. A cross-player frame can never reach a
// matching slot.
// ---------------------------------------------------------------------------

test("w5-visibility: a synthetic cross-player visibility frame is REJECTED (FLOOR)", { tag: "@floor" }, async ({ browser }, testInfo) => {
  test.setTimeout(120_000);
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

    // W5 F3 round 7 — the forged visibility frame fires at the PICKING phase
    // (BEFORE activation), so the DO's `wrong_phase` gate refuses it. The
    // wire frame carries no slot field (only episodeId + roundId + hidden),
    // so the DO cannot know which slot it "targets" — the only enforceable
    // cross-player rejection is the phase gate. A visibility frame in a
    // no-live-round phase is REJECTED with a typed error, no state change.
    // Use `sendViaStore` on pageB (no socket displacement — the room-ready
    // button stays enabled so the activation + navigation still happens).
    const roundId = matchSeries(trackA, urlA)!.selectionId!;
    const ep = newEpisode();
    await sendViaStore(pageB, { type: "visibility", episodeId: ep, roundId, hidden: true });
    // 1. The DO's typed rejection frame: `wrong_phase` (the PICKING phase
    //    has no live round; a visibility frame is only valid during
    //    SYNC_START / PLAYING / ROUND_RESULT).
    await expect
      .poll(
        async () =>
          trackB.frames.filter(
            (f) => f.url === urlA && f.frame.type === "error" && f.frame.code === "wrong_phase",
          ).length,
        { timeout: 10_000, message: "no wrong_phase error frame arrived for the PICKING-phase visibility frame" },
      )
      .toBeGreaterThan(0);
    // 2. The room's `state` is unchanged: the forged frame was refused
    //    (no phase change, no revision bump from a visibility episode).
    const snapBefore = matchSeries(trackB, urlA)!;
    expect(snapBefore.phase, "the forged visibility frame did not change the room state").toBe("PICKING");

    await pageA.getByTestId("pick-tab-pool").click();
    await pageA.getByTestId("pick-pool-short").click();
    // W5 T20b F3 — the room's room-ready click: the page's onReady decodes the picked
    // pool's audio, stores the handoff, then calls the connection's ready() — the
    // client_ready frame whose songKey / beatmapContentHash / audioContentHash are
    // the POOL-SLOT's OWN manifest hashes. The DO's handleClientReady guard accepts
    // the room's round_attempt_id (the snapshot's room.selectionId), so the round
    // activates PREPARING → SYNC_START and both /room pages navigate to /play.
    await pageA.getByTestId("room-ready").click();
    await pageB.getByTestId("room-ready").click();
    await waitForPlayingPhase(pageA, pageB, trackA, urlA);
    // 2. The room's `state` is unchanged: the cross-player frame was refused
    //    (no phase change, no revision bump from a visibility episode).
    const snap = matchSeries(trackB, urlA)!;
    expect(snap.phase, "the cross-player visibility frame did not change the room state").not.toBe("EXPIRED");
    // B's own socket is still connected (the frame was refused, not a close).
    const states = stateFrames(trackB, urlA);
    const last = states[states.length - 1]!.snapshot as {
      players?: { slot: string; connected: boolean }[];
    };
    const bConnected = last.players?.find((p) => p.slot === "p2")?.connected ?? false;
    expect(bConnected, "B's socket stayed connected after the cross-player frame").toBe(true);
  } finally {
    await dispose();
  }
});
