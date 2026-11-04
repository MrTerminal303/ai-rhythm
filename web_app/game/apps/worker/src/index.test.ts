// A8: real handler test — assert the actual /echo + /health response shape
// (status + JSON body + content type), not a placeholder.
import { describe, expect, it } from "vitest";
// index.ts re-exports CounterDO, which imports the Workers-only
// `cloudflare:workers` virtual module — resolved via the vitest alias
// (vitest.config.mjs). The default export is the handler itself.
import defaultExport from "./index.js";

type Handler = {
  fetch(request: Request, env: Record<string, unknown>): Promise<Response>;
};
const handler = defaultExport as unknown as Handler;

const fetchJson = async (path: string, init?: RequestInit, env: Record<string, unknown> = { COUNTER: null, ROOM: null, ALLOWED_ORIGINS: "" }) => {
  const res = await handler.fetch(new Request(`https://worker.test${path}`, init), env);
  const body = await res.json();
  return { status: res.status, body, contentType: res.headers.get("Content-Type") };
};

describe("worker /echo handler", () => {
  it("returns the msg with application/json content type", async () => {
    const { status, body, contentType } = await fetchJson("/echo?msg=ping");
    expect(status).toBe(200);
    expect(body).toEqual({ msg: "ping" });
    expect(contentType).toContain("application/json");
  });

  it("400 when msg is absent", async () => {
    const { status, body } = await fetchJson("/echo");
    expect(status).toBe(400);
    expect(body).toEqual({ error: "msg required" });
  });

  it("403 for a cross-host Origin", async () => {
    const { status, body } = await fetchJson("/echo?msg=x", {
      headers: { Origin: "https://evil.example" },
    });
    expect(status).toBe(403);
    expect(body).toEqual({ error: "origin not allowed" });
  });
});

describe("worker /health handler", () => {
  it("returns { ok, cached } JSON", async () => {
    const first = await fetchJson("/health");
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ ok: true, cached: false }); // first hit populates the cache
    const second = await fetchJson("/health");
    expect(second.body).toEqual({ ok: true, cached: true }); // within TTL → cached
  });
});

describe("worker unknown route", () => {
  it("404 with JSON error body", async () => {
    const { status, body } = await fetchJson("/nope");
    expect(status).toBe(404);
    expect(body).toEqual({ error: "not found" });
  });
});

// W4 T5 — cross-origin room transport: the DO is the collision authority; the
// Worker validates the code shape BEFORE `idFromName`, and the forward rewrites
// the path so the DO never sees the public URL.
// T15 — `POST /room` on a 201 answers `{code}` (the minted code the Worker
// forwarded to the DO — the DO's `{taken}` body is an internal signal). The
// stub namespace captures the minted code via `idFromName`, so the test can
// assert on it without re-deriving it from the response.

interface StubDO {
  fetch(request: Request): Promise<Response>;
}
interface StubNamespace {
  getCalled: boolean;
  /** T15: the minted codes the Worker passed to `idFromName`, in call order. */
  idFromNameArgs: string[];
  idFromName(name: string): string;
  get(name: string): StubDO;
}

function makeStubNamespace(fetchImpl: (r: Request) => Response): {
  ns: StubNamespace;
  calls: { url: string; method: string; headers: Headers }[];
} {
  const calls: { url: string; method: string; headers: Headers }[] = [];
  // T15: capture every code the Worker minted — the 201 body assertion needs
  // the WRAPPER's code without re-deriving it (the DO never knows it; it is
  // the DO's NAME).
  const idFromNameArgs: string[] = [];
  const ns: StubNamespace = {
    getCalled: false,
    idFromNameArgs,
    idFromName: (name: string) => {
      idFromNameArgs.push(name);
      return name;
    },
    get: (_name: string): StubDO => ({
      fetch: (r: Request): Promise<Response> => {
        ns.getCalled = true;
        calls.push({ url: r.url, method: r.method, headers: r.headers });
        return Promise.resolve(fetchImpl(r));
      },
    }),
  };
  return { ns, calls };
}

describe("worker POST /room", () => {
  it("returns 201 when the DO reserves the code", async () => {
    // T7's Room DO answers the reservation with `{taken:false}` (no code in
    // the body — the code is the DO's NAME, which only the Worker knows).
    // T15: the Worker wraps the 201 into the PUBLIC `201 {code}` contract the
    // app + e2e expect; the minted code is captured through the stub's
    // `idFromName` log, and the 201 body carries exactly that.
    const { ns, calls } = makeStubNamespace(() =>
      Response.json({ taken: false }, { status: 201 }),
    );
    const env = { COUNTER: null, ROOM: ns, ALLOWED_ORIGINS: "" };
    const res = await handler.fetch(
      new Request("https://worker.test/room", { method: "POST", body: "{}" }),
      env,
    );
    expect(res.status).toBe(201);
    // The body is the minted code — captured from the `idFromName` log, not
    // re-derived: `idFromName` is called exactly once with the minted string
    // (the stub returns it verbatim, so the log entry IS the code).
    const code = ns.idFromNameArgs[0]!;
    expect(await res.json()).toEqual({ code });
    // The DO receives the rewritten path, not the public URL
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://do/create");
    expect(calls[0]!.method).toBe("POST");
  });

  it("retries on 409 collision — ≤5 attempts, then 503", async () => {
    const { ns, calls } = makeStubNamespace(() =>
      new Response("code taken", { status: 409 }),
    );
    const env = { COUNTER: null, ROOM: ns, ALLOWED_ORIGINS: "" };
    const res = await handler.fetch(
      new Request("https://worker.test/room", { method: "POST", body: "{}" }),
      env,
    );
    expect(res.status).toBe(503);
    expect(calls).toHaveLength(5);
    // every attempt rewrites to /create
    for (const c of calls) expect(c.url).toBe("https://do/create");
  });

  it("returns 403 for a foreign origin", async () => {
    const { ns } = makeStubNamespace(() => Response.json({ code: "234567" }, { status: 201 }));
    const env = { COUNTER: null, ROOM: ns, ALLOWED_ORIGINS: "https://dualbeat-303.vercel.app" };
    const res = await handler.fetch(
      new Request("https://worker.test/room", {
        method: "POST",
        body: "{}",
        headers: { Origin: "https://evil.example" },
      }),
      env,
    );
    expect(res.status).toBe(403);
    expect(ns.getCalled).toBe(false); // origin gate BEFORE stub resolution
  });

  it("returns 204 with the preflight headers for OPTIONS /room", async () => {
    const { ns } = makeStubNamespace(() => Response.json({ code: "234567" }, { status: 201 }));
    const env = { COUNTER: null, ROOM: ns, ALLOWED_ORIGINS: "" };
    const res = await handler.fetch(
      new Request("https://worker.test/room", {
        method: "OPTIONS",
        headers: {
          Origin: "https://dualbeat-303.vercel.app",
          "Access-Control-Request-Method": "POST",
        },
      }),
      env,
    );
    expect(res.status).toBe(204);
    expect(res.headers.get("Access-Control-Allow-Methods")).toContain("POST");
    expect(res.headers.get("Access-Control-Allow-Methods")).toContain("OPTIONS");
    expect(res.headers.get("Access-Control-Max-Age")).toBe("600");
  });
});

