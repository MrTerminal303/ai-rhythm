// W4 T16 — the round and clock e2e specs' two-context room harness.
//
// Two real browser contexts are two players: one creates the room through the
// app's own /room form, the other joins it through the join form. The host
// picks the `short` pool and both click Ready — the Ready click is the
// PRIMARY audio-unlock gesture (it creates + resumes the AudioContext and
// decodes the pool's /songs/short.webm in flight, hands the pair to /play
// in memory, and sends `client_ready`). When BOTH have readied, the DO
// activates the round (phase → SYNC_START, `start_at` lands) and the /room
// leave-lobby nav routes each page to /play?room=<code> (W4 T17).
//
// Observation is by the sockets' own frames (Playwright's `framereceived`),
// never by reaching into the connection object: what the WIRE carried is
// what these specs assert on.

import {
  Browser,
  BrowserContext,
  Page,
  expect,
  test,
} from "@playwright/test";

// The Worker's ws origin — the SAME build-time variable the app's CSP
// inlines (w4-transport's rule: the shared build stays worker-free).
const WORKER = (process.env.NEXT_PUBLIC_WORKER_ORIGIN ?? "").trim();
const WS_ORIGIN = WORKER.replace(/^http/, "ws");
export const ENABLED = WORKER !== "";

/** The cases a missing Worker would NOT have run — printed verbatim on a skip. */
export const SKIPPED_CASES = [
  "two contexts join one room; host picks short; both Ready → the round activates and /room → /play?room=",
  "a HOLD: real keydown … 1000 ms … keyup; the DO grades head AND tail; the opponent highway shows the opp_judge flashes",
  "state carries BOTH scores; the tapping side's server-authoritative score increases, the other stays 0",
  "AUDIO: both clients start /songs/short.webm — the decoded buffer's duration is ~30 s AND the audio clock advances on both",
  "8 ping rounds per client: serverClockOffset converges within one RTT; start_at lands both clients within 100 ms of each other",
];

if (!ENABLED) {
  process.stderr.write(
    [
      "",
      "── w4 helpers SKIPPED ─────────────────────────────────────────────────",
      "  Reason: NEXT_PUBLIC_WORKER_ORIGIN is not set. These specs need a running",
      "  `wrangler dev` Worker and that origin inlined into the app build. Start it",
      "  and export the origin (see the W4 T15 report for the exact commands).",
      "  Cases NOT executed:",
      ...SKIPPED_CASES.map((c) => `    ✗ ${c}`),
      "  This skip is NOT a pass.",
      "",
    ].join("\n"),
  );
}

/** A captured socket frame: the socket's URL + the parsed wire object. */
export interface CapturedFrame {
  url: string;
  frame: Record<string, unknown>;
}

/**
 * Track a context's ws open/close events AND the frames each socket
 * RECEIVED, by socket URL. Frame-level observation is what makes the
 * DO's own verdicts (judge_ack / opp_judge / state / pong / start_at)
 * assertable — a closed socket receives no frames, so a frame is proof
 * of liveness too.
 */
export function trackSocketUrls(context: BrowserContext) {
  const open: string[] = [];
  const closed: string[] = [];
  const frames: CapturedFrame[] = [];
  context.on("page", (p) => {
    p.on("websocket", (ws) => {
      const url = ws.url();
      open.push(url);
      ws.on("close", () => {
        closed.push(url);
      });
      ws.on("framereceived", (ev) => {
        if (typeof ev.payload !== "string") return;
        try {
          frames.push({ url, frame: JSON.parse(ev.payload) as Record<string, unknown> });
        } catch {
          /* not a JSON frame — nothing to assert against */
        }
      });
    });
  });
  return { open, closed, frames };
}

/** Attempt a UI action against a just-loaded Next page until the app reacts.
 * React handlers attach AFTER first paint; a click in that window is
 * swallowed. Retry until `settled()` reports the app has answered.
 * Default 60 s: on weak / software-WebGL machines the first paint can
 * exceed 30 s, which made the room-code poll time out (W4 flake fix).
 *
 * W4 T16 flake-fix r4: the click is best-effort — a rejected click (the
 * button disabled mid-POST, a navigation mid-gesture, or the element
 * detached) must NOT abort the poll. Only a `settled()` failure is the
 * real timeout condition. */
