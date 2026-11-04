import { describe, expect, it } from "vitest";
import { corsHeaders, preflightHeaders } from "./cors.js";

// Header helpers ONLY — this file never constructs a Request. The foreign-origin
// WebSocket-upgrade refusal is a Worker-route behaviour, tested in index.test.ts.
const ALLOWED = "https://dualbeat-303.vercel.app,http://localhost:3000";

describe("preflightHeaders", () => {
  it("carries every Access-Control-* name", () => {
    const h = preflightHeaders("https://dualbeat-303.vercel.app", ALLOWED);
    expect(h.get("Access-Control-Allow-Origin")).toBe("https://dualbeat-303.vercel.app");
    expect(h.get("Access-Control-Allow-Methods")).toContain("POST");
    expect(h.get("Access-Control-Allow-Headers")!.toLowerCase()).toContain("content-type");
    expect(h.get("Access-Control-Max-Age")).toBe("600");
    expect(h.get("Vary")).toBe("Origin");
    expect(h.get("Access-Control-Allow-Credentials")).toBeNull(); // W4 sends no cookies
  });

  it("gives a non-allowlisted origin NO Access-Control-Allow-Origin", () => {
    const h = preflightHeaders("https://evil.example", ALLOWED);
    expect(h.get("Access-Control-Allow-Origin")).toBeNull();
    expect(h.get("Vary")).toBe("Origin");
  });

  it("gives a missing origin NO Access-Control-Allow-Origin", () => {
    const h = preflightHeaders(null, ALLOWED);
    expect(h.get("Access-Control-Allow-Origin")).toBeNull();
    expect(h.get("Vary")).toBe("Origin");
  });
});

describe("corsHeaders", () => {
  it("reflects only an exact allowlisted origin", () => {
    const h = corsHeaders("https://dualbeat-303.vercel.app", ALLOWED);
    expect(h.get("Access-Control-Allow-Origin")).toBe("https://dualbeat-303.vercel.app");
    expect(h.get("Vary")).toBe("Origin");
  });

  it("cannot echo an unapproved origin (non-member yields no ACAO)", () => {
    const h = corsHeaders("https://evil.example", ALLOWED);
    expect(h.get("Access-Control-Allow-Origin")).toBeNull();
    expect(h.get("Vary")).toBe("Origin");
  });

  it("suffix spoof is not an allowlist member", () => {
    const h = corsHeaders("https://dualbeat-303.vercel.app.evil.example", ALLOWED);
    expect(h.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("missing origin yields no ACAO", () => {
    expect(corsHeaders(null, ALLOWED).get("Access-Control-Allow-Origin")).toBeNull();
  });
});