describe("worker GET /room/:code/ws — rewrite-proof stub assertions", () => {
  it("a valid code reaches the DO at /ws with Upgrade headers intact, and the DO's status is returned", async () => {
    // In workerd the DO returns 101 + `webSocket` (Response.webSocket is a
    // Worker-only field, not constructable in undici). The test asserts the
    // REWRITE, not the socket field: the DO received /ws with the Upgrade
    // headers intact, and the Worker returns the DO's status unchanged.
    const { ns, calls } = makeStubNamespace(() => {
      const r = new Response(null, { status: 200 });
      Object.defineProperty(r, "status", { value: 101 });
      return r;
    });
    const env = { COUNTER: null, ROOM: ns, ALLOWED_ORIGINS: "" };
    const res = await handler.fetch(
      new Request("https://worker.test/room/234567/ws", {
        headers: {
          Upgrade: "websocket",
          Connection: "upgrade",
          "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
          "Sec-WebSocket-Version": "13",
        },
      }),
      env,
    );
    expect(res.status).toBe(101); // the DO's status, relayed unchanged
    expect(calls).toHaveLength(1);
    const c = calls[0]!;
    expect(c.url).toBe("https://do/ws");
    expect(c.method).toBe("GET");
    // The upgrade headers ride through the rewrite
    expect(c.headers.get("Upgrade")).toBe("websocket");
    expect(c.headers.get("Connection")).toBe("upgrade");
    expect(c.headers.get("Sec-WebSocket-Key")).toBe("dGhlIHNhbXBsZSBub25jZQ==");
    expect(c.headers.get("Sec-WebSocket-Version")).toBe("13");
  });

  it("a well-formed unused code still reaches the DO (which answers 404)", async () => {
    const { ns, calls } = makeStubNamespace(() =>
      new Response("room not found", { status: 404 }),
    );
    const env = { COUNTER: null, ROOM: ns, ALLOWED_ORIGINS: "" };
    const res = await handler.fetch(
      new Request("https://worker.test/room/234567/ws", {
        headers: { Upgrade: "websocket" },
      }),
      env,
    );
    expect(res.status).toBe(404);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://do/ws");
  });

  it("a malformed code (wrong length) is 400 with the stub untouched", async () => {
    const { ns, calls } = makeStubNamespace(() =>
      new Response("should not happen", { status: 500 }),
    );
    const env = { COUNTER: null, ROOM: ns, ALLOWED_ORIGINS: "" };
    const res = await handler.fetch(
      new Request("https://worker.test/room/abc/ws", {
        headers: { Upgrade: "websocket" },
      }),
      env,
    );
    expect(res.status).toBe(400);
    expect(calls).toHaveLength(0); // the DO was never resolved
    expect(await res.json()).toEqual({ error: "invalid room code" });
  });

  it("a malformed code (excluded character) is 400 with the stub untouched", async () => {
    const { ns, calls } = makeStubNamespace(() =>
      new Response("should not happen", { status: 500 }),
    );
    const env = { COUNTER: null, ROOM: ns, ALLOWED_ORIGINS: "" };
    const res = await handler.fetch(
      new Request("https://worker.test/room/ABCDE0/ws", {
        headers: { Upgrade: "websocket" },
      }),
      env,
    );
    expect(res.status).toBe(400);
    expect(calls).toHaveLength(0);
  });
});

describe("worker cross-origin WS-upgrade refusal (T5 integration)", () => {
  it("a hand-constructed Upgrade request from a foreign origin is NOT a 101", async () => {
    // The DO stub is set up to answer 101 for the ROOM namespace — but
    // /room/:code/ws refuses the origin gate BEFORE stub resolution, so the
    // test asserts that the Worker's own handler returns 403, not 101.
    const { ns, calls } = makeStubNamespace(() => new Response(null, { status: 101 }));
    const env = {
      COUNTER: null,
      ROOM: ns,
      ALLOWED_ORIGINS: "https://dualbeat-303.vercel.app",
    };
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
      env,
    );
    // Status must NOT be 101 — the origin gate refuses first.
    expect(res.status).not.toBe(101);
    expect(res.status).toBe(403);
    expect(calls).toHaveLength(0); // the DO was never resolved
  });
});
