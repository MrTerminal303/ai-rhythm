// W5 T10 — the /audio/* routes, wired before the DO forward.
// P0-3: these paths are DO→Worker ONLY — browser clients receive scoped
// Storage URLs through DO-minted socket frames. A browser POST without a
// valid HMAC is rejected before business validation/rate limiting/Storage;
// wrong methods are rejected first with 405.
//
// The NonceDO singleton is the durable replay + rate-limit state
// (P0-6/G3): `env.NONCE_DO.getByName("nonce")`.

import { CounterDO } from "./counter-do.js";
// W4 T7: the Room DO class — the Worker still forwards by namespace only
// (`env.ROOM.idFromName(code).get()`); the import + re-export is what the
// `[[durable_objects.bindings]]` ROOM/RoomDO binding needs at deploy time.
import { RoomDO } from "./room-do.js";
import { NonceDO, type NonceStore } from "./nonce-store.js";
import { handleAudioRoutes, type AudioRouteEnv } from "./audio-routes.js";
import { isFresh, nextCache, type HealthCache } from "./health-cache.js";
import { originAllowed } from "./origin.js";
import { corsHeaders, preflightHeaders } from "./cors.js";
import { isValidRoomCode, mintRoomCode } from "./room-code.js";
import { runAudioSweep } from "./audio-sweep.js";

export { CounterDO, RoomDO, NonceDO };

let healthCache: HealthCache = null;

interface Env {
  COUNTER: DurableObjectNamespace;
  ROOM: DurableObjectNamespace;
  NONCE_DO: DurableObjectNamespace;
  SELF: Service; // P0-2 R13 + P0 R18 — the DO→Worker internal transport
  ALLOWED_ORIGINS: string;
  HMAC_MASTER_SECRET: string;
  SUPABASE_STORAGE_SECRET: string;
  /** Enable legacy /echo and counter /ws smoke routes only in local/test environments. */
  ENABLE_SMOKE_ROUTES?: string;
}

// POST /room intentionally has no request body. The display name is supplied
// in the first WebSocket `join` frame after the room code is returned.

