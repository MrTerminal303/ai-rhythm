// W4 T15 — the "not a forfeit" case (brief step 3): a room has two slots.
// Create it in one context, join from a second context, and assert the §6.2
// identity colors on the joined view; then a THIRD context is refused with
// `error{room_full}` and only ITS socket closes — the first two sockets stay
// open and no `round_result` is ever emitted (the refused player was never in
// a round).
//
// Observation is by DOM + the sockets' own FRAMES, not by reaching into the
// connection object: the two admitted sockets are PROVEN open by a `state`
// frame that only an open socket receives, and the refusal is proven by the
// `error{room_full}` frame itself (a bare close cannot distinguish
// room_full from 4000/4001/4002/4004 or a network drop).
//
// ENV-GATED, like w3-journey-auth.spec.ts: this suite needs a running
// `wrangler dev` Worker, which CI does not start. Without
// `NEXT_PUBLIC_WORKER_ORIGIN` (the same build-time variable the app's CSP
// `connect-src` is inlined from) it SKIPS and PRINTS the cases that did not
// run. A skip is not a pass.
import { Page, expect, test } from "@playwright/test";
import { attachDiagnostics } from "./debug-probe";
import { sendViaStore } from "./w5-helpers";

// The Worker's ws origin — the SAME build-time variable the app's CSP inlines
// (see w4-transport.spec.ts). Deriving it here instead of pinning a port is
// what keeps the shared build worker-free (review Important 1).
const WORKER = (process.env.NEXT_PUBLIC_WORKER_ORIGIN ?? "").trim();
const WS_ORIGIN = WORKER.replace(/^http/, "ws");
const ENABLED = WORKER !== "";

/** The cases this file would execute — printed verbatim on a skip so silence is never a pass. */
const CASES = [
  "two contexts join one room; both slots show the §6.2 identity tokens",
  "a THIRD context receives error{room_full} and only its socket closes",
  "the third context's page shows the terminal notice (W5 T2)",
  "no round_result was emitted; the first two sockets stay open (proven by a state frame)",
];

if (!ENABLED) {
  process.stderr.write(
    [
      "",
      "── w4-room.spec.ts SKIPPED ─────────────────────────────────────────────",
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

// §6.2 identity tokens (computed from `apps/web/src/app/globals.css`):
// slot 1 = `--you` (#5ce1e6), slot 2 = `--opp` (#ff5c93).
const SLOT1_COLOR = "rgb(92, 225, 230)";
const SLOT2_COLOR = "rgb(255, 92, 147)";

/** Attempt a UI action against a just-loaded Next dev page until the app
 *  reacts. React handlers attach AFTER first paint, so a click in that window
 *  is swallowed (no handler, no request). Retry until `settled()` reports the
 *  app has answered; the spec then measures behavior, not hydration latency.
 *  Parity with w4-helpers.ts (flake-fix r4 + the weak-machine 60 s default):
 *  the click is best-effort — a rejected click (the create button disabled
 *  mid-POST ("Creating…"), a navigation mid-gesture, or the element detached
 *  by the lobby mount) must NOT abort the poll; only a `settled()` failure
 *  is the real timeout condition. */
async function clickUntilSettled(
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
          // best-effort: a rejected click must not abort the poll (r4 parity)
        }
        await page.waitForTimeout(500);
        return settled();
      },
      { timeout },
    )
    .toBe(true);
}

/** Create a room through the APP's own /room flow: click Create (POST /room →
 * 201 {code} → the code the screen displays), then hand off to the other
 * contexts via the join form. The page stays on the create/join form until
 * `state_self` arrives. */
async function createRoomViaUi(page: Page): Promise<string> {
  await page.goto("/room"); // app origin = Playwright baseURL (http://localhost:3000 — the brief's ALLOWED_ORIGINS value, review Important 7)
  const codeEl = page.getByTestId("room-code");
  const errEl = page.getByTestId("room-create-error");
  await clickUntilSettled(
    page,
    () => page.getByTestId("room-create").click(),
    async () => (await codeEl.count()) + (await errEl.count()) > 0,
  );
  // Fail fast when the transport is broken: the create flow's error paragraph
  // (`room-create-error`, e.g. "Failed to fetch") is the signal.
  await expect(errEl).toHaveCount(0, { timeout: 10_000 });
  const code = await codeEl.innerText({ timeout: 15_000 });
  const trimmed = code.trim();
  if (trimmed.length === 0) throw new Error("the create flow displayed no room code");
  return trimmed;
}

