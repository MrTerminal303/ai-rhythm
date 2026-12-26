// W4 T9 — DO restart durability: rebuild the RoomDO over the SAME SQLite
// contents mid-round and the durable state must survive byte-for-byte; the
// ack-cache retry semantics (replay vs seq_conflict) must hold across the
// rebuild because they are answered from the PERSISTED rows, not memory.
//
// The harness's `node:sqlite` DB is the Durable Object's storage; a "restart"
// is a second `RoomDO` bound to the same database file. `makeState` opens an
// in-memory DB, so the restart is expressed as: the same SQL contents seen by
// a fresh DO — the rows are the contract, the DO instance is not.
import { describe, expect, it } from "vitest";
import { poolSlot } from "@airhythm/shared";
import { OPEN, type FakeSocketLike } from "./attachment.js";
import { RoomDO } from "../room-do.js";
import { makeState } from "../test-harness.js";

type Harness = ReturnType<typeof makeState>;
type TestSocket = FakeSocketLike & { sent: string[]; closed: boolean };

function makeSocket(): TestSocket {
  let att: unknown = null;
  let closed = false;
  const sent: string[] = [];
  return {
    id: "s",
    readyState: OPEN,
    sent,
    get closed() {
      return closed;
    },
    getAttachment: () => att,
    serializeAttachment: (a: unknown) => {
      att = a;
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

async function create(): Promise<{ h: Harness; doer: RoomDO }> {
  const h = makeState();
  const doer = new RoomDO(h.state as never, {});
  const res = await doer.fetch(new Request("https://do/create", { method: "POST" }));
  expect(res.status).toBe(201);
  return { h, doer };
}

function openSocket(h: Harness, doer: RoomDO): TestSocket {
  const ws = makeSocket();
  doer.acceptSocket(ws as never);
  return ws;
}

async function send(doer: RoomDO, ws: TestSocket, msg: unknown): Promise<void> {
  await doer.webSocketMessage(ws as never, JSON.stringify(msg) as never);
}

function frames(ws: TestSocket): Record<string, unknown>[] {
  return ws.sent.map((f) => JSON.parse(f) as Record<string, unknown>);
}

/** The durable mid-round state: the exact rows a restart must reproduce. */
function durableSnapshot(h: Harness) {
  const room = h.sql.exec<{ phase: string; revision: number; round_attempt_id: string; next_alarm_kind: string; next_alarm_ms: number }>(
    "SELECT phase, revision, round_attempt_id, next_alarm_kind, next_alarm_ms FROM room",
  ).one();
  const players = h.sql
    .exec<{
      player_id: string;
      score: number;
      combo: number;
      max_combo: number;
      weights_sum: number;
      last_seq: number | null;
      last_ack_seq: number | null;
      last_ack_json: string | null;
      last_ack_payload_hash: string | null;
    }>("SELECT player_id, score, combo, max_combo, weights_sum, last_seq, last_ack_seq, last_ack_json, last_ack_payload_hash FROM players ORDER BY slot")
    .toArray();
  const judgements = h.sql
    .exec<{ state: string; grade: string | null }>("SELECT state, grade FROM target_judgements ORDER BY player_id, note_id, kind")
    .toArray();
  return { room, players, judgements };
}

describe("restart — a DO rebuilt over the same SQLite contents mid-round", () => {
  it("phase, both players' target_judgements, weights_sum, combo, last_seq/last_ack_json/last_ack_payload_hash and the armed deadline all match; retries still replay / still conflict", async () => {
    const { h, doer } = await create();
    const host = openSocket(h, doer);
    const guest = openSocket(h, doer);
    await send(doer, host, { type: "join", displayName: "Host" });
    await send(doer, guest, { type: "join", displayName: "Guest" });
    await send(doer, host, { type: "set_settings", poolId: "short" });
    const sel = h.sql.exec<{ round_attempt_id: string }>("SELECT round_attempt_id FROM room").one().round_attempt_id;
    const slot = poolSlot("short")!;
    await send(doer, host, { type: "client_ready", selectionId: sel, songKey: slot.songKey, beatmapContentHash: slot.contentHash , audioContentHash: slot.contentHash });
    await send(doer, guest, { type: "client_ready", selectionId: sel, songKey: slot.songKey, beatmapContentHash: slot.contentHash , audioContentHash: slot.contentHash });
    // Mid-round: two committed batches on the host's sequence.
    h.sql.exec("UPDATE room SET phase = 'PLAYING'").toArray();
    h.sql.exec("UPDATE rounds SET start_at_ms = ?", Date.now()).toArray();
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 1, events: [{ noteId: 0, kind: "tap", dt: 0 }] });
    h.sql.exec("UPDATE rounds SET start_at_ms = ?", Date.now() - 500).toArray();
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 2, events: [{ noteId: 1, kind: "tap", dt: 0 }] });
    const before = durableSnapshot(h);
    expect(before.room.phase).toBe("PLAYING");
    expect(before.room.next_alarm_kind).toBe("sync_start"); // the armed deadline kind
    expect(before.room.next_alarm_ms).toBeGreaterThan(0);
    expect(before.players).toHaveLength(2);
    expect(before.judgements.length).toBeGreaterThan(0);

    // The restart: a fresh DO over the SAME contents. Every durable value is a
    // row, so it survives by construction — the assertion is that the LISTS
    // are complete and the retry semantics key off the PERSISTED ack cache.
    const doer2 = new RoomDO(h.state as never, {});
    const after = durableSnapshot(h);
    expect(after.room).toEqual(before.room); // phase + the armed deadline
    for (let i = 0; i < before.players.length; i++) {
      expect(after.players[i]).toEqual(before.players[i]); // weights_sum, combo, last_seq, last_ack_*
    }
    expect(after.judgements).toEqual(before.judgements); // both players' target states

    // After the restart: a same-payload retry STILL replays…
    const generation = h.sql.exec<{ generation: string }>("SELECT generation FROM room").one().generation;
    const hostWs = openSocket(h, doer2);
    hostWs.serializeAttachment(
      JSON.stringify({ roomGen: generation, joined: true, playerId: before.players[0]!.player_id, slot: 1, socketGen: 1 }),
    );
    const samePayload = { type: "judge_batch", roundId: sel, seq: 2, events: [{ noteId: 1, kind: "tap", dt: 0 }] };
    await doer2.webSocketMessage(hostWs as never, JSON.stringify(samePayload) as never);
    const acks = frames(hostWs).filter((m) => m.type === "judge_ack" && m.seq === 2);
    expect(acks).toHaveLength(1); // the stored ack, re-sent
    const stored = JSON.parse(before.players[0]!.last_ack_json!) as Record<string, unknown>;
    expect(acks[0]).toEqual(stored);
    // …and a different-payload retry STILL returns seq_conflict.
    const differentPayload = { type: "judge_batch", roundId: sel, seq: 2, events: [{ noteId: 9, kind: "tap", dt: 0 }] };
    await doer2.webSocketMessage(hostWs as never, JSON.stringify(differentPayload) as never);
    expect(frames(hostWs)).toContainEqual({ type: "error", code: "seq_conflict", roundId: sel });
    // The sequence did not advance past the pre-restart value.
    expect(h.sql.exec<{ last_seq: number }>("SELECT last_seq FROM players WHERE slot = 1").one().last_seq).toBe(2);
    h.sql.close();
  });
});