export async function clickUntilSettled(
  page: Page,
  click: () => Promise<void>,
  settled: () => Promise<boolean>,
  timeout = 60_000,
): Promise<void> {
  await expect
    .poll(
      async () => {
        if (await settled()) return true;
        try {
          await click();
        } catch {
          // best-effort: a rejected click must not abort the poll (r4)
        }
        await page.waitForTimeout(500);
        return settled();
      },
      { timeout },
    )
    .toBe(true);
}

/** Wait for the room screen's hydration marker (client handlers attached).
 * The marker is rendered by React after hydration — a bare `DOMContentLoaded`
 * is not enough (handlers may not be attached yet). Gated behind
 * NEXT_PUBLIC_E2E so production renders nothing. */
export async function roomHydrated(page: Page): Promise<void> {
  await page.getByTestId("room-hydrated").waitFor({ state: "attached", timeout: 60_000 });
}

/** Create a room through the APP's own /room form.
 * W4 T16 Stage 1B: one-shot — wait for hydration, register the response
 * watcher BEFORE clicking, click exactly once, assert 201 and visible code.
 * No retry-click loop: re-clicking a disabled button (POST in flight) is a
 * no-op that masks the real failure. */
export async function createRoomViaUi(page: Page): Promise<string> {
  await page.goto("/room");
  await roomHydrated(page);
  const codeEl = page.getByTestId("room-code");
  const errEl = page.getByTestId("room-create-error");
  const createBtn = page.getByTestId("room-create");
  await expect(createBtn).toBeEnabled({ timeout: 10_000 });
  const resPromise = page.waitForResponse(
    (res) => res.url().includes("/room") && res.request().method() === "POST",
    { timeout: 30_000 },
  );
  await createBtn.click();
  const res = await resPromise;
  expect(
    res.status(),
    `POST /room returned ${res.status()}: ${await res.text().catch(() => "")}`,
  ).toBe(201);
  await expect(codeEl).toBeVisible({ timeout: 30_000 });
  await expect(errEl).toHaveCount(0);
  const code = (await codeEl.innerText()).trim();
  if (code.length === 0) throw new Error("the create flow displayed no room code");
  return code;
}

/** Join `code` from a fresh page. One-shot: fill once, click once, wait for
 * the lobby or the visible join error. */
export async function joinViaUi(page: Page, code: string): Promise<void> {
  await page.goto("/room");
  await roomHydrated(page);
  const input = page.getByTestId("room-join-input");
  const joinErr = page.getByTestId("room-join-error");
  await input.fill(code);
  await page.getByTestId("room-join").click();
  await expect
    .poll(
      async () =>
        (await page.getByTestId("room-slot").count()) > 0 ||
        (await joinErr.isVisible().catch(() => false)),
      { timeout: 30_000 },
    )
    .toBe(true);
  if (await joinErr.isVisible().catch(() => false)) {
    throw new Error(`join error: ${await joinErr.innerText()}`);
  }
}

/** True when the page has rendered the lobby (a slot panel is visible). */
export function inLobby(page: Page): Promise<boolean> {
  return page.getByTestId("room-slot").count().then((n) => n > 0);
}

export interface TwoContextRoom {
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
  /** Browser-side console errors captured on both pages. */
  consoleErrors: { A: string[]; B: string[] };
  /** Close both contexts (test teardown). */
  dispose(): Promise<void>;
}

/**
 * Create a room in context A, join it from context B, and STOP at the
 * lobby (no pool pick, no Ready) — the room stays in `LOBBY` and its
 * phase guard owns the verdicts. Used by the tamper spec's wrong-phase
 * case.
 */
export async function twoContextLobby(browser: Browser): Promise<TwoContextRoom> {
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const trackA = trackSocketUrls(ctxA);
  const trackB = trackSocketUrls(ctxB);
  const pageA = await ctxA.newPage();
  const pageB = await ctxB.newPage();

  const code = await createRoomViaUi(pageA);
  const urlA = `${WS_ORIGIN}/room/${code}/ws`;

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
    consoleErrors: { A: [], B: [] },
    dispose: async () => {
      await ctxA.close();
      await ctxB.close();
    },
  };
}

