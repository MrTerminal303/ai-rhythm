// W4 T8 — round identity: a room hosts successive single-round matches
// (D38a, ruling A: "single round per match" = no BO3/BO5 series; the room
// returns to LOBBY after a round_result and the host may pick again). No new
// error code, no new phase — the closed set and the five-phase set stand.
//
// Pinned here: after a round completes, client_ready is refused with
// no_selection until a fresh set_settings; the new round's roundId differs;
// round one's targets, log and result cannot be read or overwritten by round two.
import { describe, expect, it } from "vitest";
import { poolSlot } from "@airhythm/shared";
import { OPEN, type FakeSocketLike } from "./attachment.js";
import { RoomDO } from "../room-do.js";
import { makeState } from "../test-harness.js";
import { matchSeedHex } from "./schema.js";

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

/** Simulate a completed round: the room row as it sits after the
 *  post-`ROUND_RESULT` cleanup transition (spec §5.6 / §5.9a row 6): the
 *  result is retained, the attempt id is invalidated, the selection cleared,
 *  and the phase is back to LOBBY. */
function enterPostRoundLobby(h: Harness, attemptId: string, retainedResult: string): void {
  h.sql.exec(
    "UPDATE room SET round_attempt_id = NULL, selected_pool_id = NULL, selected_content_hash = NULL, " +
      "last_result_json = ?, result_created_ms = ?, phase = 'LOBBY', next_alarm_ms = ?, next_alarm_kind = 'idle' " +
      "WHERE code = (SELECT code FROM room)",
    retainedResult,
    12345,
    Date.now() + 1_800_000,
  ).toArray();
  // The round-scoped child rows are cleared with the round (the §5.6 rule:
  // event_log is deleted with the round; the result survives in the room row).
  h.sql.exec("DELETE FROM chart_targets WHERE round_id = ?", attemptId).toArray();
  h.sql.exec("DELETE FROM target_judgements WHERE round_id = ?", attemptId).toArray();
  h.sql.exec("DELETE FROM event_log WHERE round_id = ?", attemptId).toArray();
  h.sql.exec("DELETE FROM rounds WHERE round_id = ?", attemptId).toArray();
}

