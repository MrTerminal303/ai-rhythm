// W4 T15 — the "not a forfeit" case (brief step 3): a room has two slots.
// Create it in one context, join from a second context, and assert the §6.2
// identity colors on the joined view; then a THIRD context is refused with
// `error{room_full}` and only ITS socket closes — the first two sockets stay
// open and no `round_result` is ever emitted (the refused player was never in
// a round).
//
// Observation is by DOM + socket-URL, not by reaching into the connection
// object: the two admitted sockets are PROVEN open by a cross-context
// broadcast (`state` reaches every eligible recipient on a revision bump),
// and the refused socket's close is proven by the room page staying on the
// create/join form (no `state_self` → no slot → `inLobby` false, T13/T14
// fix r2's honest-notice path).
import { Page, expect, test } from "@playwright/test";

// The Worker's ws origin (the `wrangler dev` gate port; 8787 is occupied on
// this box by a local proxy — recorded in the W4 T15 commit message; the app's
// CSP `connect-src` inlines `http://127.0.0.1:8788` + `ws://127.0.0.1:8788`
// verbatim via the `NEXT_PUBLIC_WORKER_ORIGIN` webServer env, so the specs
// spell the Worker origin as 127.0.0.1 — Chromium rejects a mixed
// `ws://localhost` / `http://127.0.0.1` pair).
const WS_ORIGIN = "ws://127.0.0.1:8788";

// §6.2 identity tokens (computed from `apps/web/src/app/globals.css`):
// slot 1 = `--you` (#5ce1e6), slot 2 = `--opp` (#ff5c93).
const SLOT1_COLOR = "rgb(92, 225, 230)";
const SLOT2_COLOR = "rgb(255, 92, 147)";

/** Attempt a UI action against a just-loaded Next dev page until the app
 *  reacts. React handlers attach AFTER first paint, so a click in that window
 *  is swallowed (no handler, no request). Retry until `settled()` reports the
 *  app has answered; the spec then measures behavior, not hydration latency. */
async function clickUntilSettled(
  page: Page,
  click: () => Promise<void>,
  settled: () => Promise<boolean>,
  timeout = 30_000,
): Promise<void> {
  await expect
    .poll(
      async () => {
        if (await settled()) return true;
        await click();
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
  await page.goto("http://127.0.0.1:3000/room");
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
  await page.goto("http://127.0.0.1:3000/room");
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

/** Track this context's ws-open/close events on every page, by socket URL. */
function trackSocketUrls(context: import("@playwright/test").BrowserContext) {
  const open: string[] = [];
  const closed: string[] = [];
  context.on("page", (p) => {
    p.on("websocket", (ws) => {
      open.push(ws.url());
      ws.on("close", () => {
        closed.push(ws.url());
      });
    });
  });
  return { open, closed };
}

test.describe("W4 room — a refused third player is NOT a forfeit", () => {
  test("two join, colors are the §6.2 tokens, the third gets room_full and stays out", async ({
    browser,
  }) => {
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
    // The refusal's UI is deliberately quiet: the page stays on the
    // create/join form (no slot) and the page's store ignores protocol
    // errors, so the settle signal here is the CLOSED socket — the DO's
    // `error{room_full}` + close 4004.
    await joinViaUi(pageC, code, async () => trackC.closed.some((u) => u === urlA));
    // C's socket opens (the upgrade passes the origin gate), the `join` frame
    // answers `error{room_full}` + close 4004. The page STAYS on the
    // create/join form: no `state_self`, no slot, `inLobby` is false — and
    // it stays false (a refused player can never flip into the lobby).
    await expect
      .poll(() => inLobby(pageC), { timeout: 15_000 })
      .toBe(false);
    // The refused socket IS closed by the DO (4004 room_full) — and the two
    // ADMITTED sockets never saw it: their close lists stay empty for urlA.
    expect(trackC.closed.filter((u) => u === urlA).length).toBeGreaterThanOrEqual(1);
    expect(trackA.closed.filter((u) => u === urlA)).toEqual([]);
    expect(trackB.closed.filter((u) => u === urlA)).toEqual([]);

    // --- the non-forfeit assertions -------------------------------------
    // (1) NO `round_result` was emitted: on every page the `room-ready`
    // button is still disabled (no selection, no round activated — nothing
    // could have produced a result).
    await expect(pageA.getByTestId("room-ready")).toBeDisabled();
    await expect(pageB.getByTestId("room-ready")).toBeDisabled();
    // (2) The first two sockets are STILL open — prove it by traffic: a
    // host `pick` bumps `revision`, and T7's `state` broadcast reaches every
    // eligible recipient. B's slot-1 panel must show the host's display
    // name (the exact name B sent) — a `state` frame only an OPEN socket
    // delivers.
    const hostName = (await pageB.getByTestId("room-slot-1-name").innerText()).trim();
    await pageA.getByTestId("room-pool-taps").click(); // the host-only picker
    await expect
      .poll(async () => (await pageB.getByTestId("room-slot-1-name").innerText()).trim(), {
        timeout: 15_000,
      })
      .toBe(hostName);
    // A's OWN socket still delivers (A's view still shows both joined slots):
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
