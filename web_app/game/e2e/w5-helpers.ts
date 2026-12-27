// e2e/w5-helpers.ts — W5 T20: the match-flow / audio / reconnect / visibility
// two-context room harness, built on the W4 `w4-helpers.ts` shape.
//
// Two real browser contexts are two players: A creates the room through the
// app's own /room form, B joins it. The W4 `twoContextShortRound` helper
// hard-wires the host picking the `short` pool and BOTH clicking Ready (the
// W4 single-round shape). The W5 match shape is different:
//
//   - the match format is the SERVER's `set_match_settings` write (host-only;
//     there is NO lobby UI control for BO3/BO5 in W5 — the host sets it on the
//     wire). The DO's own `state` snapshot carries `format` + `pickerSlot` +
//     `pickDeadlineMs` + the win counters, so the match-series read is the
//     wire truth.
//   - rounds are PICKED (the `pick` frame — the untrusted input the DO resolves
//     into the canonical Selection), not `set_settings`. The DO alternates the
//     picker slot by round (P((N-1) mod 2): round 1 = p1, round 2 = p2, …).
//   - the round activates on BOTH clients' `client_ready` (the dual-hash
//     gate); the DO's `start_at` + the leave-lobby nav route both /room pages
//     to /play?room=<code>.
//
// Observation is by the sockets' own frames (`framereceived`) — never by
// reaching into the connection object. The DO's own verdicts
// (`judge_ack` / `opp_judge` / `state` / `start_at` / `round_result` /
// `match_result`) are what these specs assert on.
//
// D41 / D43: the room path's PLAYING phase is the dev-box software-WebGL
// ceiling — the specs that drive real lane input mid-round are tagged
// `@complete` so the FLOOR run skips them; the wire/lobby/overlay shape
// (no PLAYING input) is `@floor`. See each spec's header for the exact
// row-to-tag mapping.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  Browser,
  BrowserContext,
  Page,
  expect,
} from "@playwright/test";
import {
  trackSocketUrls,
  createRoomViaUi,
  joinViaUi,
  inLobby,
  clickUntilSettled,
  stateFrames,
  errorFrames,
  roundResultFrames,
  startAtFrames,
  type CapturedFrame,
} from "./w4-helpers";

// The Worker's ws origin — the SAME build-time variable the app's CSP
// inlines. The W5 specs reuse the W4 worker-free build + a targeted
// worker-enabled run (export NEXT_PUBLIC_WORKER_ORIGIN before the suite).
const WORKER = (process.env.NEXT_PUBLIC_WORKER_ORIGIN ?? "").trim();
export const W5_ENABLED = WORKER !== "";

/** A captured socket frame: the socket's URL + the parsed wire object. */
export type { CapturedFrame };

/** Re-export the W4 frame accessors the W5 specs read (`state`, `round_result`,
 *  `start_at`, `error`). The W5 specs' own `state` read is `matchSeries`
 *  below; `roundResultFrames` / `startAtFrames` / `errorFrames` come from w4. */
export { stateFrames, roundResultFrames, startAtFrames, errorFrames };

// ---------------------------------------------------------------------------
// Frame accessors — the W5 match/terminal frames, read off the tracker.
// ---------------------------------------------------------------------------

/** The tracker's captured `match_result` frames, in order. */
export function matchResultFrames(
  track: { frames: CapturedFrame[] },
  url: string,
): {
  matchId: string;
  format: "BO3" | "BO5";
  winner: "p1" | "p2" | null;
  endReason: string;
  player1Wins: number;
  player2Wins: number;
  rounds: unknown[];
}[] {
  return track.frames
    .filter((f) => f.url === url && f.frame.type === "match_result")
    .map((f) => f.frame as never);
}

/** The tracker's captured `audio_verify_error` frames (the P1-1 R31
 *  verify-step failure; the room STAYS in PICKING for the same round). */
export function audioVerifyErrorFrames(
  track: { frames: CapturedFrame[] },
  url: string,
): { uploadId: string; code: string; message: string }[] {
  return track.frames
    .filter((f) => f.url === url && f.frame.type === "audio_verify_error")
    .map((f) => f.frame as never);
}

/** The tracker's captured `download_url` frames (the opponent's fresh signed
 *  download URL for the CURRENT selection). */
export function downloadUrlFrames(
  track: { frames: CapturedFrame[] },
  url: string,
): { requestId: string; selectionId: string; signedUrl: string; expiresAtMs: number }[] {
  return track.frames
    .filter((f) => f.url === url && f.frame.type === "download_url")
    .map((f) => f.frame as never);
}

