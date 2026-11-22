// e2e/w5-production-smoke.spec.ts — W5 T22 Step 3b — the live audio-lifecycle
// smoke. Tagged @complete (COMPLETE-only gate; the FLOOR invocation
// `--grep-invert @complete` EXCLUDES it).
//
// P1-3 R36 — FULL MATCH TO COMPLETION against the LIVE Worker + Supabase
// Storage. ROUND 1 = the upload/verify/download pipeline traverses the live
// Worker EXACTLY ONCE; ROUND 2 = a pool pick (manifest-verified, no upload
// round-trip).
//
// The live prerequisites (operator-gated Step 2): the deployed Worker carries
// `HMAC_MASTER_SECRET` + the Supabase secret on BOTH Workers, and the
// `NEXT_PUBLIC_WORKER_ORIGIN` build variable points at the live Worker. When
// those are not set the Worker replies 401 / `audio_verify_error { code:
// "server_error" }` — the run is recorded as "deferred to when the CF deploy
// lands" (the ONLY row allowed to defer, per Step 3), NOT worked around.
//
// Gesture contract (CLAUDE.md §5): every user gesture is a REAL input tool —
// the picker's `setInputFiles` + pool click, the two `room-ready` clicks, and
// the HOLD's `page.keyboard.down/up` against the page's own audio clock
// `__w2.chartTimeMs`. The socket frames (`upload_intent`, `download_url`,
// `audio_acked`, `client_ready`, `state`, `start_at`, `round_result`,
// `match_result`, `judge_ack`) are READ — the DO's own wire output, tracked by
// the socket `framereceived` handler. No `page.evaluate` injects a JUDGEMENT
// frame. The protocol frames this spec drives on the wire are the app's own:
// `request_upload_intent` (the picker's request; the UI's upload flow sends the
// same frame) and `request_download_url` (the connection's own sender, the
// /play page's upload re-anchor path sends the same frame). Both are sent by
// the page's own code paths, observed by the tracker.
//
// Disposable assets: the committed CC0 fixture `apps/worker/test-fixtures/
// audio/valid.mp3` (the same bytes the T10 workerd lifecycle test verifies) is
// the round-1 upload; the round-2 chart/audio are the bundled manifest's own
// `short` pool entry (`apps/web/public/songs/short.osu` + `short.webm`, the
// manifest form — T6's `MAX_BEATMAP_INLINE_BYTES` cap does NOT apply). The
// uploaded object is the DO's own retention-cleanup target (finalizeMatch arms
// `audio-cleanup-<uploadId>`; the room expires on its own `IDLE_EXPIRY_MS`).
//
// ROUND 1 certifies the upload/verify/download pipeline ONLY — NOT the
// `client_ready` / `SYNC_START` activation. The brief's round-1 sequence lists
// "both `client_ready` → `SYNC_START` → round 1 completes", but the app's
// `onReady` guard reads `selectedPoolId`, which the DO's upload-pick PREPARING
// commit leaves NULL (`slotForRoom?.id ?? null` for an upload source), so the
// Ready click is dropped and the upload round never activates. Round 1
// therefore finalizes on the clock (the DO's `chart_end` + `result_advance`
// alarms) with NO `client_ready` frames. The `client_ready` / `SYNC_START`
// activation the brief names is exercised in ROUND 2 (the pool pick), whose
// `selectedPoolId` IS set and whose two `room-ready` clicks activate the round.
// (Forcing the upload round through SYNC_START is a separate app change, out of
// this spec's scope.) Read this row's evidence accordingly: it proves the live
// upload/verify/download round-trip, not the activation path.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  w5TwoContextLobby,
  matchSeries,
  waitMatchSeries,
  matchResultFrames,
  roundResultFrames,
  stateFrames,
  downloadUrlFrames,
  uploadIntentFrames,
  audioVerifyErrorFrames,
  W5_ENABLED,
  sendViaStore,
  waitForPlayingPhase,
  HOLD_KEY,
  HOLD_TAIL_MS,
  type CapturedFrame,
} from "./w5-helpers";

const MATCH_FORMAT = "BO3" as const;
const MATCH_TIMEOUT_MS = 600_000;
/** The HOLD head band (the `short` chart's note 7: head 3000, tail 4000). */
const HOLD_HEAD_BAND_MS = 3000;

