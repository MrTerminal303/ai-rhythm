// W4 T15 — the ALLOWED path, produced under the app's CSP from the app's own
// origin. A browser page sends the Origin it is sitting on (here
// http://127.0.0.1:3000, the app origin), and that Origin is a member of the
// Worker's allowlist (`ALLOWED_ORIGINS`, set for the gate's `wrangler dev`
// in `apps/worker/.dev.vars` — a gitignored machine-local file) — the
// evidence is the exact Access-Control-* header set on a real preflight +
// the real response.
//
// The page's CSP (built via `NEXT_PUBLIC_WORKER_ORIGIN` through the
// Playwright `webServer` env) names the Worker's origin, so these requests
// are exactly the allowed cross-origin calls. The NO-Origin case and the
// foreign-origin 403 are NOT producible from a page (`Origin` is a
// forbidden header name — page JS can never omit or forge it); they live in
// `apps/worker/src/cors.node.test.ts` (node, undici Request).
//
// The input-tool exception clause applies: these are header checks on
// `fetch`/`OPTIONS` responses — there is nothing to drive with a key or
// pointer, and no synthetic `dispatchEvent` anywhere in this file.

import { expect, test } from "@playwright/test";

// The Worker's origin. 8787 is occupied on this box by an unrelated local
// proxy (`headroom.exe proxy --port 8787`), so the gate runs `wrangler dev`
// on 8788 — recorded in the W4 T15 commit message. The app's CSP
// `connect-src` inlines the Worker origin VERBATIM from
// `NEXT_PUBLIC_WORKER_ORIGIN` (Playwright `webServer.env`, below), spelled
// `127.0.0.1` to match the app origin these specs navigate to — the CSP
// value and the requested URL must be the SAME origin string.
const WORKER = "http://127.0.0.1:8788";
const WS_WORKER = "ws://127.0.0.1:8788";
const APP_ORIGIN = "http://127.0.0.1:3000";