/** The tracker's captured `upload_intent` frames (the DO-minted signed-URL
 *  intent for an `upload`-source pick). */
export function uploadIntentFrames(
  track: { frames: CapturedFrame[] },
  url: string,
): { uploadId: string; objectKey: string; signedUrl?: string; exists?: boolean; uploadUrlKind?: string }[] {
  return track.frames
    .filter((f) => f.url === url && f.frame.type === "upload_intent")
    .map((f) => f.frame as never);
}

/** The tracker's captured `restore` frames (the W5 T14 source-aware
 *  re-anchor checkpoint — the RESUME path only; a first join sends no
 *  `restore`). */
export function restoreFrames(
  track: { frames: CapturedFrame[] },
  url: string,
): {
  playerId: string;
  audioSource: "pool" | "upload" | null;
  poolAudioKey: string | null;
  audioIntentStatus: string | null;
  pendingUpload: { uploadId: string; audioContentHash: string | null } | null;
  checkpoint: { roundId: string | null; entries: { noteId: number; kind: string; state: "live" | "settled"; grade: string | null }[] } | null;
}[] {
  return track.frames
    .filter((f) => f.url === url && f.frame.type === "restore")
    .map((f) => f.frame as never);
}

// ---------------------------------------------------------------------------
// The two-context room (W5 shape) — create + join, STOP at the lobby.
// ---------------------------------------------------------------------------

export interface W5TwoContextRoom {
  ctxA: BrowserContext;
  ctxB: BrowserContext;
  pageA: Page;
  pageB: Page;
  trackA: ReturnType<typeof trackSocketUrls>;
  trackB: ReturnType<typeof trackSocketUrls>;
  /** The room code the two contexts share. */
  code: string;
  /** The room's socket URL (the one real socket both contexts open). */
  urlA: string;
  /** Close both contexts (test teardown). */
  dispose(): Promise<void>;
}

/** Create a room in context A, join it from context B, and STOP at the lobby
 *  (no pick, no Ready) — the room stays in `LOBBY`. The W5 match specs drive
 *  the series from here: `set_match_settings` (the host's format write), the
 *  `pick` frames, and the dual `client_ready`. */
export async function w5TwoContextLobby(browser: Browser): Promise<W5TwoContextRoom> {
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const trackA = trackSocketUrls(ctxA);
  const trackB = trackSocketUrls(ctxB);
  const pageA = await ctxA.newPage();
  const pageB = await ctxB.newPage();

  const code = await createRoomViaUi(pageA);
  const urlA = `${WORKER.replace(/^http/, "ws")}/room/${code}/ws`;

  await expect.poll(() => inLobby(pageA), { timeout: 60_000 }).toBe(true);
  await joinViaUi(pageB, code);
  await expect.poll(() => inLobby(pageB), { timeout: 60_000 }).toBe(true);

  return {
    ctxA,
    ctxB,
    pageA,
    pageB,
    trackA,
    trackB,
    code,
    urlA,
    dispose: async () => {
      await ctxA.close();
      await ctxB.close();
    },
  };
}

// ---------------------------------------------------------------------------
// The DO's own match-series state, read off the tracker's `state` frames.
// ---------------------------------------------------------------------------

/** The latest `state` snapshot's match-series fields (format / pickerSlot /
 *  pickDeadlineMs / the win counters / the matchId / the phase). `null` when
 *  no `state` frame has carried a `room` object yet. */
export function matchSeries(
  track: { frames: CapturedFrame[] },
  url: string,
): {
  phase: string;
  format: "BO3" | "BO5";
  pickerSlot: 1 | 2 | null;
  pickDeadlineMs: number | null;
  player1Wins: number;
  player2Wins: number;
  matchId: string | null;
  selectionId: string | null;
} | null {
  const frames = stateFrames(track, url);
  if (frames.length === 0) return null;
  const snap = frames[frames.length - 1]!.snapshot as { room?: Record<string, unknown> };
  const room = snap.room;
  if (room === undefined || room === null) return null;
  return {
    phase: String(room.phase ?? ""),
    format: (room.format as "BO3" | "BO5") ?? "BO3",
    pickerSlot: (room.pickerSlot as 1 | 2 | null) ?? null,
    pickDeadlineMs: (room.pickDeadlineMs as number | null) ?? null,
    player1Wins: Number(room.player1Wins ?? 0),
    player2Wins: Number(room.player2Wins ?? 0),
    matchId: (room.matchId as string | null) ?? null,
    selectionId: (room.selectionId as string | null) ?? null,
  };
}

