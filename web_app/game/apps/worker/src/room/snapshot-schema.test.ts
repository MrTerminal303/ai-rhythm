// W7 FIX-LOOP R1 (I2 seam) — the client-bound `state` snapshot round-trip: the
// REAL producers (RoomDO.snapshot() and reconcile.snapshotOf()) must emit a
// frame the client's STRICT `serverMessageSchema` (the `state` variant)
// accepts. I2.4 made `players[].energy` REQUIRED in the schema; both producers
// omitted the column, so every live state frame failed safeParse → onStatus
// ("error") — the exact I1-class misfire this wave was meant to fix.
import { describe, expect, it } from "vitest";
import { serverMessageSchema } from "@airhythm/shared";
import { RoomDO } from "../room-do.js";
import { makeState } from "../test-harness.js";
import { type FakeSocketLike } from "./attachment.js";
import { reconcilePhase, type ReconcileDeps } from "./reconcile.js";
import type { SqlLike } from "./schema.js";

type Harness = ReturnType<typeof makeState>;
type TestSocket = FakeSocketLike & { sent: string[]; closed: boolean };

function makeSocket(): TestSocket {
  let closed = false;
  let attachment: string | undefined;
  const sent: string[] = [];
  return {
    id: "s",
    readyState: 1 /* OPEN */,
    sent,
    get closed() {
      return closed;
    },
    getAttachment: () => attachment,
    serializeAttachment: (a: unknown) => {
      attachment = String(a);
      return String(a);
    },
    send: (m: string) => {
      sent.push(m);
    },
    close: () => {
      closed = true;
    },
  };
}

const lastStateFrame = (ws: TestSocket) => {
  for (let k = ws.sent.length - 1; k >= 0; k--) {
    const f = JSON.parse(ws.sent[k]!) as { type?: string };
    if (f.type === "state") return f as unknown as Record<string, unknown>;
  }
  return null;
};

describe("state snapshot round-trip — the strict schema (I2 seam)", () => {
  it("DO producer: a live `state` frame (join's post-commit broadcast) safeParses and carries the DB energy", async () => {
    const h = makeState();
    const doer = new RoomDO(h.state as never, {});
    const res = await doer.fetch(new Request("https://do/create", { method: "POST" }));
    expect(res.status).toBe(201);
    const ws = makeSocket();
    doer.acceptSocket(ws as never);
    await doer.webSocketMessage(ws as never, JSON.stringify({ type: "join", displayName: "Host" }) as never);

    // The post-commit join broadcast is a REAL producer output (RoomDO.snapshot()).
    let frame = lastStateFrame(ws);
    expect(frame).not.toBeNull();
    let parsed = serverMessageSchema.safeParse(frame);
    expect(parsed.success).toBe(true);

    const hostId = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = 1").one().player_id;
    h.sql.exec("UPDATE players SET energy = ? WHERE player_id = ?", 55, hostId).toArray();

    // `set_settings` commits + broadcastState — a FRESH RoomDO.snapshot()
    // output that re-reads the players rows (energy is untouched by the
    // selection commit's ready/aggregates reset).
    await doer.webSocketMessage(ws as never, JSON.stringify({ type: "set_settings", poolId: "short" }) as never);
    frame = lastStateFrame(ws);
    expect(frame).not.toBeNull();
    parsed = serverMessageSchema.safeParse(frame);
    expect(parsed.success).toBe(true);
    const snap = parsed.data as { snapshot?: { players?: { energy?: number }[] } };
    expect(snap.snapshot?.players?.[0]?.energy).toBe(55); // the DB column value

    h.sql.close();
  });

  it("reconcile producer: snapshotOf()'s broadcastState snapshot safeParses and carries the DB energy", async () => {
    // Real room + players rows (the same create/join path as the sibling
    // suites), then force a PICKING→PREPARING transition whose effect is a
    // broadcastState carrying snapshotOf() — the reconcile producer's output.
    const h = makeState();
    const doer = new RoomDO(h.state as never, {});
    const res = await doer.fetch(new Request("https://do/create", { method: "POST" }));
    expect(res.status).toBe(201);
    const host = makeSocket();
    const guest = makeSocket();
    doer.acceptSocket(host as never);
    doer.acceptSocket(guest as never);
    const send = async (ws: TestSocket, msg: unknown) => doer.webSocketMessage(ws as never, JSON.stringify(msg) as never);
    await send(host, { type: "join", displayName: "Host" });
    await send(guest, { type: "join", displayName: "Guest" });
    await send(host, { type: "set_settings", poolId: "short" });

    const T0 = 1_000_000;
    // PICKING attempt 2 past its deadline → the PREPARING transition
    // (reconcile.test.ts's W5 T5 row); the effect is a broadcastState.
    h.sql.exec(
      "UPDATE room SET phase = 'PICKING', picker_slot = 1, pick_attempt_number = 2, " +
        "pick_attempt_started_ms = ?, pick_attempt_deadline_ms = ? WHERE code = ?",
      T0,
      T0,
      "234567",
    ).toArray();
    h.sql.exec("UPDATE players SET energy = ? WHERE slot = 1", 55).toArray();

    const deps: ReconcileDeps = {
      db: h.sql as unknown as SqlLike,
      storage: h.state.storage as unknown as ReconcileDeps["storage"],
      sockets: () => [],
      now: T0,
      code: "234567",
      generation: h.sql.exec<{ generation: string }>("SELECT generation FROM room").one().generation,
      slotSocketGen: () => null,
    };
    const r = await reconcilePhase(deps);
    const eff = r.effects.find((e) => e.kind === "broadcastState");
    expect(eff?.kind).toBe("broadcastState");
    expect(eff).toBeDefined();

    // The delivered wire frame is `{ type: "state", snapshot }` — parse the
    // snapshot through the client's strict schema exactly as the connection
    // layer does (safeParse failure → onStatus("error")).
    const frame = { type: "state", snapshot: eff!.snapshot };
    const parsed = serverMessageSchema.safeParse(frame);
    if (!parsed.success) throw new Error("zod issues: " + JSON.stringify(parsed.error.issues));
    const snap = parsed.data as { snapshot?: { players?: { slot?: string; energy?: number }[] } };
    expect(snap.snapshot?.players?.find((p) => p?.slot === "p1")?.energy).toBe(55);

    h.sql.close();
  });
});
