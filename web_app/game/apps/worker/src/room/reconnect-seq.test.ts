// W4 T9 — reconnect sequence agreement: `state_self.expectedSeq` and the
// `seq_gap` error's `expectedSeq` are ONE quantity (the next seq the sender
// owes), computed from the PERSISTED sequence, so a reconnect before/after a
// selection agrees with what the gap check will answer.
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

const expectedSeqOf = (ws: TestSocket) =>
  (frames(ws).find((m) => m.type === "state_self") as { expectedSeq: number } | undefined)?.expectedSeq;

/** Join both, activate over the short pool, force the phase. */
async function setup(
  h: Harness,
  doer: RoomDO,
  phase: "LOBBY" | "SYNC_START" | "PLAYING",
): Promise<{ host: TestSocket; guest: TestSocket; sel: string; hostId: string; guestId: string }> {
  const host = openSocket(h, doer);
  const guest = openSocket(h, doer);
  await send(doer, host, { type: "join", displayName: "Host" });
  await send(doer, guest, { type: "join", displayName: "Guest" });
  await send(doer, host, { type: "set_settings", poolId: "short" });
  const sel = h.sql.exec<{ round_attempt_id: string }>("SELECT round_attempt_id FROM room").one().round_attempt_id;
  const slot = poolSlot("short")!;
  if (phase !== "LOBBY") {
    await send(doer, host, { type: "client_ready", selectionId: sel, songKey: slot.songKey, beatmapContentHash: slot.contentHash , audioContentHash: slot.contentHash });
    await send(doer, guest, { type: "client_ready", selectionId: sel, songKey: slot.songKey, beatmapContentHash: slot.contentHash , audioContentHash: slot.contentHash });
    h.sql.exec("UPDATE room SET phase = ?", phase).toArray();
    if (phase === "PLAYING") h.sql.exec("UPDATE rounds SET start_at_ms = ?", Date.now()).toArray();
  }
  const hostId = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = 1").one().player_id;
  const guestId = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = 2").one().player_id;
  return { host, guest, sel, hostId, guestId };
}

/** Reconnect a player: drop the socket, rejoin with the resume token. */
async function reconnect(
  h: Harness,
  doer: RoomDO,
  ws: TestSocket,
  slot: 1 | 2,
): Promise<TestSocket> {
  doer.webSocketClose(ws as never);
  await new Promise((r) => setTimeout(r, 0)); // the close handler is chained
  const token = (frames(ws).find((m) => m.type === "state_self") as { resumeToken: string }).resumeToken;
  const again = openSocket(h, doer);
  await send(doer, again, { type: "join", displayName: "again", resumeToken: token });
  void slot;
  return again;
}