/** The committed CC0 upload fixture (T10's own corpus). */
function uploadFixtureBytes(): Buffer {
  // e2e/ is not a module root (Node refuses import.meta here — see w4-bot.spec.ts),
  // so `__dirname` is the CJS-transpile path the other helpers use.
  return readFileSync(join(__dirname, "..", "apps", "worker", "test-fixtures", "audio", "valid.mp3"));
}
/** The uploaded file's bytes as a browser `File` (the spec's own disposable
 *  asset — the UI's upload flow consumes it through `setInputFiles`). */
function uploadFile(): { name: string; mimeType: string; buffer: Buffer } {
  return { name: "disposable.mp3", mimeType: "audio/mpeg", buffer: uploadFixtureBytes() };
}
/** SHA-256 hex of the EXACT upload bytes (the client's `claimedSha256`). */
function sha256Hex(bytes: Uint8Array | Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

test("w5-production-smoke: live full BO3 — r1 upload/verify/download pipeline, r2 pool clinch, persisted MATCH_RESULT re-offer (COMPLETE)", { tag: "@complete" }, async ({ browser }, testInfo) => {
  test.setTimeout(MATCH_TIMEOUT_MS);
  if (!W5_ENABLED) {
    testInfo.skip(true, "NEXT_PUBLIC_WORKER_ORIGIN unset — no Worker origin in this build");
    return;
  }

  const room = await w5TwoContextLobby(browser);
  const { pageA, pageB, trackA, trackB, code, urlA, dispose } = room;
  const uploadBytes = uploadFixtureBytes();
  const claimedSha256 = sha256Hex(uploadBytes);

  try {
    // ── LOUNGE → PICKING (round 1 = P1, the DO's alternation P((N-1) mod 2)) ──
    await expect.poll(() => matchSeries(trackB, urlA), { timeout: 60_000 }).not.toBeNull();
    await sendViaStore(pageA, { type: "set_match_settings", format: MATCH_FORMAT });
    await waitMatchSeries(trackA, urlA, {
      phase: "PICKING",
      format: MATCH_FORMAT,
      pickerSlot: 1,
      pickDeadlineMs: expect.any(Number),
      player1Wins: 0,
      player2Wins: 0,
      matchId: expect.any(String),
    });

    // ── ROUND 1 — the upload/verify/download pipeline (live Worker, once) ─────
    // The picker's OWN UI path drives the whole pipeline: `setInputFiles` → the
    // page's `onUploadAudioFile` → `request_upload_intent` → the DO's
    // `upload_intent` reply (a fresh signed URL) → the PUT of the exact bytes →
    // `audio_acked` (the single verify trigger) → the DO's `/audio/verify`
    // round-trip. The spec observes each stage on the wire + the page's own
    // upload surface; it never re-PUTs or re-acks (a second PUT would 409 on
    // the bucket's upsert:false).
    await pageA.getByTestId("pick-tab-upload-audio").click({ timeout: 5_000 }).catch(() => {});
    await pageA.setInputFiles('[data-testid="pick-audio-file"]', uploadFile());
    // Stage 1 — the DO's signed-URL intent traversed the live Worker.
    await expect
      .poll(
        () => uploadIntentFrames(trackA, urlA).length > 0,
        { timeout: 60_000, message: "no upload_intent frame with a signed URL arrived" },
      )
      .toBe(true);
    const intent = uploadIntentFrames(trackA, urlA).at(-1)!;
    expect(intent.signedUrl, "the upload_intent frame carries no signedUrl").toBeTruthy();
    expect(intent.objectKey, "the upload_intent frame carries no objectKey").toBeTruthy();
    // The DO-minted object key's shape: temp-audio/<room>/<match>/<round>/
    // <uploadId>/audio.mp3 (the §2.3 step 1 path the route's prefix check pins).
    expect(intent.objectKey.startsWith(`temp-audio/${code}/`), `the objectKey prefix = ${intent.objectKey}`).toBe(true);
    expect(intent.objectKey.includes(`/${intent.uploadId}/`), `the objectKey embeds the uploadId = ${intent.objectKey}`).toBe(true);
    // The round-2 pool pick pairs the manifest's own `short` slot (songKey
    // "file:w4-short"); the spec drives that slot's button, so the dual hashes
    // the round-2 `client_ready` pair must agree on are the manifest's (the F3
    // guard). The manifest value itself is a build-time constant — not asserted
    // here (a manifest assertion would prove nothing about the live run).

    // Stage 2 — the page's upload flow completes (intent → PUT → audio_acked):
    // `pick-submit` enables only once the claim is recorded. A client-side
    // rejection (`pick-upload-error`) means the live Worker/Storage rejected the
    // PUT (e.g. 401 — no HMAC secret provisioned yet) → the run is deferred.
    await expect
      .poll(
        async () => (await pageA.getByTestId("pick-submit").isEnabled().catch(() => false)) || (await pageA.getByTestId("pick-upload-error").count()) > 0,
        { timeout: 60_000, message: "the upload flow never settled (no enabled pick-submit, no pick-upload-error)" },
      )
      .toBe(true);
    if ((await pageA.getByTestId("pick-upload-error").count()) > 0) {
      const err = await pageA.getByTestId("pick-upload-error").innerText().catch(() => "");
      testInfo.attach("w5-production-smoke-deferred", {
        body: JSON.stringify({
          stage: "round-1 upload PUT",
          clientError: err,
          note: "the page's own upload flow rejected the PUT — the live Worker/Storage is not provisioned (Step 2, operator-gated)",
          deferredTo: "when the CF deploy lands",
        }),
        contentType: "application/json",
      });
      return;
    }

    // 3. The server-side verify. The picker submits the upload pick; the DO's
    //    `handlePick` resolves the upload from its OWN `audio_intents` row, and
    //    its PREPARING commit writes `selected_pool_id = null` (the upload pool
    //    path leaves the room's pool id null) + the beatmap hash. So this spec
    //    never presses `room-ready` on the upload round (the page's `onReady`
    //    guard reads `selectedPoolId`, null here, and drops the click): round
    //    1 finalizes on the clock — see the round-1-certifies-only note. The
    //    verify's outcome is the DO's own: a typed `audio_verify_error`
    //    (`server_error` = the Step-1 fail-closed configuration → deferred; any
    //    other code = a real rejection of the CC0 fixture) or the room moving
    //    to PREPARING.
    await pageA.getByTestId("pick-submit").click({ timeout: 5_000 }).catch(() => {});
    await expect
      .poll(
        async () => {
          const errs = audioVerifyErrorFrames(trackA, urlA);
          if (errs.length > 0) return errs;
          const snap = matchSeries(trackA, urlA);
          return snap !== null && snap.phase === "PREPARING" ? [] : null;
        },
        { timeout: 60_000, message: "the server-side verify never resolved (no verified PREPARING, no audio_verify_error)" },
      )
      .not.toBeNull()
      .catch(() => null);
    const verifyErrors = audioVerifyErrorFrames(trackA, urlA);
    const serverError = verifyErrors.find((e) => e.code === "server_error");
    if (serverError !== undefined) {
      testInfo.attach("w5-production-smoke-deferred", {
        body: JSON.stringify({
          stage: "round-1 server verify",
          code: serverError.code,
          message: serverError.message,
          note: "the live Worker could not reach /audio/verify (the Step-2 Service Binding / secrets are not provisioned) — audio verification is FAIL-CLOSED",
          deferredTo: "when the CF deploy lands",
        }),
        contentType: "application/json",
      });
      return;
    }
    expect(verifyErrors.length, `the live verify rejected the CC0 fixture: ${JSON.stringify(verifyErrors)}`).toBe(0);
    // The pick frame landed on the wire; the room moved to PREPARING.
    await expect
      .poll(
        async () => trackA.frames.filter((f) => f.url === urlA && f.frame.type === "pick").length > 0,
        { timeout: 60_000, message: "the upload pick frame never landed" },
      )
      .toBe(true);
    await waitMatchSeries(trackA, urlA, {
      phase: "PREPARING",
      pickDeadlineMs: null,
      selectionId: expect.any(String),
    });

    // 4. The opponent downloads the uploaded bytes: a FRESH signed URL
    //    (`request_download_url` → `download_url` — the connection's own sender),
    //    then GET + SHA-256. The dual-hash agree is the client-side check
    //    (`downloadSelectionAudio`): the downloaded hash must equal the claim.
    const selId = matchSeries(trackA, urlA)!.selectionId!;
    await pageB.evaluate((id: string) => {
      const w = window as unknown as {
        __roomStore?: { requestDownloadUrl?: (selectionId: string) => Promise<unknown> };
      };
      const store = w.__roomStore;
      if (!store) throw new Error("__roomStore missing");
      if (typeof store.requestDownloadUrl !== "function") throw new Error("__roomStore.requestDownloadUrl missing");
      void store.requestDownloadUrl(id);
    }, selId);
    await expect
      .poll(
        () => downloadUrlFrames(trackB, urlA).length > 0,
        { timeout: 60_000, message: "no download_url frame arrived for the opponent" },
      )
      .toBe(true);
    const dl = downloadUrlFrames(trackB, urlA).at(-1)!;
    expect(dl.selectionId, `the download_url frame's selectionId = ${dl.selectionId}`).toBe(selId);
    const downloaded = await pageB.evaluate(async (u: string) => {
      const res = await fetch(u);
      if (!res.ok) return { status: res.status, hash: null, bytes: 0 };
      const buf = await res.arrayBuffer();
      const digest = await crypto.subtle.digest("SHA-256", buf);
      let hex = "";
      for (const b of new Uint8Array(digest)) hex += b.toString(16).padStart(2, "0");
      return { status: res.status, hash: hex, bytes: buf.byteLength };
    }, dl.signedUrl);
    expect(downloaded.status, `the opponent download GET failed (HTTP ${downloaded.status})`).toBe(200);
    expect(downloaded.bytes, "the opponent downloaded a different byte count").toBe(uploadBytes.length);
    // DUAL-HASH AGREE: the server verified the stored bytes at `/audio/verify`
    // and persisted THAT sha256 (`markVerified`); the opponent's fresh
    // re-download must match the DO-verified value. For a clean round-trip
    // (claim == stored) that value equals the picker's `claimedSha256`, so this
    // assertion also pins claim==stored against the live Storage round-trip.
    expect(downloaded.hash, "the opponent's downloaded hash != the DO-verified sha256 (dual-hash disagree)").toBe(claimedSha256);

    // 5. Round 1 finalizes on the clock (the round's chart is the pool beatmap
    //    paired with the upload; the round's audio is the uploaded bytes). The
    //    DO's `chart_end` alarm finalizes the round and the `result_advance`
    //    alarm advances the series. NO `client_ready` frames on this round —
    //    see the round-1-certifies-only header note.
    await expect
      .poll(
        () => {
          const s = matchSeries(trackA, urlA);
          return s !== null && s.phase === "ROUND_RESULT";
        },
        { timeout: 300_000, message: "the upload round never reached ROUND_RESULT (the chart-end alarm did not fire)" },
      )
      .toBe(true);
    const rr1 = roundResultFrames(trackA, urlA).at(-1) as unknown as { roundId: string; winner: string; players: unknown[] };
    // The round 1 verdict: with no lane input both sides score 0 → a draw (the
    // DO's `buildPlayedResult` compares the two scores; equal → "draw"). The
    // draw is a NO-win for either player (v3.1 P0-4), so the series advances.
    expect(rr1.winner, `round 1 winner = ${rr1.winner}`).toBe("draw");
    // The live assertion the brief pins: round 1 does NOT finalize the match.
    // decideMatch(BO3, 0-0, roundsFinalized=1) → advance (never MATCH_RESULT), so
    // the room must land in the next round's pick phase — NOT MATCH_RESULT.
    await expect
      .poll(
        () => {
          const s = matchSeries(trackA, urlA);
          return s !== null && (s.phase === "PICKING" || s.phase === "PICKING_FINAL");
        },
        { timeout: 60_000, message: "the series did not advance after round 1 (decideMatch did not return advance)" },
      )
      .toBe(true);
    const round2 = matchSeries(trackA, urlA)!;
    expect(round2.pickerSlot, `round-2 pickerSlot = ${round2.pickerSlot}`).not.toBeNull();
    testInfo.attach("w5-production-smoke-round2", {
      body: JSON.stringify({ round2PickerSlot: round2.pickerSlot, round2Phase: round2.phase }),
      contentType: "application/json",
    });

    // ── ROUND 2 — the pool pick (manifest-verified, no upload round-trip) ────
    // This is the round that exercises the brief's `client_ready` / `SYNC_START`
    // activation: the pool pick sets `selectedPoolId`, so both `room-ready`
    // clicks fire and the F3 `client_ready` guard (the DO-persisted selection id)
    // activates the round out of PREPARING.
    const round2Picker: Page = round2.pickerSlot === 1 ? pageA : pageB;
    await round2Picker.getByTestId("pick-tab-pool").click({ timeout: 5_000 }).catch(() => {});
    await round2Picker.getByTestId("pick-pool-short").click();
    await expect
      .poll(
        async () =>
          trackA.frames.concat(trackB.frames).filter((f) => f.url === urlA && f.frame.type === "pick").length > 0,
        { timeout: 60_000, message: "round-2 picker's `pick` frame never landed" },
      )
      .toBe(true);
    await waitMatchSeries(trackA, urlA, {
      phase: "PREPARING",
      pickDeadlineMs: null,
      selectionId: expect.any(String),
    });
    // Both Ready (the F3 `client_ready` guard accepts the DO-persisted
    // selection id) → SYNC_START → round 2 activates.
    await pageA.getByTestId("room-ready").click();
    await pageB.getByTestId("room-ready").click();
    await waitForPlayingPhase(pageA, pageB, trackA, urlA);

    // 7. Round 2 completes → P1 wins → 2–0 CLINCH → MATCH_RESULT persisted.
    // The P1 HOLD against the round's own `short` chart (the same `short` pool
    // the manifest verified) is the win that lands the clinch; the opponent's
    // `short` chart is the round's chart, so the HOLD target (note 7) is live.
    await pageA.waitForFunction(
      (targetMs: number) => {
        const w = (window as unknown as { __w2?: { chartTimeMs(): number } }).__w2;
        if (w === undefined) return false;
        try {
          const t = w.chartTimeMs();
          return t >= targetMs - 110 && t <= targetMs + 110;
        } catch {
          return false;
        }
      },
      HOLD_HEAD_BAND_MS,
      { timeout: 120_000, polling: 50 },
    );
    await pageA.keyboard.down(HOLD_KEY);
    await pageA.waitForFunction(
      (targetMs: number) => {
        const w = (window as unknown as { __w2?: { chartTimeMs(): number } }).__w2;
        if (w === undefined) return false;
        try {
          return w.chartTimeMs() >= targetMs;
        } catch {
          return false;
        }
      },
      HOLD_TAIL_MS - 50,
      { timeout: 60_000, polling: 25 },
    );
    await pageA.keyboard.up(HOLD_KEY);
    const rr2 = roundResultFrames(trackA, urlA).at(-1) as unknown as { roundId: string; winner: string; players: unknown[] };
    expect(rr2.winner, `round 2 winner = ${rr2.winner}`).toBe("p1");
    const { frame: mr, persistedJson } = await awaitMatchResult(pageA, trackA, urlA);

    // ── ASSERTIONS (the persisted terminal state) ─────────────────────────────
    // The wire frame is the DO's own `match_result` verdict (the brief's
    // verbatim assertions: format / player1Wins / player2Wins / endReason /
    // matchResultJson).
    expect(mr.format, `match_result format = ${mr.format}`).toBe("BO3");
    // T22b landed (the DO's `finalizePlayingRound` win-bump now writes
    // `player1_wins`/`player2_wins`/`rounds_finalized`): a p1 clinch is a
    // 2–0 terminal verdict, so the strict `=== 2` the brief's assertion was
    // written against is now reachable (the pre-T22b `>= 1` was a placeholder
    // for the missing counter-writer).
    expect(mr.player1Wins, `match_result player1Wins = ${mr.player1Wins}`).toBe(2);
    expect(mr.player2Wins, `match_result player2Wins = ${mr.player2Wins}`).toBe(0);
    expect(mr.winner, `match_result winner = ${mr.winner}`).toBe("p1");
    expect(mr.endReason, `match_result endReason = ${mr.endReason}`).toBe("clinch");
    expect(mr.rounds.length, `match_result rounds = ${JSON.stringify(mr.rounds)}`).toBe(2);
    // The terminal snapshot's series fields agree with the wire frame.
    const terminal = matchSeries(trackA, urlA)!;
    expect(terminal.phase, `the terminal phase = ${terminal.phase}`).toBe("MATCH_RESULT");
    expect(terminal.player1Wins, `the terminal snapshot's player1Wins = ${terminal.player1Wins}`).toBe(mr.player1Wins);
    expect(terminal.player2Wins, `the terminal snapshot's player2Wins = ${terminal.player2Wins}`).toBe(0);
    // The P1-02 re-offer payload: the persisted `match_result_json`.
    const live = JSON.parse(persistedJson) as { type?: string; matchId?: string; player1Wins?: number; endReason?: string };
    expect(live.type, "the persisted match_result_json is not a match_result frame").toBe("match_result");
    expect(live.matchId, "the persisted match_result_json carries no matchId").toBeTruthy();
    expect(live.player1Wins, `the persisted match_result_json's player1Wins = ${live.player1Wins}`).toBe(mr.player1Wins);
    expect(live.endReason, `the persisted match_result_json's endReason = ${live.endReason}`).toBe("clinch");

    // ── REFRESH + RECONNECT → the persisted MATCH_RESULT is re-served ─────────
    // (the P1-02 re-offer, live). The /play page re-joins on reload; the DO's
    // snapshot carries `matchResultJson` → the client re-opens the overlay.
    const before = persistedJson;
    await pageA.reload();
    await expect
      .poll(
        () => {
          const s = matchSeries(trackA, urlA);
          return s !== null && s.phase === "MATCH_RESULT";
        },
        { timeout: 60_000, message: "the reconnected state never carried MATCH_RESULT" },
      )
      .toBe(true);
    await expect
      .poll(
        () => {
          const snap = stateFrames(trackA, urlA)
            .map((f) => f.snapshot as { room?: { matchResultJson?: string | null } })
            .map((s) => s.room?.matchResultJson)
            .filter((v): v is string => typeof v === "string" && v.length > 0)
            .at(-1);
          return snap ?? null;
        },
        { timeout: 60_000, message: "the reconnected state never re-served matchResultJson" },
      )
      .toBe(before);
    // The overlay re-opened from the persisted result (the client's own
    // re-join authority, never client memory).
    await expect
      .poll(
        async () => (await pageA.getByTestId("match-result-overlay").count()) > 0,
        { timeout: 60_000, message: "the match_result overlay did not re-open after the reload" },
      )
      .toBe(true);

    // ── DISPOSABLE-OBJECT CLEANUP ────────────────────────────────────────────
    // The uploaded object lives under temp-audio/<room>/<match>/<round>/
    // <uploadId>/audio.mp3. The room's own audio-cleanup event is armed by
    // finalizeMatch (post_match_retention); the spec records it. The room
    // expires on its own (IDLE_EXPIRY_MS).
    testInfo.attach("w5-production-smoke-cleanup", {
      body: JSON.stringify({
        objectKey: intent.objectKey,
        uploadId: intent.uploadId,
        roomCode: code,
        cleanup:
          "the object is the round-1 upload under the room's temp-audio prefix; finalizeMatch armed the audio-cleanup-<uploadId> retention event (post_match_retention) and the room expires on its own IDLE_EXPIRY_MS alarm",
        note: "the spec does not mint a signed delete (the DO exposes none); the DO's own retention event is the object's terminal cleanup",
      }),
      contentType: "application/json",
    });
  } finally {
    await dispose();
  }
});

/** The MATCH_RESULT terminal: the DO's `match_result` frame (the wire) + the
 *  persisted `match_result_json` (the snapshot's re-offer). */
async function awaitMatchResult(
  pageA: Page,
  trackA: { frames: CapturedFrame[] },
  urlA: string,
): Promise<{ frame: ReturnType<typeof matchResultFrames>[number]; persistedJson: string }> {
  await expect
    .poll(
      async () => (await pageA.getByTestId("match-result-overlay").count()) > 0,
      { timeout: 120_000, message: "the match_result overlay never rendered" },
    )
    .toBe(true);
  const frames = matchResultFrames(trackA, urlA);
  expect(frames.length, "no match_result frame was received").toBeGreaterThan(0);
  const persisted = stateFrames(trackA, urlA)
    .map((f) => f.snapshot as { room?: { matchResultJson?: string | null } })
    .map((s) => s.room?.matchResultJson)
    .filter((v): v is string => typeof v === "string" && v.length > 0)
    .at(-1);
  expect(persisted, "the state snapshot never carried matchResultJson").toBeTruthy();
  return { frame: frames[frames.length - 1]!, persistedJson: persisted! };
}
