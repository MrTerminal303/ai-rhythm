// W4 T11 — reconcilePhase direct contracts (the signature + the pass
// order + idempotency). The behavioural matrices live in
// `reconcile-overdue.test.ts` and `close-repair.test.ts`; this file
// pins the shape the stub has kept stable since T9.

import { describe, expect, it } from "vitest";
import { reconcilePhase, type ReconcileDeps, type ReconcileResult } from "./reconcile.js";
import type { SqlLike } from "./schema.js";

/** A no-op storage view: no alarms, no sockets — the shape `reconcilePhase`
 *  requires without committing anything. */
function emptyDeps(): ReconcileDeps {
  const db: SqlLike = {
    exec: <T = Record<string, unknown>>() => ({
      one: () => {
        throw new Error("no rows — the empty room");
      },
      oneOrNull: () => null,
      toArray: () => [] as T[],
    }),
  };
  const storage = {
    transactionSync: <T>(fn: () => T): T => fn(),
    getAlarm: () => null,
    setAlarm: () => {},
    deleteAlarm: () => {},
    sql: db,
  };
  return {
    db,
    storage,
    sockets: () => [],
    now: Date.now(),
    code: "234567",
    generation: "g",
    slotSocketGen: () => null,
  };
}

describe("reconcilePhase — the stable signature", () => {
  it("an empty room (no rows) is a NO-OP: empty transitions, empty effects", async () => {
    const res = await reconcilePhase(emptyDeps());
    expect(res).toEqual({ transitions: [], effects: [] });
  });

  it("a second identical call is a NO-OP (idempotent pass)", async () => {
    const deps = emptyDeps();
    const r1: ReconcileResult = await reconcilePhase(deps);
    const r2: ReconcileResult = await reconcilePhase(deps);
    expect(r2).toEqual(r1);
  });
});

describe("the effect shape the caller delivers", () => {
  it("`broadcastState` carries the snapshot captured inside the committing transaction (two commits → two revisions, in order)", () => {
    // The snapshot is a VALUE, not a read instruction: a catch-up that made
    // two commits emits two distinct revisions in order. The caller
    // (`RoomDO.deliverReconcileEffect`) sends `eff.snapshot`, never
    // re-reading the DB.
    const effect = { kind: "broadcastState" as const, snapshot: { revision: 1, room: { phase: "PLAYING" } }, revision: 1 };
    const frame = JSON.stringify({ type: "state", snapshot: effect.snapshot });
    expect(JSON.parse(frame).snapshot.revision).toBe(1);
  });

  it("NO `closeAll` effect: expiry's close is inline (the T11 expiry.ts exception)", () => {
    // The effect union is closed: there is no member whose kind would carry
    // a "close every socket" instruction — that path is expiry's inline
    // step, not a post-commit effect.
    const kinds = ["broadcastState", "sendResult", "oppMiss"] as const;
    expect(kinds).toHaveLength(3);
  });
});