/** Playwright's `expect.any(...)` / `expect.not.stringMatching(...)` are
 *  AsymmetricMatchers — they only match inside `expect(x).toBe(y)` / `toEqual`,
 *  never under a hand-rolled `===`. The matcher exposes `asymmetricMatch`; this
 *  helper routes it so `waitMatchSeries` can accept BOTH exact values and
 *  asymmetric matchers (`pickDeadlineMs: expect.any(Number)`). */
const matches = (actual: unknown, want: unknown): boolean =>
  want !== null && typeof want === "object" && "asymmetricMatch" in want
    ? (want as { asymmetricMatch(x: unknown): boolean }).asymmetricMatch(actual)
    : actual === want;

/** Wait (poll) until the DO's own `state` carries the match series the brief
 *  names — `phase` + `format` + `pickerSlot` + the win counters. The wire is
 *  the source of truth, not the DOM (the readout is the app's; the frame is
 *  the DO's). `want` is a partial matcher: any field whose value is
 *  `undefined` is skipped; every present field must equal the snapshot's
 *  (exact `===` OR a Playwright AsymmetricMatcher via `asymmetricMatch`). */
export async function waitMatchSeries(
  track: { frames: CapturedFrame[] },
  url: string,
  want: Partial<Record<keyof NonNullable<ReturnType<typeof matchSeries>>, unknown>>,
  timeout = 60_000,
): Promise<void> {
  await expect
    .poll(
      () => {
        const s = matchSeries(track, url);
        if (s === null) return false;
        return Object.entries(want).every(
          ([k, v]) => v === undefined || matches(s[k as keyof typeof s], v),
        );
      },
      { timeout, message: `the DO's state never carried ${JSON.stringify(want)}` },
    )
    .toBe(true);
}

/** The `pick` frame the app's own PickPanel emits for a POOL pick
 *  (`audioSource: "pool"` + `poolAudioKey` + `beatmapSource: "pool"` +
 *  `poolBeatmapKey`). The picker clicks this through the app's UI; the DO
 *  resolves the untrusted input into the canonical Selection. */
export const POOL_PICK_SHORT = {
  type: "pick" as const,
  audioSource: "pool" as const,
  poolAudioKey: "short" as const,
  beatmapSource: "pool" as const,
  poolBeatmapKey: "short" as const,
};

/** The room's socket URL for a context (the room's own single socket). */
export function roomSocketUrl(code: string): string {
  return `${WORKER.replace(/^http/, "ws")}/room/${code}/ws`;
}

/** A captured `state` frame's raw snapshot (for the specs that need to read
 *  a field `matchSeries` does not re-serve). */
export function lastStateSnapshot(
  track: { frames: CapturedFrame[] },
  url: string,
): Record<string, unknown> | null {
  const frames = stateFrames(track, url);
  return frames.length > 0 ? frames[frames.length - 1]!.snapshot : null;
}

// ---------------------------------------------------------------------------
// The W5 audio fixtures — the bundled pool's own CC0 bytes.
// ---------------------------------------------------------------------------

/** The committed pool audio + chart fixtures (the SAME pair the import page
 *  tests use). `apps/web/public/songs/` — `short.webm` + `short.osu`. */
export function audioFixtureBytes(name: "short" | "medium"): Buffer {
  const pub = join(__dirname, "..", "apps", "web", "public", "songs");
  return readFileSync(join(pub, `${name}.webm`));
}

/** A deliberately-TAMPERED copy of the pool audio (one flipped byte, the
 *  brief's "one flipped byte"): the DO's verify step's `bytes_verified` gate
 *  rejects it (the room STAYS in PICKING for the same round). */
export function tamperedAudioBytes(name: "short" | "medium"): Buffer {
  const buf = audioFixtureBytes(name);
  const out = Buffer.from(buf);
  // Flip the LAST byte (the WebM tail — the audio payload's final byte, a
  // byte the DO's sha256 sees but the decode never depends on for the
  // pool path; the verify gate's hash mismatch is the rejection).
  out[out.length - 1] = (out[out.length - 1] ?? 0) ^ 0xff;
  return out;
}

/** A MIME-SPoofed / oversized file (the brief's reject case): a text
 *  payload with an audio `name`/`type` — the DO's verify step rejects it
 *  before PREPARING (the room never enters PREPARING). */
export function mimeSpoofedAudioBytes(): Buffer {
  return Buffer.from("this is not an audio file, it is plain text");
}

