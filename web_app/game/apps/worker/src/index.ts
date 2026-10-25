import { CounterDO } from "./counter-do.js";
// W4 T7: the Room DO class — the Worker still forwards by namespace only
// (`env.ROOM.idFromName(code).get()`); the import + re-export is what the
// `[[durable_objects.bindings]]` ROOM/RoomDO binding needs at deploy time.
import { RoomDO } from "./room-do.js";
import { isFresh, nextCache, type HealthCache } from "./health-cache.js";
import { originAllowed } from "./origin.js";
import { preflightHeaders } from "./cors.js";
import { isValidRoomCode, mintRoomCode } from "./room-code.js";

export { CounterDO, RoomDO };

let healthCache: HealthCache = null;

interface Env {
  COUNTER: DurableObjectNamespace;
  ROOM: DurableObjectNamespace;
  ALLOWED_ORIGINS: string;
}

// W4 T5: the POST /room forward carries `request.body` (a ReadableStream)
// through to the DO — undici's Request class requires `duplex: "half"` for a
// stream body (workerd's Request accepts the same option). Body is STREAMED,
// not buffered. `@cloudflare/workers-types` predates `duplex` on RequestInit,
// so the option is cast — undici/Node still validates it at runtime.
const DO_CREATE_INIT: RequestInit & { duplex?: string } = {
  method: "POST",
  duplex: "half",
};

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
      if (request.method !== "POST") return json({ error: "method not allowed" }, 405);
      if (!originAllowed(request, env.ALLOWED_ORIGINS)) return json({ error: "origin not allowed" }, 403);
      // Spec §5.4: the DO is the collision authority (single INSERT ON CONFLICT
      // DO NOTHING). The Worker mints a fresh code, forwards it to the DO, and
      // retries on a 409 — up to 5 attempts, then 503. Never check-then-create.
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        const bytes = new Uint8Array(64);
        crypto.getRandomValues(bytes);
        const stub = env.ROOM.idFromName(mintRoomCode(bytes));
        const res = await env.ROOM.get(stub).fetch(new Request("https://do/create", {
          ...DO_CREATE_INIT,
          headers: request.headers,
          body: request.body,
        }));
        if (res.status !== 409) return res; // 201 = reserved; anything else is the DO's answer
      }
      return json({ error: "room creation failed" }, 503);
    }

    const roomWsMatch = /^\/room\/([^/]+)\/ws$/.exec(url.pathname);
    if (roomWsMatch !== null) {
      const code = roomWsMatch[1]!; // ^\/([^/]+)\/$ guarantees a non-empty capture
      // Shape guard FIRST, before `idFromName` — a malformed code must never
      // name an unrelated DO (a DO name can be any string).
      if (!isValidRoomCode(code)) return json({ error: "invalid room code" }, 400);
      // Cross-origin WS-upgrade refusal: a foreign Origin (or a missing one that
      // fails the same-origin short-circuit) gets 403 BEFORE the stub resolves —
      // the 101 never leaves the DO for an unapproved caller.
      if (!originAllowed(request, env.ALLOWED_ORIGINS)) {
        return json({ error: "origin not allowed" }, 403);
      }
      const stub = env.ROOM.idFromName(code);
      return env.ROOM.get(stub).fetch(new Request("https://do/ws", {
        method: "GET",
        headers: request.headers,
      }));
    }

    return json({ error: "not found" }, 404);
  },
} satisfies ExportedHandler<Env>;

function json(body: unknown, status = 200): Response {
  // Explicit charset=utf-8 JSON content type — never relies on sniffing
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}