/** Join `code` from a fresh page, surviving the same hydration window. The
 *  settled signal is shared: the join error paragraph, or the lobby rendering
 *  (a successful join) — a `room_full` refusal lands as an error, which is
 *  also "settled" (the caller asserts the outcome). `settled` can be
 *  overridden for a refusal path whose honest UI is "nothing changes". */
async function joinViaUi(
  page: Page,
  code: string,
  settled?: () => Promise<boolean>,
): Promise<void> {
  await page.goto("/room"); // app origin = Playwright baseURL (http://localhost:3000 — the brief's ALLOWED_ORIGINS value, review Important 7)
  const input = page.getByTestId("room-join-input");
  const joinErr = page.getByTestId("room-join-error");
  await clickUntilSettled(
    page,
    async () => {
      await input.fill(code);
      await page.getByTestId("room-join").click();
    },
    settled ??
      (async () =>
        (await page.getByTestId("room-slot").count()) > 0 || (await joinErr.count()) > 0),
  );
}

/** True when the `data-testid=room-slot` section has rendered (in-lobby). */
function inLobby(page: Page): Promise<boolean> {
  return page.getByTestId("room-slot").count().then((n) => n > 0);
}

/** Track this context's ws-open/close events AND the frames each socket
 *  RECEIVED, by socket URL. Frame-level observation is what makes the
 *  refusal ("this exact error, not just any close") and the absence asserts
 *  ("no round_result") real: Playwright's WebSocket page event exposes
 *  `framereceived`, which reads the wire the browser actually got. */