// re-export for the specs that need the W4 round-input constants
export {
  HOLD_KEY,
  HOLD_TAIL_MS,
  FIRST_TAP_KEY,
} from "./w4-helpers";

// `clickUntilSettled` re-export (the pick-click retry the match specs use).
export { clickUntilSettled };

// ---------------------------------------------------------------------------
// The DO's own protocol seam: the /room store's `send` seam
// (`window.__roomStore`), gated on NEXT_PUBLIC_E2E. The spec reads the store
// through the page and sends the DO's own protocol frames (`set_match_settings`).
// The connection's `send` is the app's own transport — the DO's own wire,
// observed by the tracker (no `page.evaluate` injects a JUDGEMENT frame).
// ---------------------------------------------------------------------------

/** Wait for the /room store's socket to be live AND joined (the DO has
 *  acknowledged this socket's `join` and the room's state frame has landed).
 *
 *  `window.__roomStore` is the `useRoom` WRAPPER (a plain object, not the
 *  `RoomConnection`) — it re-serves the snapshot's fields (`phase`, `revision`,
 *  `players`, …) but exposes NO `ws`, NO `getSnapshot`, and NO `send`. Fix
 *  round 2: polling `store.ws.readyState` read `undefined` forever, so the
 *  60 s wait never resolved and every room-dependent FLOOR row died here.
 *
 *  `revision > 0` + `players.length > 0` is the authoritative signal: the
 *  wrapper's `revision` is `snapshot.revision`, bumped by the DO's own
 *  `state` broadcast, and the wrapper's `players[]` is non-empty only after
 *  the DO's `state_self` for THIS socket landed — the socket is open and the
 *  join is committed. `RoomConnection.send()` silently drops a frame if
 *  `ws.readyState !== 1` ("messages written before the socket is open are
 *  dropped"), so `sendViaStore` must only fire after this gate. */
export async function waitRoomSocketOpen(page: Page, timeout = 60_000): Promise<void> {
  await page.waitForFunction(
    () => {
      const w = window as unknown as {
        __roomStore?: {
          revision?: number;
          players?: unknown[];
          getSnapshot?: () => { revision?: number; players?: unknown[] } | null;
        };
      };
      const s = w.__roomStore;
      if (!s) return false;
      // /play exposes the raw RoomConnection (has getSnapshot()); /room exposes
      // the useRoom wrapper (has .revision / .players directly). Both work.
      if (typeof s.getSnapshot === "function") {
        const snap = s.getSnapshot();
        return !!snap && (snap.revision ?? 0) > 0 && (snap.players?.length ?? 0) > 0;
      }
      return (s.revision ?? 0) > 0 && (s.players?.length ?? 0) > 0;
    },
    undefined,
    { timeout, polling: 100 },
  );
}

/** Send a frame through the /room store's own seam (`window.__roomStore`, the
 *  `useRoom` wrapper). The /room page exposes the wrapper (gated on
 *  NEXT_PUBLIC_E2E); the specs use it to drive the DO's own protocol frames.
 *  The wrapper re-serves the snapshot's fields but has NO raw `send`, so each
 *  frame kind goes through its typed seam. This helper dispatches the one the
 *  W5 specs need, the host's `set_match_settings` (P1-1 R8 / P1-7 R8,
 *  host-only on the DO), through the wrapper's `setMatchSettings` (which
 *  writes the same wire frame the connection's own sender does). A future
 *  frame kind gets its own branch.
 *
 *  Fix round 2: the wrapper has NO `send`, so the old
 *  `if (store?.send) store.send(f)` was a silent no-op — the frame never
 *  reached the wire, the room never left LOBBY, and `waitMatchSeries` timed
 *  out on "PICKING never observed". The missing seam now throws loudly. */
