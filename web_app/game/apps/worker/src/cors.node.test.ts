// W4 T15 — the NEGATIVE origin path, the half no browser page can produce:
// `Origin` is a FORBIDDEN header name, so page JS can never omit it or forge
// a foreign one. These requests are node-only (undici Request) and run the
// real Worker route handler, not just `originAllowed()`/`corsHeaders()`.
import { describe, expect, it } from "vitest";
import defaultExport from "./index.js";

type Handler = {
  fetch(request: Request, env: Record<string, unknown>): Promise<Response>;
};
const handler = defaultExport as unknown as Handler;

// A DO stub that RESERVES the code it is given — the shape `POST /room`
// forwards into. The assertions target the Worker's own gate decisions, so
// the stub only has to answer the room routes; the `calls` log proves which
// stub calls (if any) ever happened.
interface StubDO {
  fetch(request: Request): Promise<Response>;
}
interface StubNamespace {
  getCalled: boolean;
  calls: number;
  /** T15: the codes the Worker minted — the 201 `{code}` body carries the
   * minted code (only the Worker knows it; the DO's `{taken}` body does not),
   * so assertions capture it through this log rather than hardcoding it. */
  idFromNameArgs: string[];
  idFromName(name: string): string;
  get(name: string): StubDO;
}
function makeStubNamespace(fetchImpl: (r: Request) => Response): StubNamespace {
  const ns: StubNamespace = {
    getCalled: false,
    calls: 0,
    idFromNameArgs: [],
    idFromName: (name: string) => {
      ns.idFromNameArgs.push(name);
      return name;
    },
    get: (): StubDO => ({
      fetch: (r: Request): Promise<Response> => {
        ns.calls += 1;
        ns.getCalled = true;
        return Promise.resolve(fetchImpl(r));
      },
    }),
  };
  return ns;
}

const ALLOWED = "http://localhost:3000";