/**
 * Create a room in context A, join it from context B, host picks the
 * `short` pool, and click Ready on BOTH sides. When `room.round` becomes
 * non-null (the round activated) BOTH /room pages navigate to
 * /play?room=<code> (W4 T17's leave-lobby nav). The helper returns once
 * both pages are on /play — the audio handoff (the Ready click's in-flight
 * decode) is what lets /play start the song at the shared `start_at`.
 */
export async function twoContextShortRound(browser: Browser): Promise<TwoContextRoom> {
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  // Wire the trackers BEFORE any page exists (the context-level listener
  // only sees pages created after it is attached).
  const trackA = trackSocketUrls(ctxA);
  const trackB = trackSocketUrls(ctxB);
  const pageA = await ctxA.newPage();
  const pageB = await ctxB.newPage();

  const consoleA: string[] = [];
  pageA.on("console", (msg) => {
    if (msg.type() === "error" || msg.type() === "info")
      consoleA.push(`[${msg.type()}] ${msg.text()}`);
  });
  const consoleB: string[] = [];
  pageB.on("console", (msg) => {
    if (msg.type() === "error" || msg.type() === "info")
      consoleB.push(`[${msg.type()}] ${msg.text()}`);
  });

  const code = await createRoomViaUi(pageA);
  const urlA = `${WS_ORIGIN}/room/${code}/ws`;

  // A is the host → in-lobby once `state_self` lands (both slot panels render).
  await expect.poll(() => inLobby(pageA), { timeout: 60_000 }).toBe(true);

  // B joins the same code through the form.
  await joinViaUi(pageB, code);
  await expect.poll(() => inLobby(pageB), { timeout: 60_000 }).toBe(true);

  // Host picks the `short` pool (the 30 s chart both clients will play).
  // The `clickUntilSettled` retry is on the pick CLICK only (the host's
  // `set_settings` is idempotent); the settled signal is the Ready
  // button enabling.
  await clickUntilSettled(
    pageA,
    () => pageA.getByTestId("room-pool-short").click(),
    async () => (await pageA.getByTestId("room-ready").isEnabled()),
  );
  // WAIT for the pick to land on BOTH views before either side clicks
  // Ready: B's `onReady` reads `room.selectedPoolId` from B's OWN
  // snapshot, and if B's `state` receipt of the pick has not rendered
  // yet, the click silently drops the `client_ready` (a null poolId
  // guard in the handler) and B can never ready. The wire truth is the
  // DO's own `state` broadcast — poll B's socket frames for a
  // `state` carrying the picked pool, not B's DOM (the readout is the
  // app's, but the frame is the source).
  await expect
    .poll(
      async () =>
        stateFrames(trackB, urlA).some((f) => {
          const snap = f.snapshot as { room?: { selectedPoolId?: string } };
          return snap?.room?.selectedPoolId === "short";
        }),
      { timeout: 600_000, message: "B's state frames never carried selectedPoolId=short" },
    )
    .toBe(true);

  // BOTH sides click Ready IN PARALLEL: the DO commits each `client_ready`
  // independently and activates the round on the SECOND commit. A Ready
  // click that lands before the other side's commit just commits this
  // side's ready row (the "others not ready" branch) and re-broadcasts
  // `state` — it is idempotent, so retrying the click every poll tick
  // until the leave-lobby nav fires is safe and is the honest wait.
  //
  // B's Join form was completed ONCE by `joinViaUi` above and is never
  // re-fired: re-joining is what steals the slot.
  const onPlay = (p: Page): boolean => /\/play\?room=/.test(p.url());

  /** True when the page's OWN view shows `slot` ready — the DOM's
   *  `room-slot` readiness readout (the lobby re-renders from the same
   *  `state` broadcast the socket receives).
   *
   * The slot panel (two `data-testid="room-slot"` sections, fixed DOM
   * order via the `room-slot-N-name` spans) renders exactly one of three
   * readouts under the slot label: `ready` / `not ready` / `empty` (the
   * app's own wire truth: `room.players[].ready`). The read is EXACT
   * against an anchored node — a substring match on the panel text is
   * the bug this replace: "not ready" contains "ready". */
  const slotReadyDom = async (p: Page, slot: 1 | 2): Promise<boolean> => {
    try {
      const name = p.getByTestId(`room-slot-${slot}-name`);
      if ((await name.count()) === 0) return false;
      // The readout span is the name span's next sibling.
      const readout = await name.locator("xpath=following-sibling::*[1]").first().innerText();
      return readout.trim() === "ready";
    } catch {
      return false; // mid-navigation / not in lobby — treat as not ready
    }
  };

  /**
   * Click Ready and wait until THIS page's own view shows `slot` ready
   * (the `state` receipt of this page's `client_ready`) — or the leave-
   * lobby nav fired (the round already activated, so both pages are on
   * /play?room= and the lobby readout no longer exists).
   *
   * The Ready click is retried on every poll until the DOM shows the
   * commit: the lobby re-renders on every `state` broadcast, and a click
   * swallowed in that re-render window would otherwise go un-sent and
   * the poll would time out (the earlier `clickSent` guard made exactly
   * that failure mode: B's one swallowed click, 60 s of waiting, and
   * the round already half-activated on A's side). Retrying the click
   * is safe — `client_ready` for the same selection re-commits the same
   * row (idempotent server-side), and the settle condition is the DOM's
   * own readout, so a re-click after the commit lands is a visual no-op.
   *
   * B's Join form was completed ONCE by `joinViaUi` above and is never
   * re-fired here: re-joining is what steals the slot / stalls the
   * room, while Ready is the only frame this phase may re-send.
   */
  const readyLog: string[] = [];

  /**
   * The controller-diagnosed probe (T16 REDO): before each Ready click,
   * read the page's OWN view of the room snapshot (the `useRoom` store's
   * `selectedPoolId`, the exact value the `onReady` guard tests) and log
   * it next to the DOM readout. This attributes a silent drop: if the
   * log shows `poolId=null` at click time, the defect is the store
   * projection (app code, NEEDS_CONTEXT); if `poolId=short` but the
   * click still never produces a `client_ready` on the wire, the
   * defect is the `poolSlot()` guard or the decode path (also app code).
   *
   * The page exposes `window.__roomStore` (gated on NEXT_PUBLIC_E2E) which
   * is the `useRoom` hook's memoized result — it carries `selectedPoolId`
   * directly as a data field (spread from the snapshot). No `getSnapshot()`
   * call needed.
   */
  const probePoolId = (p: Page): Promise<string> =>
    p
      .evaluate(() => {
        const w = window as unknown as {
          __roomStore?: { selectedPoolId?: string | null };
        };
        const snap = w.__roomStore;
        if (snap === undefined) return "no-store";
        const v = snap.selectedPoolId;
        return v === null ? "null" : v ?? "undefined";
      })
      .catch(() => "probe-failed");

  const clickReadyUntilSlotReady = async (
    p: Page,
    slot: 1 | 2,
    timeout = 180_000,
  ): Promise<void> => {
    let lastText = "";
    let lastPoolId = "";
    let inFlight = false; // one decode/commit at a time per page
    await expect
      .poll(
        async () => {
          // A fresh tick: drop the gate so this tick's click is the ONLY
          // decode/commit in flight. Gating at the top of the tick means
          // the PREVIOUS tick's decode (up to ~2 s) has been running
          // during this 500 ms wait, and at most one decode overlaps
          // the next.
          inFlight = false;
          if (onPlay(p)) return true; // the round already activated — the leave-lobby nav fired
          const domReady = await slotReadyDom(p, slot);
          if (domReady) return true;
          const ready = p.getByTestId("room-ready");
          const rc = await ready.count().catch(() => 0);
          if (rc > 0) {
            const poolId = await probePoolId(p);
            const panels = await p
              .getByTestId("room-slot")
              .allInnerTexts()
              .catch(() => []);
            const text = panels.join(" / ");
            if (text !== lastText || poolId !== lastPoolId) {
              lastText = text;
              lastPoolId = poolId;
              readyLog.push(
                "slot" + slot + " poolId=" + poolId + " dom=[" + text + "] pages=" + (onPlay(p) ? "onPlay" : "lobby"),
              );
            }
            // The Ready click starts the page's in-flight audio DECODE
            // (fetch + decodeAudioData, up to ~2 s), and the handler
            // SILENTLY RETURNS without sending `client_ready` on the
            // decode-failed path — the commit can be a silent drop: the
            // DOM still says `not ready` and the lobby page has no
            // error surface to read. Two overlapping decodes are bad
            // (two unlocked contexts), so the retry is gated by
            // `inFlight`: one click per poll tick.
            if (await ready.isEnabled().catch(() => false)) {
              inFlight = true;
              await ready.click().catch(() => {});
            }
          }
          await p.waitForTimeout(500);
          return slotReadyDom(p, slot) || onPlay(p);
        },
        { timeout },
      )
      .toBe(true);
  };

  /** The DO's `client_ready` commit for `slot`, read off the tracker's
   * own socket `state` frames (the wire truth): each `state` carries
   * every slot's `ready` flag. */
  const wireSlotReady = (
    track: ReturnType<typeof trackSocketUrls>,
    url: string,
    slot: 1 | 2,
  ): boolean => {
    const slotName = slot === 1 ? "p1" : "p2";
    const frames = stateFrames(track, url);
    for (let i = frames.length - 1; i >= 0; i--) {
      const snap = frames[i]!.snapshot as { players?: { slot: string; ready: boolean }[] };
      const mine = snap?.players?.find((x) => x.slot === slotName);
      if (mine !== undefined) return mine.ready;
    }
    return false;
  };

  /** True when the DO's own `state` shows BOTH slots ready — the
   * activation commit (phase SYNC_START, `start_at` armed). */
  const wireBothReady = (
    track: ReturnType<typeof trackSocketUrls>,
    url: string,
  ): boolean =>
    wireSlotReady(track, url, 1) && wireSlotReady(track, url, 2);

  const diagLog: string[] = [];
  let lastLine = "";
  try {
    // Phase 1: BOTH sides click Ready in parallel. The DO commits each
    // `client_ready` independently; the round activates on the SECOND
    // commit and the /room leave-lobby effect routes both pages to
    // /play?room=<code> (W4 T17). Each side's settled signal is the
    // LEAVE-LOBBY NAV plus the WIRE (the DO's own `state` with BOTH
    // slots ready): on a slow machine the audio decode can fail so
    // often that one side's commit silently drops, and its DOM readout
    // never shows "ready" — but the round's activation on the wire is
    // the real gate, so waiting on it (plus the nav) is the honest
    // terminal state. A side that already settled by nav returns early.
    // W4 T16 Stage 1B (fix r2): one Ready click per page. The old
    // per-tick retry re-fired the click while the page's decode was
    // in flight — `onReady` in room/page.tsx has no re-entry guard,
    // so overlapping decodes produced double AudioContexts and silent
    // commit drops. The wire `client_ready` commit (or the leave-lobby
    // nav) is the honest terminal signal; the click is issued exactly
    // once, after the page's own view is ready.
    // W4 T16 Stage 1B (fix r3): one Ready click per page — the old
  // per-tick retry re-fired the Ready click while the app's decode handler
  // was still pending, producing overlapping AudioContexts and silent
  // commit drops. One click is sufficient; the wire `client_ready`
  // commit and the leave-lobby nav are the honest terminal signals.
  const readyClicked = [false, false];

  const settle = async (page: Page, slot: 1 | 2, track: ReturnType<typeof trackSocketUrls>): Promise<boolean> => {
      if (onPlay(page)) return true;
      if (wireBothReady(track, urlA)) {
        // activation fired on the wire — wait one tick for the nav
        await page.waitForTimeout(300);
        if (onPlay(page)) return true;
      }
      const ready = page.getByTestId("room-ready");
      const rc = await ready.count().catch(() => 0);
      if (rc > 0 && (await ready.isEnabled().catch(() => false))) {
        const poolId = await probePoolId(page);
        const panels = await page
          .getByTestId("room-slot")
          .allInnerTexts()
          .catch(() => []);
        readyLog.push(
          "slot" + slot + " poolId=" + poolId + " dom=[" + panels.join(" / ") + "] page=" + (onPlay(page) ? "onPlay" : "lobby"),
        );
        if (!readyClicked[slot - 1]) {
          readyClicked[slot - 1] = true;
          await ready.click().catch(() => {});
        }
      }
      await page.waitForTimeout(500);
      return onPlay(page) || wireSlotReady(track, urlA, slot) || (await slotReadyDom(page, slot));
    };
    await expect
      .poll(
        async () => (await settle(pageA, 1, trackA)) && (await settle(pageB, 2, trackB)),
        { timeout: 120_000, message: "neither side's ready commit reached the wire" },
      )
      .toBe(true);
    // Phase 2: the leave-lobby nav fired on the round activation —
    // both pages on /play?room=.
    await expect
      .poll(
        async () => {
          const line = `A=${pageA.url()} B=${pageB.url()}`;
          if (line !== lastLine) {
            lastLine = line;
            diagLog.push(line);
          }
          await pageA.waitForTimeout(500);
          return onPlay(pageA) && onPlay(pageB);
        },
        { timeout: 60_000 },
      )
      .toBe(true);
  } catch (e) {
    const fs = await import("node:fs");
    const diagPath = "w4-helpers-diag.log";
    fs.writeFileSync(
      diagPath,
      `poll failed: ${String(e)}\n` +
        `FINAL A: ${pageA.url()}\nFINAL B: ${pageB.url()}\n` +
        diagLog.join("\n") +
        "\nA console errors:\n" +
        consoleA.slice(0, 40).join("\n") +
        "\nB console errors:\n" +
        consoleB.slice(0, 40).join("\n") +
        "\nA frames:\n" +
        trackA.frames.slice(0, 80).map((f) => JSON.stringify(f.frame)).join("\n") +
        "\nB frames:\n" +
        trackB.frames.slice(0, 80).map((f) => JSON.stringify(f.frame)).join("\n") +
        "\ndiagnostic readyLog:\n" +
        readyLog.slice(0, 60).join("\n"),
    );
    // Surface the log location in the error so Playwright's failure report shows it.
    // The operator can also `playwright show-trace <trace.zip>` for the full trace.
    const err = new Error(
      `${String(e)}\n` +
        `── DEBUG ARTIFACTS ──────────────────────────────────────────────────\n` +
        `  diag log : w4-helpers-diag.log (A/B console, wire frames, readyLog)\n` +
        `  trace    : test-results/<folder>/trace.zip (run "npx playwright show-trace")\n` +
        `  error ctx: test-results/<folder>/error-context.md (DOM snapshot)\n` +
        `───────────────────────────────────────────────────────────────────────`,
    );
    throw err;
  }

  // Both are now on /play?room=<code>. The audio gate may be visible (the
  // handoff was stored by the Ready click, so /play adopts it and the
  // round starts) — the helper's job is to get both there. The consuming
  // specs assert the audio gate state, the HUD, and the wire.
  const pageErrorsA: string[] = [];
  pageA.on("pageerror", (e) => pageErrorsA.push(String(e)));
  const pageErrorsB: string[] = [];
  pageB.on("pageerror", (e) => pageErrorsB.push(String(e)));

  return {
    ctxA,
    ctxB,
    pageA,
    pageB,
    trackA,
    trackB,
    code,
    urlA,
    consoleErrors: { A: consoleA, B: consoleB },
    dispose: async () => {
      await ctxA.close();
      await ctxB.close();
    },
  };
}