export async function sendViaStore(page: Page, frame: Record<string, unknown>): Promise<void> {
  await waitRoomSocketOpen(page);
  await page.evaluate((f) => {
    const w = window as unknown as {
      __roomStore?: {
        setMatchSettings?: (a: { poolId?: string; format?: string }) => void;
        audioAcked?: (a: { uploadId: string; claimedSha256: string; metadata: { durationMs: number; codec: string; sampleRate: number; channels: number } }) => void;
        visibility?: (episodeId: string, roundId: string, hidden: boolean) => void;
      };
    };
    const store = w.__roomStore;
    if (!store) throw new Error("__roomStore missing");
    if (f.type === "set_match_settings") {
      if (!store.setMatchSettings) throw new Error("__roomStore.setMatchSettings missing");
      store.setMatchSettings({
        ...(typeof f.poolId === "string" ? { poolId: f.poolId } : {}),
        ...(typeof f.format === "string" ? { format: f.format } : {}),
      });
      return;
    }
    if (f.type === "audio_acked") {
      if (typeof store.audioAcked !== "function") throw new Error("__roomStore.audioAcked missing");
      store.audioAcked({
        uploadId: String(f.uploadId),
        claimedSha256: String(f.claimedSha256),
        metadata: f.metadata as { durationMs: number; codec: string; sampleRate: number; channels: number },
      });
      return;
    }
    if (f.type === "visibility") {
      if (typeof store.visibility !== "function") throw new Error("__roomStore.visibility missing");
      store.visibility(String(f.episodeId), String(f.roundId), Boolean(f.hidden));
      return;
    }
    throw new Error(`sendViaStore: unsupported frame type ${String(f.type)}`);
  }, JSON.parse(JSON.stringify(frame)));
}

/** Send a raw DO protocol frame through the /room store's own seam
 *  (`window.__roomStore`). The wrapper has no raw `send`; each frame kind goes
 *  through its typed seam. `visibility` (W5 T13) is the cross-player telemetry
 *  frame the /play page sends from its own visibilitychange handler — no input
 *  tool can express it, so the spec drives it through the store's own seam.
 *  The frame is the DO's own protocol, observed by the tracker (no
 *  `page.evaluate` synthesizes a JUDGEMENT frame). */
export async function sendViaConnection(page: Page, frame: Record<string, unknown>): Promise<void> {
  await waitRoomSocketOpen(page);
  await page.evaluate((f) => {
    const w = window as unknown as {
      __roomStore?: {
        visibility?: (episodeId: string, roundId: string, hidden: boolean) => void;
      };
    };
    const store = w.__roomStore;
    if (!store) throw new Error("__roomStore missing");
    if (f.type === "visibility") {
      if (typeof store.visibility !== "function") throw new Error("__roomStore.visibility missing");
      store.visibility(String(f.episodeId), String(f.roundId), Boolean(f.hidden));
      return;
    }
    throw new Error(`sendViaConnection: unsupported frame type ${String(f.type)}`);
  }, JSON.parse(JSON.stringify(frame)));
}

/** Wait for the room to transition from SYNC_START → PLAYING (the DO's
 *  `round_attempt_id` is populated and the audio clock is running on both
 *  clients). The w5-reconnect / w5-visibility specs must call this BEFORE
 *  reloading, dropping sockets, or hiding tabs — the 30 s disconnect forfeit
 *  (`armDisconnectForfeit`) checks `round_attempt_id !== null` and silently
 *  no-ops otherwise. */
export async function waitForPlayingPhase(
  pageA: Page,
  pageB: Page,
  trackA: { frames: CapturedFrame[] },
  urlA: string,
): Promise<void> {
  // 1. Both /room pages have navigated to /play?room=<code>.
  await expect.poll(
    async () => (await pageA.url()) === pageB.url() && /\/play\?room=/.test(await pageA.url()),
    { timeout: 60_000, message: "leave-lobby nav did not fire on both sides" },
  ).toBe(true);

  // 2. Click the audio gate on both pages if it's still showing (a hard reload
  //    in Chromium resets the user-gesture activation, re-mounting the gate).
  for (const p of [pageA, pageB]) {
    const gate = p.getByTestId("room-audio-gate");
    if ((await gate.count()) > 0) {
      await gate.click().catch(() => {});
    }
  }

  // 3. The DO's `state` carries phase === "PLAYING" (round_attempt_id populated).
  await expect.poll(
    () => matchSeries(trackA, urlA)?.phase === "PLAYING",
    { timeout: 60_000, message: "room never transitioned from SYNC_START to PLAYING" },
  ).toBe(true);
}

/** Click the pool picker's `short` button through the room page's PickPanel,
 *  retrying until `room-ready` is enabled (the DO's `pick` frame lands + the
 *  room moves to PREPARING). The pool button fires `onPick` directly — no
 *  separate confirm step. */
export async function pickShort(page: Page, track: { frames: CapturedFrame[] }, url: string): Promise<void> {
  await page.getByTestId("pick-tab-pool").click({ timeout: 5_000 }).catch(() => {});
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    await page.getByTestId("pick-pool-short").click({ timeout: 2_000 }).catch(() => {});
    if (await page.getByTestId("room-ready").isEnabled().catch(() => false)) {
      return;
    }
    await page.waitForTimeout(150);
  }
  await page.getByTestId("pick-pool-short").click();
}
