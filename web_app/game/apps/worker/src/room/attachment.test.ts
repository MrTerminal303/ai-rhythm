// W4 T7 — attachment shape guard, routing, and the liveness predicate (one definition).
// Test-only socket fakes: `readyState` mirrors the platform constants imported below.
// A CLOSING handle is NEVER live (spec §5.3) — tests use symbolic values, not bare numbers.
import { describe, expect, it } from "vitest";
import { OPEN, CLOSING } from "./attachment.js";
import {
  type Attachment,
  type FakeSocketLike,
  admits,
  isEligible,
  parseAttachment,
} from "./attachment.js";

// A socket in the tests: `att` is what `ws.getAttachment()` returns (the
// serialized attachment — `parseAttachment` is what turns it back),
// `readyState` mirrors the platform handle. `sent`/`closed` capture
// side effects — a test-only extension, so the local type extends
// `FakeSocketLike` instead of the production interface.
type TestSocket = FakeSocketLike & { sent: string[] };

function socket(att: unknown, readyState: number, opts?: { closed?: boolean }): TestSocket {
  const sent: string[] = [];
  return {
    id: "s",
    readyState,
    sent,
    getAttachment: () => att,
    serializeAttachment: (a: unknown) => JSON.stringify(a),
    send: (m: string) => {
      sent.push(m);
    },
    close: () => {
      if (opts) opts.closed = true;
    },
  };
}


const slotGen = (current: Record<1 | 2, number | null>) => (slot: 1 | 2) => current[slot];

describe("parseAttachment — the shape guard", () => {
  it("a provisional {roomGen, joined:false} parses", () => {
    expect(parseAttachment({ roomGen: "g1", joined: false })).toEqual<Attachment>({
      roomGen: "g1",
      joined: false,
    });
  });

  it("missing roomGen → null", () => {
    expect(parseAttachment({ joined: false })).toBeNull();
    expect(parseAttachment(null)).toBeNull();
    expect(parseAttachment("junk")).toBeNull();
  });

  it("joined:true without playerId/slot/socketGen → null", () => {
    expect(parseAttachment({ roomGen: "g1", joined: true })).toBeNull();
    expect(parseAttachment({ roomGen: "g1", joined: true, playerId: "p" })).toBeNull();
    expect(parseAttachment({ roomGen: "g1", joined: true, playerId: "p", slot: 1 })).toBeNull();
  });

  it("a full joined attachment parses", () => {
    expect(parseAttachment({ roomGen: "g1", joined: true, playerId: "p", slot: 2, socketGen: 3 })).toEqual({
      roomGen: "g1",
      joined: true,
      playerId: "p",
      slot: 2,
      socketGen: 3,
    });
  });
});

describe("admits — the routing helper", () => {
  it("a provisional socket admits ONLY `join`", () => {
    const prov = socket({ roomGen: "g1", joined: false }, OPEN);
    expect(admits(parseAttachment(prov.getAttachment()), "g1", slotGen({ 1: 0, 2: 0 }))).toBe("join-only");
    // any non-join message against this socket → the caller rejects it; the helper says
    // "join-only", so a `judge_batch` is not admissible:
    expect(admits(parseAttachment({ roomGen: "g1", joined: false }), "g1", slotGen({ 1: 0, 2: 0 }))).toBe(
      "join-only",
    );
  });

  it("a joined, CURRENT socket admits normal messages", () => {
    const j = socket(
      { roomGen: "g1", joined: true, playerId: "p", slot: 1, socketGen: 2 },
      OPEN,
    );
    expect(admits(parseAttachment(j.getAttachment()), "g1", slotGen({ 1: 2, 2: 0 }))).toBe("allow");
  });

  it("a socket with an OLDER socketGen is refused (replaced-socket rule)", () => {
    const old = socket(
      { roomGen: "g1", joined: true, playerId: "p", slot: 1, socketGen: 1 },
      OPEN,
    );
    expect(admits(parseAttachment(old.getAttachment()), "g1", slotGen({ 1: 2, 2: 0 }))).toBe("none");
  });

  it("a socket whose roomGen differs is refused", () => {
    const stale = socket(
      { roomGen: "g0", joined: true, playerId: "p", slot: 1, socketGen: 1 },
      OPEN,
    );
    expect(admits(parseAttachment(stale.getAttachment()), "g1", slotGen({ 1: 1, 2: 0 }))).toBe("none");
  });

  it("a CLOSING socket's attachment still admits — STATE is isEligible's job, not the router's", () => {
    // The router is generation-scoped; the handle state (CLOSING) is the
    // liveness clause `isEligible` guards (the "state clause" test below
    // already proves a CLOSING socket is not eligible for broadcast).
    const closing = socket(
      { roomGen: "g1", joined: true, playerId: "p", slot: 1, socketGen: 2 },
      CLOSING,
    );
    expect(admits(parseAttachment(closing.getAttachment()), "g1", slotGen({ 1: 2, 2: 0 }))).toBe("allow");
  });

  it("an unparseable attachment is refused", () => {
    const bad = socket({ roomGen: "g1", joined: true }, OPEN);
    expect(admits(parseAttachment(bad.getAttachment()), "g1", slotGen({ 1: 2, 2: 0 }))).toBe("none");
  });
});

describe("isEligible — THE liveness predicate (shared with recipients)", () => {
  it("a joined current socket in OPEN is eligible", () => {
    const ws = socket({ roomGen: "g2", joined: true, playerId: "p", slot: 1, socketGen: 2 }, OPEN);
    expect(isEligible(ws, 1, { generation: "g2" }, slotGen({ 1: 2, 2: 0 }))).toBe(true);
  });

  it("a CLOSING socket in the CURRENT generation is NOT eligible (state clause)", () => {
    const ws = socket({ roomGen: "g2", joined: true, playerId: "p", slot: 1, socketGen: 2 }, CLOSING);
    expect(isEligible(ws, 1, { generation: "g2" }, slotGen({ 1: 2, 2: 0 }))).toBe(false);
  });

  it("a REPLACED socket (same generation, older socketGen) is NOT eligible", () => {
    const ws = socket({ roomGen: "g2", joined: true, playerId: "p", slot: 1, socketGen: 1 }, OPEN);
    expect(isEligible(ws, 1, { generation: "g2" }, slotGen({ 1: 2, 2: 0 }))).toBe(false);
  });

  it("a provisional socket is NEVER eligible (no slot of its own)", () => {
    const ws = socket({ roomGen: "g2", joined: false }, OPEN);
    expect(isEligible(ws, 1, { generation: "g2"}, slotGen({ 1: 2, 2: 0 }))).toBe(false);
  });

  it("an attachment with the OTHER slot's socketGen is not eligible for THIS slot", () => {
    const ws = socket({ roomGen: "g2", joined: true, playerId: "p", slot: 2, socketGen: 1 }, OPEN);
    expect(isEligible(ws, 1, { generation: "g2" }, slotGen({ 1: 2, 2: 1 }))).toBe(false);
  });
});
