import { CounterDO } from "./counter-do.js";
// W4 T7: the Room DO class — the Worker still forwards by namespace only
// (`env.ROOM.idFromName(code).get()`); the import + re-export is what the
// `[[durable_objects.bindings]]` ROOM/RoomDO binding needs at deploy time.
import { RoomDO } from "./room-do.js";
import { isFresh, nextCache, type HealthCache } from "./health-cache.js";
import { originAllowed } from "./origin.js";
import { corsHeaders, preflightHeaders } from "./cors.js";
import { isValidRoomCode, mintRoomCode } from "./room-code.js";

export { CounterDO, RoomDO };

let healthCache: HealthCache = null;

interface Env {
  COUNTER: DurableObjectNamespace;
  ROOM: DurableObjectNamespace;
  ALLOWED_ORIGINS: string;
}

// W4 T5: the POST /room forward now carries a BUFFERED body (T15) — the
// 409-retry loop would otherwise re-forward the one-shot `request.body`
// ReadableStream on every attempt (disturbed after the first DO forward).

// W2 smoke-test DO: no auth yet by design — auth is deferred to W4 (rooms get
// real state and identity). Until then the only hardening is the Origin check
// on /echo and /ws below (missing Origin = non-browser client, e.g. the smoke
// script's fetch/undici WebSocket → allowed).
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      const wantDb = url.searchParams.get("db") === "1";
      if (!wantDb) {
        const now = Date.now();
        if (isFresh(healthCache, now)) {
          return json({ ok: true, cached: true });
        }
        healthCache = nextCache(now);
        return json({ ok: true, cached: false });
      }
      // /health?db=1 → bypass cache → DO fetch → SELECT 1
      const stub = env.COUNTER.idFromName("health");
      const res = await env.COUNTER.get(stub).fetch("https://do/health-db");
      return res;
    }

    if (url.pathname === "/echo") {
      if (!originAllowed(request, env.ALLOWED_ORIGINS)) return json({ error: "origin not allowed" }, 403);
      const msg = url.searchParams.get("msg");
      if (msg === null) return json({ error: "msg required" }, 400);
      return json({ msg }); // json() sets an explicit application/json content type — kills MIME-sniff reflection
    }

    if (url.pathname === "/ws") {
      if (!originAllowed(request, env.ALLOWED_ORIGINS)) return json({ error: "origin not allowed" }, 403);
      // ONE deterministic DO named "smoke": a unique name per run would leave a new
      // persistent named DO in production forever (stored DOs are never garbage-collected).
      // Counts accumulate across runs by design — the smoke script asserts relative
      // increments (session2 = session1 + 1), never absolute 1 → 2.
      const stub = env.COUNTER.idFromName("smoke");
      return env.COUNTER.get(stub).fetch(request);
    }

    // W4 T5: room transport. The DO is resolved via env.ROOM — namespace only,
    // no class import (T7 adds `export { RoomDO }`).
    if (url.pathname === "/room") {
      if (request.method === "OPTIONS") {
        return new Response(null, {
          status: 204,
          headers: preflightHeaders(request.headers.get("Origin"), env.ALLOWED_ORIGINS),
        });
      }
      if (request.method !== "POST") return roomJson(env, request, { error: "method not allowed" }, 405);
      if (!originAllowed(request, env.ALLOWED_ORIGINS)) return roomJson(env, request, { error: "origin not allowed" }, 403);
      // T15: the actual POST answers ride the same ACAO + Vary pair as the
      // preflight — `corsHeaders` mirrors an allowlisted origin and omits
      // the ACAO for a non-member/absent one (still `Vary: Origin`).
      // `Access-Control-Expose-Headers` lists the two headers so a
      // CORS-checked page can READ them (the spec's `ac`/`vary` asserts).
      const cors = corsHeaders(request.headers.get("Origin"), env.ALLOWED_ORIGINS);
      cors.set("Access-Control-Expose-Headers", "Access-Control-Allow-Origin, Vary");
      // Buffer the body ONCE. The Room DO's `createRoom` does not read it, but
      // the 409-retry loop would otherwise re-forward the SAME `request.body`
      // ReadableStream on every attempt — a one-shot stream that is disturbed
      // after the first DO forward. Forwarding a buffered body keeps the loop
      // safe and the DO path unchanged (the DO still gets the reservation).
      const bodyText = await request.text();
      // Spec §5.4: the DO is the collision authority (single INSERT ON CONFLICT
      // DO NOTHING). The Worker mints a fresh code, forwards it to the DO, and
      // retries on a 409 — up to 5 attempts, then 503. Never check-then-create.
      // T15: on the 201 the DO's `{taken}` body is replaced with `{code}` —
      // the Worker is the ONLY caller that knows the minted code (the DO is
      // named by it, and its `{taken}` signal carries no code). The contract
      // the app + `w4-transport`/`w4-room` e2e expect is `201 {code}`.
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        const bytes = new Uint8Array(64);
        crypto.getRandomValues(bytes);
        const code = mintRoomCode(bytes);
        const stub = env.ROOM.idFromName(code);
        const res = await env.ROOM.get(stub).fetch(new Request("https://do/create", {
          method: "POST",
          headers: request.headers,
          body: bodyText,
        }));
        if (res.status === 409) continue; // the DO's collision — mint another
        if (res.status !== 201) {
          // A DO decision other than 201/409: relay it, keeping the CORS pair
          // on the app-origin error path.
          return new Response(await res.text(), { status: res.status, headers: cors });
        }
        // T15 — the PUBLIC contract: `201 {code}`. The DO's reservation marker
        // carries no code (the code is the DO's NAME), so the Worker answers
        // with the minted code; the app's /room screen displays it. The ACAO +
        // Vary pair rides the SUCCESS response (the spec's `ok.ac`/`ok.vary`).
        const okHeaders = new Headers(cors);
        okHeaders.set("Content-Type", "application/json; charset=utf-8");
        return new Response(JSON.stringify({ code }), { status: 201, headers: okHeaders });
      }
      const errHeaders = new Headers(cors);
      errHeaders.set("Content-Type", "application/json; charset=utf-8");
      return new Response(JSON.stringify({ error: "room creation failed" }), { status: 503, headers: errHeaders });
    }

    const roomWsMatch = /^\/room\/([^/]+)\/ws$/.exec(url.pathname);
    if (roomWsMatch !== null) {
      const code = roomWsMatch[1]!; // ^\/([^/]+)\/$ guarantees a non-empty capture
      // Shape guard FIRST, before `idFromName` — a malformed code must never
      // name an unrelated DO (a DO name can be any string).
      if (!isValidRoomCode(code)) return roomJson(env, request, { error: "invalid room code" }, 400);
      // Cross-origin WS-upgrade refusal: a foreign Origin (or a missing one that
      // fails the same-origin short-circuit) gets 403 BEFORE the stub resolves —
      // the 101 never leaves the DO for an unapproved caller.
      if (!originAllowed(request, env.ALLOWED_ORIGINS)) {
        return roomJson(env, request, { error: "origin not allowed" }, 403);
      }
      const stub = env.ROOM.idFromName(code);
      return env.ROOM.get(stub).fetch(new Request("https://do/ws", {
        method: "GET",
        headers: request.headers,
      }));
    }

    // T15 fix r1: the room-path fallback joins the allowed path's CORS pair —
    // an app-origin request against a /room/* path that matches NO Worker
    // route (e.g. POST /room/2M4JK9, no /ws suffix) answers its 404 with the
    // ACAO + Vary pair (corsHeaders mirrors the allowlisted origin or omits
    // the ACAO for a foreign/absent one), so a browser page can READ the
    // error body instead of a bare CORS failure.
    if (url.pathname.startsWith("/room/")) {
      return roomJson(env, request, { error: "not found" }, 404);
    }
    return json({ error: "not found" }, 404);
  },
} satisfies ExportedHandler<Env>;

/** json() with the room route's CORS pair (T15: the allowed path's error
 *  responses carry ACAO + Vary, so the browser hands the body to page JS). */
function roomJson(env: Env, request: Request, body: unknown, status: number): Response {
  const headers = corsHeaders(request.headers.get("Origin"), env.ALLOWED_ORIGINS);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Access-Control-Expose-Headers", "Access-Control-Allow-Origin, Vary");
  return new Response(JSON.stringify(body), { status, headers });
}

function json(body: unknown, status = 200): Response {
  // Explicit charset=utf-8 JSON content type — never relies on sniffing
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}