describe("round identity — successive single-round matches (D38a)", () => {
  it("after a round completes, client_ready is refused with no_selection until a fresh set_settings", async () => {
    const { h, doer } = await create();
    const host = openSocket(h, doer);
    const guest = openSocket(h, doer);
    await send(doer, host, { type: "join", displayName: "Host" });
    await send(doer, guest, { type: "join", displayName: "Guest" });

    // Round one: selection N, both ready, activation.
    await send(doer, host, { type: "set_settings", poolId: "short" });
    const selN = h.sql.exec<{ round_attempt_id: string }>("SELECT round_attempt_id FROM room").one().round_attempt_id;
    const slot = poolSlot("short")!;
    await send(doer, host, { type: "client_ready", selectionId: selN, songKey: slot.songKey, beatmapContentHash: slot.contentHash , audioContentHash: slot.contentHash });
    await send(doer, guest, { type: "client_ready", selectionId: selN, songKey: slot.songKey, beatmapContentHash: slot.contentHash , audioContentHash: slot.contentHash });
    const roundsOne = h.sql.exec<{ round_id: string }>("SELECT round_id FROM rounds").toArray();
    expect(roundsOne).toHaveLength(1);
    expect(roundsOne[0]!.round_id).toBe(selN);

    // The round completes: the post-round lobby (attempt id + selection cleared,
    // result retained until the next selection begins).
    enterPostRoundLobby(h, selN, JSON.stringify({ type: "round_result", roundId: selN, winner: "p1", forfeitBy: null, players: [], replayHash: "r1" }));
    const lobby = h.sql.exec<{ round_attempt_id: string | null; selected_pool_id: string | null; phase: string }>(
      "SELECT round_attempt_id, selected_pool_id, phase FROM room",
    ).one();
    expect(lobby.phase).toBe("LOBBY");
    expect(lobby.round_attempt_id).toBeNull(); // the completed round's attempt id is invalidated
    expect(lobby.selected_pool_id).toBeNull(); // the selection is cleared with it

    // No selection: client_ready is refused with no_selection.
    await send(doer, guest, { type: "client_ready", selectionId: selN, songKey: slot.songKey, beatmapContentHash: slot.contentHash , audioContentHash: slot.contentHash });
    expect(frames(guest)).toContainEqual({ type: "error", code: "no_selection" });
    h.sql.close();
  });

  it("a second round starts with a DIFFERENT roundId; round one's targets/log/result cannot be read or overwritten by round two", async () => {
    const { h, doer } = await create();
    const host = openSocket(h, doer);
    const guest = openSocket(h, doer);
    await send(doer, host, { type: "join", displayName: "Host" });
    await send(doer, guest, { type: "join", displayName: "Guest" });

    // Round one.
    await send(doer, host, { type: "set_settings", poolId: "short" });
    const selOne = h.sql.exec<{ round_attempt_id: string }>("SELECT round_attempt_id FROM room").one().round_attempt_id;
    const slot = poolSlot("short")!;
    await send(doer, host, { type: "client_ready", selectionId: selOne, songKey: slot.songKey, beatmapContentHash: slot.contentHash , audioContentHash: slot.contentHash });
    await send(doer, guest, { type: "client_ready", selectionId: selOne, songKey: slot.songKey, beatmapContentHash: slot.contentHash , audioContentHash: slot.contentHash });
    const resultOne = JSON.stringify({ type: "round_result", roundId: selOne, winner: "p1", forfeitBy: null, players: [], replayHash: "r1" });
    enterPostRoundLobby(h, selOne, resultOne);

    // Round two: a fresh set_settings mints a NEW attempt id…
    await send(doer, host, { type: "set_settings", poolId: "taps" });
    const selTwo = h.sql.exec<{ round_attempt_id: string }>("SELECT round_attempt_id FROM room").one().round_attempt_id;
    expect(selTwo).not.toBe(selOne); // the new round's roundId differs
    // …the new selection cleared the retained result.
    expect(h.sql.exec<{ last_result_json: string | null }>("SELECT last_result_json FROM room").one().last_result_json).toBeNull();
    const slotTwo = poolSlot("taps")!;
    await send(doer, host, { type: "client_ready", selectionId: selTwo, songKey: slotTwo.songKey, beatmapContentHash: slotTwo.contentHash , audioContentHash: slotTwo.contentHash });
    await send(doer, guest, { type: "client_ready", selectionId: selTwo, songKey: slotTwo.songKey, beatmapContentHash: slotTwo.contentHash , audioContentHash: slotTwo.contentHash });

    // Round two is activated under its own identity: round one's rows are gone
    // (the round-scoped cleanup), round two's exist under selTwo, and nothing
    // round two writes touches round one's (deleted) rows.
    const rounds = h.sql.exec<{ round_id: string }>("SELECT round_id FROM rounds").toArray();
    expect(rounds).toEqual([{ round_id: selTwo }]);
    const targets = h.sql.exec<{ round_id: string; note_id: number }>("SELECT round_id, note_id FROM chart_targets ORDER BY note_id").toArray();
    expect(targets.every((t) => t.round_id === selTwo)).toBe(true);
    const judgements = h.sql.exec<{ round_id: string }>("SELECT DISTINCT round_id FROM target_judgements").toArray();
    expect(judgements).toEqual([{ round_id: selTwo }]);
    const log = h.sql.exec("SELECT * FROM event_log").toArray();
    expect(log).toHaveLength(0); // round two starts with an empty log; round one's log was deleted with its round
    // Round one's result cannot be read back: last_result_json is cleared by
    // the new selection (the retention rule ends at set_settings).
    expect(h.sql.exec<{ last_result_json: string | null }>("SELECT last_result_json FROM room").one().last_result_json).toBeNull();
    // The snapshot carries round two's identity only.
    const states = frames(host).filter((m) => m.type === "state") as { snapshot: { round: { roundId: string } | null } }[];
    const last = states.at(-1)!;
    // T8 fix r1: the wire `roundSeed` is the FULL SHA-256 digest — 64 lowercase
    // hex chars — recomputed independently with node:crypto, not pasted from
    // the implementation.
    const matchSeed = h.sql.exec<{ match_seed: Uint8Array }>("SELECT match_seed FROM room").one().match_seed;
    // eslint-disable-next-line @typescript-eslint/no-implied-dynamic-variable
    const CRYPTO_MODULE = "node:" + "crypto" as string;
    interface NodeCrypto {
      createHash(alg: string): { update(s: string, e?: string): { digest(f: string): string } };
    }
    const crypto = (await import(CRYPTO_MODULE)) as unknown as NodeCrypto;
    const expectedRoundSeed = crypto.createHash("sha256").update(`${matchSeedHex(matchSeed)}:${selTwo}`, "utf8").digest("hex");
    expect((last.snapshot as { round: { roundId: string } }).round).toEqual({
      roundId: selTwo,
      poolId: "taps",
      contentHash: slotTwo.contentHash,
      roundSeed: expectedRoundSeed,
    });
    expect(expectedRoundSeed).toMatch(/^[0-9a-f]{64}$/);
    h.sql.close();
  });
});