function trackSocketUrls(context: import("@playwright/test").BrowserContext) {
  const open: string[] = [];
  const closed: string[] = [];
  const frames: { url: string; frame: Record<string, unknown> }[] = [];
  context.on("page", (p) => {
    p.on("websocket", (ws) => {
      const url = ws.url();
      open.push(url);
      ws.on("close", () => {
        closed.push(url);
      });
      ws.on("framereceived", (ev) => {
        // JSON.parse inside try: the frame set is our own JSON protocol, but a
        // non-JSON frame must not throw inside the listener.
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

test.describe("W4 room — a refused third player is NOT a forfeit", () => {
  test.skip(!ENABLED, "NEXT_PUBLIC_WORKER_ORIGIN unset — no Worker origin in this build (see stderr)");

  test("two join, colors are the §6.2 tokens, the third gets room_full and stays out", async ({
    browser,
  }, testInfo) => {
    // --- the two admitted players ------------------------------------
    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const ctxC = await browser.newContext(); // the refused third player
    // Wire the socket trackers BEFORE any page exists: a context-level
    // `websocket` listener only sees pages created AFTER it is attached, so
    // creating the pages first (as an earlier draft did) recorded zero
    // sockets and the "still open" assertions could never pass.
    const trackA = trackSocketUrls(ctxA);
    const trackB = trackSocketUrls(ctxB);
    const trackC = trackSocketUrls(ctxC);
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();
    const pageC = await ctxC.newPage();
    // A creates the room (POST /room → 201 {code} → code shown on screen).
    // `createRoomViaUi` uses the app's own create flow; `expect` is the
    // poll's failure message — a `room-create-error` paragraph means the
    // POST /room transport (CSP/allowlist) is misconfigured.
    const code = await createRoomViaUi(pageA);
    const urlA = `${WS_ORIGIN}/room/${code}/ws`;

    // A is host → in-lobby once `state_self` lands (the two slot panels render).
    await expect
      .poll(() => inLobby(pageA), { timeout: 30_000 })
      .toBe(true);

    // B joins the same code through the form.
    await joinViaUi(pageB, code);
    await expect
      .poll(() => inLobby(pageB), { timeout: 30_000 })
      .toBe(true);

    // --- §6.2 identity colors: computed style, the real tokens ---------
    // The joined view (B) shows BOTH slots: slot 1 is `--you`, slot 2 `--opp`
    // — the container's computed `color`, not a hardcoded expectation.
    const [c1, c2] = await pageB.evaluate(() => {
      const slots = document.querySelectorAll('[data-testid="room-slot"]');
      return [
        getComputedStyle(slots[0] as HTMLElement).color,
        getComputedStyle(slots[1] as HTMLElement).color,
      ];
    });
    expect(c1).toBe(SLOT1_COLOR); // slot 1 = --you (cyan)
    expect(c2).toBe(SLOT2_COLOR); // slot 2 = --opp (magenta)
    // And A (the host, slot 1) sees the same two tokens on ITS view.
    const [a1, a2] = await pageA.evaluate(() => {
      const slots = document.querySelectorAll('[data-testid="room-slot"]');
      return [
        getComputedStyle(slots[0] as HTMLElement).color,
        getComputedStyle(slots[1] as HTMLElement).color,
      ];
    });
    expect(a1).toBe(SLOT1_COLOR);
    expect(a2).toBe(SLOT2_COLOR);

    // Both admitted sockets are live (opened, never closed). Two ws events:
    // the socket the store's join() reconnect opened, then the socket the
    // connection object itself holds — both the same URL.
    expect(trackA.open.filter((u) => u === urlA).length).toBeGreaterThanOrEqual(1);
    expect(trackB.open.filter((u) => u === urlA).length).toBeGreaterThanOrEqual(1);
    expect(trackA.closed.filter((u) => u === urlA)).toEqual([]);
    expect(trackB.closed.filter((u) => u === urlA)).toEqual([]);

    // --- the refused third player --------------------------------------
    // The refusal is asserted on the WIRE, not inferred from a close: the DO
    // answers `error{room_full}` and then closes 4004. A bare close is
    // indistinguishable from 4000/4001/4002/4004 or a network drop, so the
    // close alone would prove nothing about the refusal's reason.
    await joinViaUi(pageC, code, async () => trackC.closed.some((u) => u === urlA));
    // (a) the exact frame: type `error`, code `room_full` (the protocol names
    //     `code`; there is no `message` field in `errorSchema` — asserting a
    //     message would invent one).
    const cFrames = trackC.frames.filter((f) => f.url === urlA);
    const roomFull = cFrames.filter(
      (f) => f.frame.type === "error" && f.frame.code === "room_full",
    );
    expect(
      roomFull.length,
      `the refused socket's frames: ${JSON.stringify(cFrames)}`,
    ).toBe(1);
    // (b) the refusal reached ONLY the third socket — no admitted socket ever
    //     received a room_full error.
    for (const track of [trackA, trackB]) {
      const admittedFull = track.frames.filter(
        (f) => f.url === urlA && f.frame.type === "error" && f.frame.code === "room_full",
      );
      expect(admittedFull).toEqual([]);
    }
    // C's socket opens (the upgrade passes the origin gate), the `join` frame
    // answers `error{room_full}` + close 4004. W5 T2: the refusal now lands
    // as the page's TERMINAL state — the terminal notice (exact copy "This
    // room is full." + the single "Leave room" button) renders INSTEAD of
    // the lobby: no `state_self`, no slot, `inLobby` is false — and it stays
    // false (a refused player can never flip into the lobby).
    await expect(pageC.getByTestId("terminal-notice")).toContainText("This room is full.");
    await expect(pageC.getByTestId("terminal-notice-leave")).toBeVisible();
    await expect
      .poll(() => inLobby(pageC), { timeout: 15_000 })
      .toBe(false);
    // The refused socket IS closed by the DO (4004 room_full) — and the two
    // ADMITTED sockets never saw it: their close lists stay empty for urlA.
    expect(trackC.closed.filter((u) => u === urlA).length).toBeGreaterThanOrEqual(1);
    expect(trackA.closed.filter((u) => u === urlA)).toEqual([]);
    expect(trackB.closed.filter((u) => u === urlA)).toEqual([]);

    // --- the non-forfeit assertions -------------------------------------
    // (2) The first two sockets are STILL open — prove it by traffic: a host
    // `pick` mints a NEW selectionId and the DO's `state` broadcast reaches
    // every eligible recipient. Both admitted sockets must RECEIVE a `state`
    // frame whose `snapshot.room.selectedPoolId` is "taps" (the picked pool) —
    // a value that did not exist before the click (the lobby starts with an
    // EMPTY selectedPoolId), so a stale frame cannot satisfy it. This cannot
    // pass on a closed socket: a closed socket receives no frames.
    // `clickUntilSettled`: the pick must LAND (Ready enables) before the frames are
    // judged — a click swallowed by the post-navigation hydration window would
    // otherwise look like a dead socket, which is exactly the false negative this
    // assertion must not produce. The retry is on the CLICK, never on the frame
    // assertion: the frames still have to arrive by themselves.
    const diagA = attachDiagnostics(pageA, "w4-room-A");
    const diagB = attachDiagnostics(pageB, "w4-room-B");
    await diagA.dumpState("before-pool-click");
    try {
      // Advance LOBBY → PICKING so the DO sets pickerSlot = 1 and mounts PickPanel.
      await sendViaStore(pageA, { type: "set_match_settings", format: "BO3" });
      await expect(pageA.getByTestId("pick-panel")).toBeVisible({ timeout: 15_000 });
      await pageA.getByTestId("pick-tab-pool").click({ timeout: 5_000 }).catch(() => {});
      await clickUntilSettled(
        pageA,
        () => pageA.getByTestId("pick-pool-taps").click({ timeout: 2_000 }), // the host-only picker
        () => pageA.getByTestId("room-ready").isEnabled(),
      );
    } finally {
      await diagA.dumpState("after-pool-click");
      await diagA.flushToTestInfo(testInfo);
      await diagB.flushToTestInfo(testInfo);
    }
    const sawPickedState = (t: { frames: { url: string; frame: Record<string, unknown> }[] }): boolean =>
      t.frames.some((f) => {
        const snap = f.frame.snapshot as { room?: { selectedPoolId?: string } } | undefined;
        return f.url === urlA && f.frame.type === "state" && snap?.room?.selectedPoolId === "taps";
      });
    await expect
      .poll(() => [sawPickedState(trackA), sawPickedState(trackB)], {
        timeout: 15_000,
        message: `state frames received — A: ${JSON.stringify(trackA.frames.map((f) => [f.frame.type, (f.frame.snapshot as { room?: { selectedPoolId?: string } } | undefined)?.room?.selectedPoolId]))} B: ${JSON.stringify(trackB.frames.map((f) => [f.frame.type, (f.frame.snapshot as { room?: { selectedPoolId?: string } } | undefined)?.room?.selectedPoolId]))}`,
      })
      .toEqual([true, true]);
    // (1, checked last so the window covers the pick too) NO `round_result` was
    // emitted to ANY socket — frame-level absence, which is what the brief asks
    // for and what the disabled-Ready proxy could not prove (a DO that emitted
    // a result while the picker stayed empty would still have passed it).
    for (const [who, track] of [["A", trackA], ["B", trackB], ["C", trackC]] as const) {
      const results = track.frames.filter(
        (f) => f.url === urlA && f.frame.type === "round_result",
      );
      expect(results, `socket ${who} received a round_result: ${JSON.stringify(results)}`).toEqual([]);
    }
    // The DOM side of the same broadcast: both admitted views still show both
    // joined slots (a dropped socket's `connected` would not matter here, but
    // the names prove `state` still renders on both pages).
    await expect(pageA.getByTestId("room-slot-1-name")).not.toHaveText("—");
    await expect(pageA.getByTestId("room-slot-2-name")).not.toHaveText("—");
    // And neither admitted socket has ever closed:
    expect(trackA.closed.filter((u) => u === urlA)).toEqual([]);
    expect(trackB.closed.filter((u) => u === urlA)).toEqual([]);

    await ctxA.close();
    await ctxB.close();
    await ctxC.close();
  });
});
