import { describe, expect, it } from "vitest";
import { originAllowed } from "./origin.js";

// A browser cannot forge `Origin` (same-origin policy on the sender side), so the
// negative path is safe to exercise here under node.
const ALLOWED = "https://dualbeat-303.vercel.app,http://localhost:3000";
const W = "https://worker.test";

const req = (path: string, origin?: string) =>
  new Request(`${W}${path}`, origin === undefined ? {} : { headers: { Origin: origin } });

describe("originAllowed", () => {
  it("accepts an exact allowlisted origin", () => {
    expect(originAllowed(req("/room", "https://dualbeat-303.vercel.app"), ALLOWED)).toBe(true);
    expect(originAllowed(req("/room", "http://localhost:3000"), ALLOWED)).toBe(true);
  });

  it("rejects a foreign origin", () => {
    expect(originAllowed(req("/room", "https://evil.example"), ALLOWED)).toBe(false);
  });

  it("rejects the suffix spoof (exact match, no wildcards)", () => {
    expect(originAllowed(req("/room", "https://dualbeat-303.vercel.app.evil.example"), ALLOWED)).toBe(false);
    // substring tricks that are not the exact token
    expect(originAllowed(req("/room", "http://localhost:30000"), ALLOWED)).toBe(false);
  });

  it("rejects a scheme or port mismatch with a matching host", () => {
    // same host, different scheme
    expect(originAllowed(req("/room", "http://dualbeat-303.vercel.app"), ALLOWED)).toBe(false);
    // same scheme, different port
    expect(originAllowed(req("/room", "http://localhost:3001"), ALLOWED)).toBe(false);
  });

  it("allows a missing Origin (the smoke-script contract: curl/undici send none)", () => {
    expect(originAllowed(req("/room"), ALLOWED)).toBe(true);
  });

  it("short-circuits same-origin against the request's OWN origin, as scheme://host:port", () => {
    const allowed = "https://unrelated.example"; // NOT the request's host
    expect(originAllowed(req("/room", W), allowed)).toBe(true);
    // Port-qualified: the default port (443 for https) is omitted from .origin,
    // but a non-default port (8787) IS part of the request's own origin — the
    // same-origin short-circuit compares full scheme://host:port, not host.
    const r80 = new Request("https://worker.test:443/room", {});
    expect(originAllowed(r80, allowed)).toBe(true); // missing Origin → smoke-script contract
    const r8787 = new Request("https://worker.test:8787/room", {});
    expect(originAllowed(r8787, "https://unrelated.example")).toBe(true); // missing Origin again
    // …and it DOES short-circuit against its own port-qualified origin:
    expect(
      originAllowed(new Request("https://worker.test:8787/room", { headers: { Origin: "https://worker.test:8787" } }), "https://unrelated.example"),
    ).toBe(true);
  });

  it("same-origin short-circuit never matches on host alone (different port)", () => {
    const allowed = "https://unrelated.example";
    const r = new Request("https://worker.test:8787/room", { headers: { Origin: "https://worker.test" } });
    // request origin scheme://host:port = https://worker.test:8787 ≠ the allowlisted entry
    // and ≠ the Origin header → false, proving the comparison is full-origin, not host
    expect(originAllowed(r, allowed)).toBe(false);
  });

  it("trims entries and tolerates empty slots", () => {
    const allowed = "  https://dualbeat-303.vercel.app , , http://localhost:3000 ";
    expect(originAllowed(req("/room", "https://dualbeat-303.vercel.app"), allowed)).toBe(true);
    expect(originAllowed(req("/room", "https://evil.example"), allowed)).toBe(false);
  });
});
