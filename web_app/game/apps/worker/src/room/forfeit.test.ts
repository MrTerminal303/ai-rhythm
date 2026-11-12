// W4 T8 — the three forfeit cases (spec §5.9a table, normative): a
// `client_ready` hash mismatch resolves by the opponent's state, and ONLY the
// matched-opponent case persists a round_result. All three cases: a player who
// never confirmed the chart can never become the winner.
//
// Durable assertions are against the node:sqlite rows; frame assertions are
// against the fake sockets' `sent` lists.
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

function make(harnessOptions?: Parameters<typeof makeState>[0]): { h: Harness; doer: RoomDO } {
  const h = makeState(harnessOptions);
  return { h, doer: new RoomDO(h.state as never, {}) };
}

async function create(): Promise<ReturnType<typeof make>> {
  const { h, doer } = make();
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

/** The fixed constant: sha256 over the stableJson encoding of an EMPTY
 *  decision log — `[]`, computed independently with node:crypto (spec §5.6;
 *  the test-only Node boundary — production never computes it at this point). */
// eslint-disable-next-line @typescript-eslint/no-implied-dynamic-variable
const CRYPTO_MODULE = "node:" + "crypto" as string;
interface NodeCrypto {
  createHash(alg: string): { update(s: string, e?: string): { digest(f: string): string } };
}
const crypto = (await import(CRYPTO_MODULE)) as unknown as NodeCrypto;
const EMPTY_REPLAY_HASH: string = crypto.createHash("sha256").update("[]", "utf8").digest("hex");

describe("forfeit case 1 — opponent matched: ONE persisted round_result", () => {
  it("winner = opponent, forfeitBy = the mismatcher, phase ROUND_RESULT, revision bumped, replayHash = the empty-log constant", async () => {
    const { h, doer } = await create();
    const host = openSocket(h, doer);
    const guest = openSocket(h, doer);
    await send(doer, host, { type: "join", displayName: "Host" });
    await send(doer, guest, { type: "join", displayName: "Guest" });
    await send(doer, host, { type: "set_settings", poolId: "short" });
    const sel = h.sql.exec<{ round_attempt_id: string }>("SELECT round_attempt_id FROM room").one().round_attempt_id;
    const slot = poolSlot("short")!;
    // The opponent confirmed the chart with the matching hash…
    await send(doer, host, { type: "client_ready", selectionId: sel, songKey: slot.songKey, beatmapContentHash: slot.contentHash, audioContentHash: slot.audioContentHash });
    expect(h.sql.exec<{ ready: number }>("SELECT ready FROM players WHERE slot = 1").one().ready).toBe(1);
    // …then the mismatcher reports the WRONG hash.
    const revBefore = h.sql.exec<{ revision: number }>("SELECT revision FROM room").one().revision;
    const wrongHash = {
      type: "client_ready",
      selectionId: sel,
      songKey: slot.songKey,
      beatmapContentHash: "0000000000000000000000000000000000000000000000000000000000000000",
      audioContentHash: "0000000000000000000000000000000000000000000000000000000000000000",
    };
    await send(doer, guest, wrongHash);
    await new Promise((r) => setTimeout(r, 20));
    await send(doer, guest, wrongHash);
    await new Promise((r) => setTimeout(r, 20));
    // ONE persisted round_result: the winner is the matched opponent (slot 1 →
    // "p1"); the mismatcher forfeits (slot 2 → "p2").
    const row = h.sql.exec<{ last_result_json: string; result_created_ms: number; phase: string; revision: number }>(
      "SELECT last_result_json, result_created_ms, phase, revision FROM room",
    ).one();
    const result = JSON.parse(row.last_result_json) as Record<string, unknown>;
    expect(result.type).toBe("round_result");
    expect(result.roundId).toBe(sel);
    expect(result.winner).toBe("p1");
    expect(result.forfeitBy).toBe("p2");
    expect(result.replayHash).toBe(EMPTY_REPLAY_HASH); // sha256 of the empty log
    expect(result.players).toHaveLength(2);
    // Phase + revision + the result_advance deadline, all in the one commit.
    expect(row.phase).toBe("ROUND_RESULT");
    expect(row.revision).toBeGreaterThan(revBefore);
    expect(row.result_created_ms).toBeGreaterThan(0);
    const deadline = h.sql.exec<{ next_alarm_kind: string; next_alarm_ms: number }>(
      "SELECT next_alarm_kind, next_alarm_ms FROM room",
    ).one();
    expect(deadline.next_alarm_kind).toBe("result_advance");
    expect(deadline.next_alarm_ms).toBe(row.result_created_ms + 4000);
    // No rounds row: a pre-start forfeit never activates (spec §5.6).
    expect(h.sql.exec("SELECT * FROM rounds").toArray()).toHaveLength(0);
    // The result reaches the recipients after the commit.
    const hostResults = frames(host).filter((m) => m.type === "round_result");
    expect(hostResults).toHaveLength(1);
    expect(hostResults[0]!).toEqual(result);
    const guestResults = frames(guest).filter((m) => m.type === "round_result");
    expect(guestResults).toHaveLength(1);
    expect(guestResults[0]!).toEqual(result);
    h.sql.close();
  });
});

describe("forfeit case 2 — opponent joined but NOT matched: cancel, no round_result", () => {
  it("round_attempt_id NULL, selected_* NULL, revision++, state to BOTH, error{hash_mismatch} to the mismatcher, NO round_result anywhere", async () => {
    const { h, doer } = await create();
    const host = openSocket(h, doer);
    const guest = openSocket(h, doer);
    await send(doer, host, { type: "join", displayName: "Host" });
    await send(doer, guest, { type: "join", displayName: "Guest" });
    await send(doer, host, { type: "set_settings", poolId: "short" });
    const sel = h.sql.exec<{ round_attempt_id: string }>("SELECT round_attempt_id FROM room").one().round_attempt_id;
    const slot = poolSlot("short")!;
    const revBefore = h.sql.exec<{ revision: number }>("SELECT revision FROM room").one().revision;
    // The selection exists but NEITHER player confirmed the chart: the
    // mismatcher's wrong hash is the §5.9a case-2 trigger — cancel.
    const wrongHash = {
      type: "client_ready",
      selectionId: sel,
      songKey: slot.songKey,
      beatmapContentHash: "1111111111111111111111111111111111111111111111111111111111111111",
      audioContentHash: "1111111111111111111111111111111111111111111111111111111111111111",
    };
    await send(doer, guest, wrongHash);
    await new Promise((r) => setTimeout(r, 20));
    await send(doer, guest, wrongHash);
    await new Promise((r) => setTimeout(r, 20));
    const row = h.sql.exec<{
      round_attempt_id: string | null;
      selected_pool_id: string | null;
      selected_content_hash: string | null;
      revision: number;
      phase: string;
      last_result_json: string | null;
    }>("SELECT round_attempt_id, selected_pool_id, selected_content_hash, revision, phase, last_result_json FROM room").one();
    expect(row.round_attempt_id).toBeNull(); // invalidated
    expect(row.selected_pool_id).toBeNull(); // cleared
    expect(row.selected_content_hash).toBeNull(); // cleared
    expect(row.revision).toBeGreaterThan(revBefore); // a committed mutation
    expect(row.phase).toBe("LOBBY"); // stays LOBBY
    expect(row.last_result_json).toBeNull(); // NO round_result anywhere
    // The cancellation is broadcast to BOTH players (the general rule, §5.3).
    for (const ws of [host, guest]) {
      const last = frames(ws).filter((m) => m.type === "state").at(-1)!.snapshot as {
        revision: number;
        room: { selectionId: string | null; selectedPoolId: string };
      };
      expect(last.revision).toBeGreaterThan(revBefore);
      expect(last.room.selectionId).toBeNull();
      // `selectedPoolId` is a non-nullable string on the wire (the protocol
      // schema maps NULL → "") — the cleared selection is the empty string.
      expect(last.room.selectedPoolId).toBe("");
    }
    // The mismatcher alone gets the hash_mismatch error frame.
    expect(frames(guest)).toContainEqual({ type: "error", code: "hash_mismatch" });
    expect(frames(host)).not.toContainEqual(expect.objectContaining({ type: "error", code: "hash_mismatch" }));
    // The unconfirmed player's ready flag was never set.
    expect(h.sql.exec<{ ready: number }>("SELECT ready FROM players WHERE slot = 2").one().ready).toBe(0);
    h.sql.close();
  });
});

describe("forfeit case 3 — no opponent at all: cancel, no round_result", () => {
  it("the lone player's wrong hash cancels (same as case 2): no selection, no round_result, no winner", async () => {
    const { h, doer } = await create();
    const host = openSocket(h, doer);
    await send(doer, host, { type: "join", displayName: "Host" });
    await send(doer, host, { type: "set_settings", poolId: "short" });
    const sel = h.sql.exec<{ round_attempt_id: string }>("SELECT round_attempt_id FROM room").one().round_attempt_id;
    const slot = poolSlot("short")!;
    const revBefore = h.sql.exec<{ revision: number }>("SELECT revision FROM room").one().revision;
    // No opponent joined: the hash mismatch has nobody to forfeit to.
    const wrongHash = {
      type: "client_ready",
      selectionId: sel,
      songKey: slot.songKey,
      beatmapContentHash: "2222222222222222222222222222222222222222222222222222222222222222",
      audioContentHash: "2222222222222222222222222222222222222222222222222222222222222222",
    };
    await send(doer, host, wrongHash);
    await new Promise((r) => setTimeout(r, 20));
    await send(doer, host, wrongHash);
    await new Promise((r) => setTimeout(r, 20));
    const row = h.sql.exec<{ round_attempt_id: string | null; last_result_json: string | null; revision: number; phase: string }>(
      "SELECT round_attempt_id, last_result_json, revision, phase FROM room",
    ).one();
    expect(row.round_attempt_id).toBeNull();
    expect(row.last_result_json).toBeNull(); // no round_result — a never-confirmed chart never wins
    expect(row.revision).toBeGreaterThan(revBefore);
    expect(row.phase).toBe("LOBBY");
    expect(frames(host)).toContainEqual({ type: "error", code: "hash_mismatch" });
    // No winner is recorded anywhere.
    expect(h.sql.exec("SELECT * FROM rounds").toArray()).toHaveLength(0);
    h.sql.close();
  });
});

describe("host-auth — a host departure does NOT promote anyone", () => {
  it("the room idles toward expiry; the survivor sees state{phase:LOBBY, deadlineMs set}", async () => {
    const { h, doer } = await create();
    const host = openSocket(h, doer);
    const guest = openSocket(h, doer);
    await send(doer, host, { type: "join", displayName: "Host" });
    await send(doer, guest, { type: "join", displayName: "Guest" });
    const hostBefore = h.sql.exec<{ host_id: string }>("SELECT host_id FROM room").one().host_id;
    const guestRow = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = 2").one();
    expect(hostBefore).not.toBe(guestRow.player_id);
    // The host leaves: its slot goes disconnected; NO promotion happens.
    doer.webSocketClose(host as never);
    await new Promise((r) => setTimeout(r, 0)); // the close handler is chained
    const after = h.sql.exec<{ host_id: string; phase: string; next_alarm_kind: string; next_alarm_ms: number | null }>(
      "SELECT host_id, phase, next_alarm_kind, next_alarm_ms FROM room",
    ).one();
    expect(after.host_id).toBe(hostBefore); // the original host, unchanged
    expect(after.phase).toBe("LOBBY");
    expect(after.next_alarm_kind).toBe("idle"); // the room idles toward expiry
    expect(after.next_alarm_ms).not.toBeNull();
    // The survivor sees the committed state: LOBBY with a deadline.
    const last = frames(guest).filter((m) => m.type === "state").at(-1)!.snapshot as {
      room: { phase: string };
      deadlineMs: number | null;
    };
    expect(last.room.phase).toBe("LOBBY");
    expect(last.deadlineMs).not.toBeNull();
    h.sql.close();
  });
});
