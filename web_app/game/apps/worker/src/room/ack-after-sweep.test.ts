// W4 T10 — the post-sweep `judge_ack` (the assertions T9 could not honestly
// make): a batch whose trailing sweep Misses an EARLIER target of the same
// sender must carry the POST-sweep committed values in the ack, not the
// pre-sweep ones. `last_ack_json` holds those same values, and a retry of the
// seq replays them identically.
//
// Setup: the host reports a LATER target (note 2, at t=1000) while the EARLIER
// target (note 0, at t=0) was never reported and is now past its deadline.
// The batch's recv time (and its trailing sweep's `now`) is anchored by
// `start_at_ms`, so the sweep fires exactly at the chosen song time.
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

function make(): { h: Harness; doer: RoomDO } {
  const h = makeState();
  return { h, doer: new RoomDO(h.state as never, {}) };
}

async function create(): Promise<ReturnType<typeof make>> {
  const { h, doer } = make();
  const res = await doer.fetch(new Request("https://do/create", { method: "POST" }));
  expect(res.status).toBe(201);
  return { h, doer };
}

async function send(doer: RoomDO, ws: TestSocket, msg: unknown): Promise<void> {
  await doer.webSocketMessage(ws as never, JSON.stringify(msg) as never);
}

function frames(ws: TestSocket): Record<string, unknown>[] {
  return ws.sent.map((f) => JSON.parse(f) as Record<string, unknown>);
}

describe("ack-after-sweep — the post-sweep values reach the wire", () => {
  it("a batch that sweeps an earlier target of the SAME sender: judge_ack.score/combo === the committed state.players[] (POST-sweep), last_ack_json holds the same values, and a retry of that seq replays them identically", async () => {
    const { h, doer } = await create();
    const host = makeSocket();
    const guest = makeSocket();
    doer.acceptSocket(host as never);
    doer.acceptSocket(guest as never);
    await send(doer, host, { type: "join", displayName: "Host" });
    await send(doer, guest, { type: "join", displayName: "Guest" });
    await send(doer, host, { type: "set_settings", poolId: "short" });
    const sel = h.sql.exec<{ round_attempt_id: string }>("SELECT round_attempt_id FROM room").one().round_attempt_id;
    const slot = poolSlot("short")!;
    await send(doer, host, { type: "client_ready", selectionId: sel, songKey: slot.songKey, beatmapContentHash: slot.contentHash , audioContentHash: slot.contentHash });
    await send(doer, guest, { type: "client_ready", selectionId: sel, songKey: slot.songKey, beatmapContentHash: slot.contentHash , audioContentHash: slot.contentHash });
    h.sql.exec("UPDATE room SET phase = 'PLAYING'").toArray();
    h.sql.exec("UPDATE rounds SET start_at_ms = 0").toArray();
    const hostId = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = 1").one().player_id;

    // The host reports note 2 (t=1000) — note 0 (t=0) was never reported and
    // is past its deadline when the batch lands. Anchor the batch's recv time
    // to song time 1200: note 0's deadline (0 + 110 + 10 + 1000 = 1120) has
    // passed, while note 2's claimed hit is only 195 ms old and remains inside
    // the bounded delivery-lag budget. The trailing sweep Misses note 0 and
    // the ack is built from the POST-sweep state.
    h.sql.exec("UPDATE rounds SET start_at_ms = ?", Date.now() - 1200).toArray();
    await send(doer, host, {
      type: "judge_batch",
      roundId: sel,
      seq: 1,
      events: [{ noteId: 2, kind: "tap", dt: 5 }],
    });
    // The committed state.players[] row for the host (POST-sweep).
    const hostPlayer = h.sql
      .exec<{ score: number; combo: number; max_combo: number }>(
        "SELECT score, combo, max_combo FROM players WHERE player_id = ?",
        hostId,
      )
      .one();
    // The judge_ack the handler sent carries the POST-sweep values — the
    // T9-only world (empty sweep) would have built the ack BEFORE the Miss,
    // so this is the assertion T9 could not honestly make.
    const ack = frames(host).find((m) => m.type === "judge_ack" && m.seq === 1) as { score: number; combo: number };
    expect(ack.score).toBe(hostPlayer.score); // POST-sweep, not pre-sweep
    expect(ack.combo).toBe(hostPlayer.combo);
    // The swept Miss is durable: note 0's row is the sweep's spelling.
    expect(
      h.sql.exec<{ state: string; grade: string }>("SELECT state, grade FROM target_judgements WHERE player_id = ? AND note_id = 0", hostId).one(),
    ).toEqual({ state: "miss", grade: "miss" });
    // `last_ack_json` holds those same POST-sweep values.
    const stored = h.sql
      .exec<{ last_ack_json: string | null; last_ack_seq: number | null }>(
        "SELECT last_ack_json, last_ack_seq FROM players WHERE player_id = ?",
        hostId,
      )
      .one();
    expect(stored.last_ack_seq).toBe(1);
    expect(JSON.parse(stored.last_ack_json!)).toEqual(ack);
    // A retry of that seq (identical payload) replays the SAME stored ack —
    // the stored one, POST-sweep values intact.
    await send(doer, host, {
      type: "judge_batch",
      roundId: sel,
      seq: 1,
      events: [{ noteId: 2, kind: "tap", dt: 5 }],
    });
    const acks = frames(host).filter((m) => m.type === "judge_ack" && m.seq === 1);
    expect(acks).toHaveLength(2);
    expect(acks[1]).toEqual(acks[0]); // the replayed stored ack, identical
    h.sql.close();
  });
});
