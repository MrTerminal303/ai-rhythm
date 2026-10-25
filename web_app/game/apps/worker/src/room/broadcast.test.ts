// W4 T7 — broadcast recipient filter, unit level, with a CLOSING socket present.
// The single predicate `isEligible` (attachment.ts) is what keeps a replaced
// or half-closed socket out of `state` — roomGen alone is NOT enough.
import { describe, expect, it } from "vitest";
import { type FakeSocketLike } from "./attachment.js";
import { CLOSING, OPEN, recipients } from "./broadcast.js";

function socket(att: unknown, readyState: number): FakeSocketLike {
  return {
    id: "s",
    readyState,
    getAttachment: () => att,
    serializeAttachment: (a: unknown) => JSON.stringify(a),
    send: () => {},
    close: () => {},
  };
}

const slotGen = (current: Record<1 | 2, number | null>) => (slot: 1 | 2) => current[slot];

describe("recipients — the single liveness filter", () => {
  it("a CLOSING socket from the previous generation receives nothing; joined current sockets do", () => {
    const mine = socket({ roomGen: "g2", joined: true, playerId: "p1", slot: 1, socketGen: 2 }, OPEN);
    const stale = socket({ roomGen: "g1", joined: true, playerId: "p1", slot: 1, socketGen: 1 }, CLOSING);
    const prov = socket({ roomGen: "g2", joined: false }, OPEN);
    expect(recipients([mine, stale, prov], "g2", slotGen({ 1: 2, 2: 0 }))).toEqual([mine]);
  });

  it("a CURRENT-generation socket in CLOSING is not a recipient (the state clause alone rejects it)", () => {
    const closing = socket({ roomGen: "g2", joined: true, playerId: "p1", slot: 1, socketGen: 2 }, CLOSING);
    expect(recipients([closing], "g2", slotGen({ 1: 2, 2: 0 }))).toEqual([]);
  });

  it("a REPLACED socket in the SAME generation receives nothing (roomGen matches, socketGen is older)", () => {
    const old = socket({ roomGen: "g2", joined: true, playerId: "p1", slot: 1, socketGen: 1 }, OPEN);
    const now = socket({ roomGen: "g2", joined: true, playerId: "p1", slot: 1, socketGen: 2 }, OPEN);
    expect(recipients([old, now], "g2", slotGen({ 1: 2, 2: 0 }))).toEqual([now]);
  });

  it("both live slots are recipients when both sockets are current", () => {
    const a = socket({ roomGen: "g2", joined: true, playerId: "p1", slot: 1, socketGen: 1 }, OPEN);
    const b = socket({ roomGen: "g2", joined: true, playerId: "p2", slot: 2, socketGen: 3 }, OPEN);
    expect(recipients([a, b], "g2", slotGen({ 1: 1, 2: 3 }))).toEqual([a, b]);
  });

  it("an unparseable attachment is filtered out", () => {
    const bad = socket({ roomGen: "g2", joined: true, playerId: "p1" }, OPEN);
    const good = socket({ roomGen: "g2", joined: true, playerId: "p2", slot: 2, socketGen: 1 }, OPEN);
    expect(recipients([bad, good], "g2", slotGen({ 1: null, 2: 1 }))).toEqual([good]);
  });
});