test.describe("W4 transport — the allowed path, under the app CSP", () => {
  test("OPTIONS /room: the exact preflight header set", async ({ page, request }) => {
    await page.goto("http://127.0.0.1:3000/"); // arm the page context at the app origin
    // `request` = the app-context APIRequestContext (baseURL
    // http://localhost:3000), so the OPTIONS request is issued against the
    // Worker with the app's context. Playwright's fetch (not page.evaluate)
    // keeps the forbidden `Access-Control-Request-Method`/`-Headers` headers
    // legal: a browser page fetch strips them, so the preflight could not
    // be produced from inside `page.evaluate` at all. `Origin` is set
    // explicitly — a page preflight carries it automatically, but
    // APIRequestContext (Node-side) sends none, and the Worker's allowlist
    // check reads `request.headers.get("Origin")`.
    const pre = await request.fetch(`${WORKER}/room`, {
      method: "OPTIONS",
      headers: {
        "Origin": APP_ORIGIN,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type",
      },
    });
    expect(pre.status()).toBe(204);
    // `headers()` returns `{ [name: string]: string }` — plain object lookup.
    const preH = pre.headers();
    // `headers()` returns `{ [name: string]: string }` with LOWERCASE keys —
    // plain object lookup, and `max-age`/`content-type` comparisons
    // case-insensitive where the value itself is a name list.
    expect(preH["access-control-allow-origin"]).toBe(APP_ORIGIN); // ACAO mirrors the allowlisted origin, not `*`
    expect(preH["access-control-allow-methods"]).toContain("POST");
    expect(preH["access-control-allow-headers"].toLowerCase()).toContain("content-type");
    expect(preH["access-control-max-age"]).toBe("600");
    expect(preH["vary"]).toBe("Origin");
  });

  test("POST /room (actual): the 201 {code} reservation carries ACAO + Vary", async ({
    page,
  }) => {
    await page.goto("http://127.0.0.1:3000/");
    // A real browser page fetch sends `Origin: http://localhost:3000`
    // automatically on this cross-origin POST (the page's origin is itself —
    // a forbidden request header, no in-page forgery). The Worker's
    // allowlist check then sees the app origin.
    const ok = await page.evaluate(async (args) => {
      const r = await fetch(`${args.worker}/room`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ displayName: "w4-transport" }),
      });
      const text = await r.text();
      // T5 `POST /room` → 201 {code}: the Worker mints the code, the DO is
      // the collision authority; on success the Worker answers `{code}` so
      // the app's /room screen can display it. Parse defensively: a body
      // that is not JSON (HTML here) proves the DO path was never reached.
      const body = text.startsWith("{") ? (JSON.parse(text) as { code?: string }) : null;
      return {
        status: r.status,
        ac: r.headers.get("Access-Control-Allow-Origin"),
        vary: r.headers.get("Vary"),
        body,
      };
    }, { worker: WORKER });
    expect(ok.status).toBe(201);
    // ACAO mirrors the allowlisted origin (the browser accepts it), not `*`.
    expect(ok.ac).toBe(APP_ORIGIN);
    expect(ok.vary).toBe("Origin");
    // The 201 body is the reservation answer carrying the minted code.
    expect(typeof ok.body?.code, `201 body did not carry {code}: ${JSON.stringify(ok.body)}`).toBe("string");
    expect((ok.body?.code ?? "").length).toBeGreaterThan(0);

    // The ERROR half of the brief: a 4xx/5xx answer from the same route
    // class must carry the same ACAO + Vary pair on the app origin. The
    // foreign-origin 403 is NOT producible from THIS page (its own Origin
    // is allowlisted); `cors.node.test.ts` owns that trigger. Here the page
    // proves the pair rides the error shape the app's error path (catch →
    // message) depends on — a `POST` against a route the Worker's `json()`
    // helper answers with `{error}` (here `/room/2M4JK9` — a code the DO
    // does not own answers 404), still under the app origin's ACAO + Vary.
    const bad = await page.evaluate(async (args) => {
      const r = await fetch(`${args.worker}/room/2M4JK9`, { method: "POST" });
      const text = await r.text();
      const body = text.startsWith("{") ? (JSON.parse(text) as { error?: string }) : null;
      return {
        status: r.status,
        ac: r.headers.get("Access-Control-Allow-Origin"),
        vary: r.headers.get("Vary"),
        readable: body !== null && typeof body.error === "string",
      };
    }, { worker: WORKER });
    expect(bad.status).toBeGreaterThanOrEqual(400);
    expect(bad.status).toBeLessThan(600);
    expect(bad.ac).toBe(APP_ORIGIN);
    expect(bad.vary).toBe("Origin");
    expect(bad.readable, `error body not readable JSON: ${JSON.stringify(bad)}`).toBe(true);
  });

  test("the WebSocket upgrade from the app origin opens (readyState → OPEN)", async ({
    page,
  }) => {
    // Under CSP `connect-src` — the app must know the ws origin to open it.
    // The room is minted the same way the app does (POST /room → 201 {code}),
    // then the socket is opened against the room's upgrade route from the
    // page origin — the browser's own WebSocket, under the app's CSP.
    await page.goto("http://127.0.0.1:3000/");
    const room = await page.evaluate(async (args) => {
      const r = await fetch(`${args.worker}/room`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ displayName: "w4-transport" }),
      });
      const body = (await r.json()) as { code: string };
      return body.code;
    }, { worker: WORKER });

    const opened = await page.evaluate(
      (args: { code: string; wsWorker: string }) => {
        const ws = new WebSocket(`${args.wsWorker}/room/${args.code}/ws`);
        return new Promise<boolean>((resolve, reject) => {
          const to = setTimeout(() => reject(new Error("ws open timed out")), 10_000);
          ws.onopen = () => {
            clearTimeout(to);
            const r = ws.readyState === WebSocket.OPEN; // 1
            ws.close();
            resolve(r);
          };
          ws.onerror = () => {
            clearTimeout(to);
            reject(new Error("ws open failed"));
          };
        });
      },
      { code: room, wsWorker: WS_WORKER },
    );
    expect(opened, "the WebSocket upgrade from the app origin opened").toBe(true);
  });
});