describe("worker negative origin path (node-only)", () => {
  it("a foreign origin gets NO Access-Control-Allow-Origin on preflight", async () => {
    const ns = makeStubNamespace(() => Response.json({ code: "234567" }, { status: 201 }));
    const res = await handler.fetch(
      new Request("https://worker.test/room", {
        method: "OPTIONS",
        headers: {
          Origin: "https://evil.example",
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": "content-type",
        },
      }),
      { COUNTER: null, ROOM: ns, ALLOWED_ORIGINS: ALLOWED },
    );
    expect(res.status).toBe(204); // the preflight still answers
    expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
    expect(res.headers.get("Vary")).toBe("Origin"); // cacheability signal survives
  });

  it("a foreign origin gets NO Access-Control-Allow-Origin on the actual POST", async () => {
    const ns = makeStubNamespace(() => Response.json({ code: "234567" }, { status: 201 }));
    const res = await handler.fetch(
      new Request("https://worker.test/room", {
        method: "POST",
        headers: {
          Origin: "https://evil.example",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ displayName: "x" }),
      }),
      { COUNTER: null, ROOM: ns, ALLOWED_ORIGINS: ALLOWED },
    );
    // The 403 error response carries NO ACAO (a browser blocks reading it) but
    // DOES carry `Vary: Origin` — the cacheability signal must survive on the
    // actual response, not just the preflight (brief step 2 item 1; review
    // Important 8). `corsHeaders()` sets it unconditionally, so this pins that
    // the actual-response path goes through it.
    expect(res.status).toBe(403);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
    expect(res.headers.get("Vary")).toBe("Origin");
    expect(ns.getCalled).toBe(false); // origin gate BEFORE stub resolution
  });

  it("a suffix-spoofed vercel domain is refused, not prefix-matched", async () => {
    const ns = makeStubNamespace(() => Response.json({ code: "234567" }, { status: 201 }));
    const res = await handler.fetch(
      new Request("https://worker.test/room", {
        method: "POST",
        headers: {
          Origin: "https://dualbeat-303.vercel.app.evil.example",
          "Content-Type": "application/json",
        },
        body: "{}",
      }),
      {
        COUNTER: null,
        ROOM: ns,
        ALLOWED_ORIGINS: "https://dualbeat-303.vercel.app",
      },
    );
    expect(res.status).toBe(403); // exact matching — a longer member never fits
    expect(ns.getCalled).toBe(false);
  });

  it("a hand-constructed foreign-origin WS upgrade is refused (status !== 101)", async () => {
    // The DO stub would answer 101 — the Worker's own origin gate must fire
    // BEFORE the stub, so the relayed status is the 403, never a 101.
    const ns = makeStubNamespace(() => new Response(null, { status: 101 }));
    const res = await handler.fetch(
      new Request("https://worker.test/room/234567/ws", {
        headers: {
          Upgrade: "websocket",
          Connection: "upgrade",
          "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
          "Sec-WebSocket-Version": "13",
          Origin: "https://evil.example",
        },
      }),
      { COUNTER: null, ROOM: ns, ALLOWED_ORIGINS: ALLOWED },
    );
    expect(res.status).not.toBe(101);
    expect(res.status).toBe(403);
    expect(ns.getCalled).toBe(false); // the 101 never leaves the DO
  });

  it("a POST /room with NO Origin header reaches the WORKER ROUTE and returns 201 {code}", async () => {
    // The non-browser smoke-script contract: missing Origin is allowed (a
    // browser can never produce this — it always sends the page origin).
    // Assert the RESPONSE, not just `originAllowed()`/`corsHeaders()`
    // accepting a missing origin: the stub reservation lands and the 201
    // with a real 6-char code comes back through the Worker.
    // T15: the 201 body is the PUBLIC `{code}` contract — the code the Worker
    // minted (captured on the `idFromNameArgs` log; the DO's `{taken}` body
    // carries no code — it is the DO's NAME).
    const ns = makeStubNamespace(() =>
      Response.json({ taken: false }, { status: 201 }),
    );
    const res = await handler.fetch(
      new Request("https://worker.test/room", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ displayName: "smoke" }),
      }),
      { COUNTER: null, ROOM: ns, ALLOWED_ORIGINS: ALLOWED },
    );
    expect(res.status).toBe(201);
    const minted = ns.idFromNameArgs.at(-1) ?? "";
    expect(minted, "the Worker minted a code for the DO").not.toBe("");
    expect(await res.json()).toEqual({ code: minted });
    expect(ns.getCalled).toBe(true); // the request genuinely reached the DO
    expect(ns.calls).toBe(1);
    // And the no-ACAO-on-missing-origin rule holds on the actual response too
    // (a non-member/absent origin never earns one):
    expect(res.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("a room-path request matching NO route answers 404 WITH the allowed path's ACAO + Vary", async () => {
    // T15 fix r1 — the fallback 404 on /room/* joins the CORS contract: an
    // app-origin POST against a room path with no /ws suffix (the e2e's
    // error-shape probe) must be READABLE by the page, so the 404 carries
    // ACAO (mirrored, not `*`) + Vary: Origin. A foreign origin still earns
    // NO ACAO — the pair is the allowlist's decision on every room-path
    // answer, success or error.
    const ns = makeStubNamespace(() => Response.json({ taken: false }, { status: 201 }));
    const ok = await handler.fetch(
      new Request("https://worker.test/room/2M4JK9", {
        method: "POST",
        headers: { Origin: ALLOWED, "Content-Type": "application/json" },
        body: "{}",
      }),
      { COUNTER: null, ROOM: ns, ALLOWED_ORIGINS: ALLOWED },
    );
    expect(ok.status).toBe(404);
    expect(ok.headers.get("Access-Control-Allow-Origin")).toBe(ALLOWED);
    expect(ok.headers.get("Vary")).toBe("Origin");

    const foreign = await handler.fetch(
      new Request("https://worker.test/room/2M4JK9", {
        method: "POST",
        headers: { Origin: "https://evil.example" },
      }),
      { COUNTER: null, ROOM: ns, ALLOWED_ORIGINS: ALLOWED },
    );
    expect(foreign.status).toBe(404);
    expect(foreign.headers.get("Access-Control-Allow-Origin")).toBeNull();
    expect(foreign.headers.get("Vary")).toBe("Origin");
  });
});