// Legacy W2 smoke routes are intentionally opt-in. They are not part of the
// public game API and must remain disabled in production. Origin checks below
// are a browser cross-origin control, not an authentication mechanism.
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    // W5 T10 — route recognized /audio/* paths before any Durable Object
    // forward. The audio handler enforces method → bounded body → HMAC →
    // strict validation → rate/path guards → Storage.
    if (url.pathname.startsWith("/audio/")) {
      // The stub is typed fetcher-only; the NonceDO's RPC/`fetch` surface is
      // what the routes use, so downcast to the contract they consume.
      const nonceStore = env.NONCE_DO.getByName("nonce") as unknown as NonceStore;
      const audioEnv: AudioRouteEnv = {
        HMAC_MASTER_SECRET: env.HMAC_MASTER_SECRET,
        SUPABASE_STORAGE_SECRET: env.SUPABASE_STORAGE_SECRET,
        // W5 T20b hotfix: read the storage base/bucket from env (defaults keep
        // the production values) so a local e2e can point them at a stub.
        SUPABASE_STORAGE_BASE:
          (env as { SUPABASE_STORAGE_BASE?: string }).SUPABASE_STORAGE_BASE ??
          "https://airhythm.supabase.co/storage/v1",
        SUPABASE_BUCKET: "temp-audio",
      };
      const res = await handleAudioRoutes(request, audioEnv, {
        nowMs: () => Date.now(),
        nonceStore,
      });
      if (res !== null) return res;
    }

    if (url.pathname === "/health") {
      if (request.method !== "GET") return methodNotAllowed("GET");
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
      if (env.ENABLE_SMOKE_ROUTES !== "true") return json({ error: "not found" }, 404);
      if (request.method !== "GET") return methodNotAllowed("GET");
      if (!originAllowed(request, env.ALLOWED_ORIGINS)) return json({ error: "origin not allowed" }, 403);
      const msg = url.searchParams.get("msg");
      if (msg === null) return json({ error: "msg required" }, 400);
      return json({ msg }); // json() sets an explicit application/json content type — kills MIME-sniff reflection
    }

    if (url.pathname === "/ws") {
      if (env.ENABLE_SMOKE_ROUTES !== "true") return json({ error: "not found" }, 404);
      if (request.method !== "GET") return methodNotAllowed("GET");
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return withHeader(json({ error: "websocket upgrade required" }, 426), "Upgrade", "websocket");
      }
      if (!originAllowed(request, env.ALLOWED_ORIGINS)) return json({ error: "origin not allowed" }, 403);
      // ONE deterministic DO named "smoke": a unique name per run would leave a new
      // persistent named DO in production forever (stored DOs are never garbage-collected).
      // Counts accumulate across runs by design — the smoke script asserts relative
      // increments (session2 = session1 + 1), never absolute 1 → 2.
      const stub = env.COUNTER.idFromName("smoke");
      return env.COUNTER.get(stub).fetch(request);
    }

    // Room transport. The DO is resolved via env.ROOM; the Worker validates the
    // public handshake and forwards only a normalized /ws request to the DO.
    if (url.pathname === "/room") {
      if (request.method === "OPTIONS") {
        return new Response(null, {
          status: 204,
          headers: preflightHeaders(request.headers.get("Origin"), env.ALLOWED_ORIGINS),
        });
      }
      if (request.method !== "POST") return withAllow(roomJson(env, request, { error: "method not allowed" }, 405), "POST, OPTIONS");
      if (!originAllowed(request, env.ALLOWED_ORIGINS)) return roomJson(env, request, { error: "origin not allowed" }, 403);
      // T15: the actual POST answers ride the same ACAO + Vary pair as the
      // preflight — `corsHeaders` mirrors an allowlisted origin and omits
      // the ACAO for a non-member/absent one (still `Vary: Origin`).
      // `Access-Control-Expose-Headers` lists the two headers so a
      // CORS-checked page can READ them (the spec's `ac`/`vary` asserts).
      const cors = corsHeaders(request.headers.get("Origin"), env.ALLOWED_ORIGINS);
      cors.set("Access-Control-Expose-Headers", "Access-Control-Allow-Origin, Vary");
      // Room creation has no request body: the display name is applied later
      // by the WebSocket `join` frame. Do not buffer/forward an unused body;
      // this keeps the public create endpoint from allocating arbitrary input
      // while retrying room-code collisions.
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
      if (request.method !== "GET") return withAllow(roomJson(env, request, { error: "method not allowed" }, 405), "GET");
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return withHeader(roomJson(env, request, { error: "websocket upgrade required" }, 426), "Upgrade", "websocket");
      }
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

  /** W5 T10 — the nightly best-effort backstop sweep. The DO's own
   *  `audio_cleanup` events own the fast path; this scheduled handler catches
   *  abandoned objects the DO no longer owns. Operational monitoring is not
   *  implemented by this repository-level handler. */
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      runAudioSweep({
        sbSecret: env.SUPABASE_STORAGE_SECRET,
        bucket: "temp-audio",
        // W5 T20b F1 — the sweep's Storage base is env-driven (the local
        // e2e stub points it at 8795; prod keeps the default).
        storageBase:
          (env as { SUPABASE_STORAGE_BASE?: string }).SUPABASE_STORAGE_BASE ??
          "https://airhythm.supabase.co/storage/v1",
      }).then((report) => {
        console.log(`audio-sweep: ${JSON.stringify(report)}`);
        if (report.errors.length > 0) {
          console.error(`audio-sweep: ${report.errors.length} error(s) — the next run retries`);
        }
      }),
    );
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

function methodNotAllowed(allow: string): Response {
  const response = json({ error: "method not allowed" }, 405);
  return withAllow(response, allow);
}

function withAllow(response: Response, allow: string): Response {
  return withHeader(response, "Allow", allow);
}

function withHeader(response: Response, name: string, value: string): Response {
  const headers = new Headers(response.headers);
  headers.set(name, value);
  return new Response(response.body, { status: response.status, headers });
}