// ---------------------------------------------------------------------------
// Frame accessors — each returns the tracker's captured frames for a socket.
// ---------------------------------------------------------------------------

/** The tracker's captured `state` frames, in order. */
export function stateFrames(
  track: { frames: CapturedFrame[] },
  url: string,
): { snapshot: Record<string, unknown> }[] {
  return track.frames
    .filter((f) => f.url === url && f.frame.type === "state")
    .map((f) => ({ snapshot: f.frame.snapshot as Record<string, unknown> }));
}

/** The tracker's captured `judge_ack` frames, in order. */
export function judgeAckFrames(
  track: { frames: CapturedFrame[] },
  url: string,
): {
  roundId: string;
  seq: number;
  accepted: number;
  results: { noteId: number; kind: string; grade: string }[];
  score: number;
  combo: number;
}[] {
  return track.frames
    .filter((f) => f.url === url && f.frame.type === "judge_ack")
    .map((f) => f.frame as never);
}

/** The tracker's captured `opp_judge` frames, in order. */
export function oppJudgeFrames(
  track: { frames: CapturedFrame[] },
  url: string,
): { noteId: number; kind: string; grade: string }[] {
  return track.frames
    .filter((f) => f.url === url && f.frame.type === "opp_judge")
    .map((f) => f.frame as never);
}