describe("reconnect-seq — expectedSeq is the persisted next seq, and seq_gap agrees", () => {
  it("complete round N, start a FRESH selection, reconnect before either client_ready → expectedSeq === 1 (not round N's last_seq + 1)", async () => {
    const { h, doer } = await create();
    // Round N: activated, two committed batches on the host.
    let s = await setup(h, doer, "PLAYING");
    h.sql.exec("UPDATE rounds SET start_at_ms = ?", Date.now()).toArray();
    await send(doer, s.host, { type: "judge_batch", roundId: s.sel, seq: 1, events: [{ noteId: 0, kind: "tap", dt: 0 }] });
    h.sql.exec("UPDATE rounds SET start_at_ms = ?", Date.now() - 500).toArray();
    await send(doer, s.host, { type: "judge_batch", roundId: s.sel, seq: 2, events: [{ noteId: 1, kind: "tap", dt: 0 }] });
    expect(h.sql.exec<{ last_seq: number | null }>("SELECT last_seq FROM players WHERE player_id = ?", s.hostId).one().last_seq).toBe(2);
    // The result deadline clears round N; a FRESH selection begins.
    h.sql.exec("UPDATE room SET round_attempt_id = NULL, phase = 'LOBBY'").toArray();
    await send(doer, s.host, { type: "set_settings", poolId: "short" }); // fresh attempt, NOT activated
    const freshSel = h.sql.exec<{ round_attempt_id: string }>("SELECT round_attempt_id FROM room").one().round_attempt_id;
    expect(freshSel).not.toBe(s.sel);
    // Reconnect before either client_ready: the sequence space is FRESH.
    const host2 = await reconnect(h, doer, s.host, 1);
    expect(expectedSeqOf(host2)).toBe(1); // not round N's last_seq + 1 (= 3)
    void freshSel;
    h.sql.close();
  });

  it("mid-round reconnect → expectedSeq === max(last_seq, 0) + 1", async () => {
    const { h, doer } = await create();
    const s = await setup(h, doer, "PLAYING");
    h.sql.exec("UPDATE rounds SET start_at_ms = ?", Date.now()).toArray();
    await send(doer, s.host, { type: "judge_batch", roundId: s.sel, seq: 1, events: [{ noteId: 0, kind: "tap", dt: 0 }] });
    await send(doer, s.host, { type: "judge_batch", roundId: s.sel, seq: 2, events: [] });
    const host2 = await reconnect(h, doer, s.host, 1);
    expect(expectedSeqOf(host2)).toBe(3); // max(last_seq=2, 0) + 1
    h.sql.close();
  });

  it("a pre-start forfeit leaves the next selection at 1", async () => {
    const { h, doer } = await create();
    // No round was ever activated: the selection exists (set_settings) but the
    // guest's wrong-hash forfeit cancels it — the next selection starts fresh.
    const host = openSocket(h, doer);
    const guest = openSocket(h, doer);
    await send(doer, host, { type: "join", displayName: "Host" });
    await send(doer, guest, { type: "join", displayName: "Guest" });
    await send(doer, host, { type: "set_settings", poolId: "short" });
    const sel = h.sql.exec<{ round_attempt_id: string }>("SELECT round_attempt_id FROM room").one().round_attempt_id;
    const slot = poolSlot("short")!;
    // Case 3 (no opponent matched): the host's own wrong hash cancels.
    const wrongHash = {
      type: "client_ready",
      selectionId: sel,
      songKey: slot.songKey,
      beatmapContentHash: "0".repeat(64),
      audioContentHash: "0".repeat(64),
    };
    await send(doer, host, wrongHash);
    await new Promise((r) => setTimeout(r, 20));
    await send(doer, host, wrongHash);
    await new Promise((r) => setTimeout(r, 20));
    expect(h.sql.exec<{ round_attempt_id: string | null }>("SELECT round_attempt_id FROM room").one().round_attempt_id).toBeNull();
    // The next selection: a fresh attempt, never activated → seq 1.
    await send(doer, host, { type: "set_settings", poolId: "short" });
    const host2 = await reconnect(h, doer, host, 1);
    expect(expectedSeqOf(host2)).toBe(1);
    h.sql.close();
  });

  it("the seq_gap error's expectedSeq agrees with state_self's in every case", async () => {
    const { h, doer } = await create();
    const s = await setup(h, doer, "PLAYING");
    // A fresh mid-round reconnect's state_self says "next is 1" (no batches
    // yet) — and a gap to seq 3 answers expectedSeq 1, the SAME number.
    const host2 = await reconnect(h, doer, s.host, 1);
    const selfSeq = expectedSeqOf(host2);
    expect(selfSeq).toBe(1); // no committed batch yet
    await doer.webSocketMessage(host2 as never, JSON.stringify({ type: "judge_batch", roundId: s.sel, seq: 3, events: [] }) as never);
    const gap = frames(host2).find((m) => m.type === "error" && m.code === "seq_gap") as { expectedSeq: number } | undefined;
    expect(gap).toBeDefined();
    expect(gap!.expectedSeq).toBe(selfSeq); // agreement

    // After committing seq 1: state_self on a FRESH reconnect says 2, and the
    // gap (seq 4) answers 2.
    await doer.webSocketMessage(host2 as never, JSON.stringify({ type: "judge_batch", roundId: s.sel, seq: 1, events: [] }) as never);
    const host3 = await reconnect(h, doer, host2, 1);
    const selfSeq2 = expectedSeqOf(host3);
    expect(selfSeq2).toBe(2);
    await doer.webSocketMessage(host3 as never, JSON.stringify({ type: "judge_batch", roundId: s.sel, seq: 4, events: [] }) as never);
    const gap2 = frames(host3).find((m) => m.type === "error" && m.code === "seq_gap") as { expectedSeq: number } | undefined;
    expect(gap2).toBeDefined();
    expect(gap2!.expectedSeq).toBe(selfSeq2); // agreement
    h.sql.close();
  });
});