/** The tracker's captured `error` frames, in order. */
export function errorFrames(
  track: { frames: CapturedFrame[] },
  url: string,
): { code: string; expectedSeq?: number; roundId?: string }[] {
  return track.frames
    .filter((f) => f.url === url && f.frame.type === "error")
    .map((f) => f.frame as never);
}

/** The tracker's captured `pong` frames, in order. */
export function pongFrames(
  track: { frames: CapturedFrame[] },
  url: string,
): { t: number; serverTimeMs: number }[] {
  return track.frames
    .filter((f) => f.url === url && f.frame.type === "pong")
    .map((f) => f.frame as never);
}

/** The tracker's captured `start_at` frames, in order. */
export function startAtFrames(
  track: { frames: CapturedFrame[] },
  url: string,
): { serverTimeMs: number; roundId: string }[] {
  return track.frames
    .filter((f) => f.url === url && f.frame.type === "start_at")
    .map((f) => f.frame as never);
}

/** The tracker's captured `round_result` frames, in order. */
export function roundResultFrames(
  track: { frames: CapturedFrame[] },
  url: string,
): {
  roundId: string;
  players: { playerId: string; score: number; maxCombo: number; accuracy: number }[];
}[] {
  return track.frames
    .filter((f) => f.url === url && f.frame.type === "round_result")
    .map((f) => f.frame as never);
}

/** The /play two-pane HUD: the DO's own ACKED values (`room.players`),
 *  the source of the on-screen scores — never the local engine's. */
export async function readRoomHud(
  page: Page,
): Promise<{ oppScore: number; ownScore: number }> {
  return page.evaluate(() => {
    const num = (sel: string): number => {
      const el = document.querySelector(sel);
      if (el === null) return NaN;
      const n = Number(el.textContent ?? "");
      return Number.isFinite(n) ? n : NaN;
    };
    return {
      oppScore: num('[data-testid="opp-score"]'),
      ownScore: num('[data-testid="own-score"]'),
    };
  });
}

/** The `short` chart's HOLD (the brief's FNF target): note 7, lane 1,
 *  t=3000, d=1000. The keydown/keyup gestures target these times on the
 *  page's own audio clock (`chartTimeMs`), so the head lands at ~3000 ms
 *  of song time and the tail at ~4000.
 *
 * EXCEPTION CLAUSE (CLAUDE.md §5): the keydown and keyup ARE user
 * gestures and MUST go through input tools — `page.keyboard.down/up`
 * against the page's own audio clock, timed to the head. The SOCKET
 * frames (`judge_ack`, `opp_judge`, `state`, `round_result`) are the
 * DO's own output, observed by the tracker, NOT injected: a local
 * engine judgement could not produce an `opp_judge` on the opponent
 * socket, and a `judge_ack` is the DO's verdict, not a page value. No
 * `page.evaluate` injects a frame in the round spec — the exception
 * clause applies only where no input tool can express the gesture, and
 * every gesture in the round is expressible through the input tools.
 */
export const HOLD_HEAD_MS = 3000;
export const HOLD_TAIL_MS = 4000;

/** The key for the hold's lane. The DEFAULT keybinds bind lane 1 to "f"
 *  (the `d f j k` map: lanes 0–3 → d/f/j/k). The round spec drives the
 *  HOLD with `page.keyboard.down("f")` / `up("f")`. */
export const HOLD_KEY = "f"; // lane 1 — the short chart's hold lane

/** The key for the FIRST tap (note 0, lane 0, t=0). The brief does not
 *  require a tap; this is here in case the spec wants to confirm the DO's
 *  score path for a tap before the hold. */
export const FIRST_TAP_KEY = "d"; // lane 0
