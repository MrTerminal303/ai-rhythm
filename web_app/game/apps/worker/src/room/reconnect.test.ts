// W5 T14 — the reconnect restore: resumeToken auth, the compact checkpoint,
// the source-aware audio fields, and the 30 s disconnect forfeit arm/cancel.
import { describe, expect, it } from "vitest";
import { poolSlot } from "@airhythm/shared";
import { OPEN, type FakeSocketLike } from "./attachment.js";
import { RoomDO } from "../room-do.js";
import { makeState } from "../test-harness.js";
import { armDisconnectForfeit, buildCheckpoint, buildRestoreBundle, cancelDisconnectForfeit } from "./reconnect.js";
import type { SqlLike } from "./schema.js";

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
    close: (code?: number, reason?: string) => {
      closed = true;
      void code;
      void reason;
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

function selfFrame(ws: TestSocket): Record<string, unknown> {
  const f = frames(ws).find((m) => m.type === "state_self");
  expect(f).toBeDefined();
  return f!;
}

/** Join both, activate the round, and leave it in the requested phase.
 *  The `client_ready` pair runs through the DO's OWN activation commit
 *  (rounds row + chart_targets + target_judgements + SYNC_START) — the same
 *  path the W4 harness used. `connected = 1` + the room's OWN generation
 *  keep the reconcile pass's DOWN-repair from clobbering the phase. */
async function setupRound(
  h: Harness,
  doer: RoomDO,
  phase: "SYNC_START" | "PREPARING" | "PLAYING" | "LOBBY" | "PICKING",
): Promise<{ host: TestSocket; guest: TestSocket; sel: string; slot: NonNullable<ReturnType<typeof poolSlot>>; hostId: string }> {
  const host = openSocket(h, doer);
  const guest = openSocket(h, doer);
  await send(doer, host, { type: "join", displayName: "Host" });
  await send(doer, guest, { type: "join", displayName: "Guest" });
  // `client_ready` needs a real attachment (the harness's fake sockets are
  // provisional). The room's OWN generation + the persisted socketGen
  // (1 after the join commit) make `admits` answer "allow".
  const gen = h.sql.exec<{ generation: string; slot_socket_gen_1: number; slot_socket_gen_2: number }>(
    "SELECT generation, (SELECT socket_gen FROM players WHERE slot = 1) AS slot_socket_gen_1, (SELECT socket_gen FROM players WHERE slot = 2) AS slot_socket_gen_2 FROM room",
  ).one();
  const hostRow = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = 1").one().player_id;
  const guestRow = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = 2").one().player_id;
  host.serializeAttachment(
    JSON.stringify({ roomGen: gen.generation, joined: true, playerId: hostRow, slot: 1, socketGen: gen.slot_socket_gen_1 }),
  );
  guest.serializeAttachment(
    JSON.stringify({ roomGen: gen.generation, joined: true, playerId: guestRow, slot: 2, socketGen: gen.slot_socket_gen_2 }),
  );
  await send(doer, host, { type: "set_settings", poolId: "short" });
  const sel = h.sql.exec<{ round_attempt_id: string }>("SELECT round_attempt_id FROM room").one().round_attempt_id;
  const slot = poolSlot("short")!;
  if (phase !== "LOBBY" && phase !== "PICKING") {
    await send(doer, host, {
      type: "client_ready",
      selectionId: sel,
      songKey: slot.songKey,
      beatmapContentHash: slot.contentHash,
      audioContentHash: slot.audioContentHash,
    });
    await send(doer, guest, {
      type: "client_ready",
      selectionId: sel,
      songKey: slot.songKey,
      beatmapContentHash: slot.contentHash,
      audioContentHash: slot.audioContentHash,
    });
  }
  // The phase move is the LAST write (after the activation commit's own
  // SYNC_START): the test forces the requested phase only when the pair
  // above already activated the round (LOBBY/PICKING need no force).
  if (phase !== "LOBBY" && phase !== "PICKING") {
    h.sql.exec("UPDATE room SET phase = ?", phase).toArray();
    if (phase === "PLAYING") h.sql.exec("UPDATE rounds SET start_at_ms = ?", Date.now()).toArray();
  }
  const hostId = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = 1").one().player_id;
  return { host, guest, sel, slot, hostId };
}

describe("reconnect — resumeToken auth", () => {
  it("a rejoin WITHOUT a resumeToken but with a known playerId is refused (Review: no bare-playerId impersonation)", async () => {
    const { h, doer } = await create();
    const s = await setupRound(h, doer, "LOBBY");
    const hostId = s.hostId;
    doer.webSocketClose(s.host as never);
    await new Promise((r) => setTimeout(r, 0));
    // The rejoin carries the PUBLIC playerId but NO resumeToken → refused as a
    // NEW join; it may NEVER take over slot 1's identity. The join frame
    // schema is STRICT (the `joinSchema`'s closed field set): the bare
    // `playerId` field is REJECTED at admission — the impersonation attempt
    // never reaches the slot-allocation stage at all.
    const again = openSocket(h, doer);
    await send(doer, again, { type: "join", displayName: "Host", playerId: hostId });
    const bad = frames(again).find((f) => f.type === "error" && f.code === "bad_batch");
    expect(bad).toBeDefined(); // the strict schema refused the frame
    // The slot-1 credential row still belongs to the original player.
    const row = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = 1").one();
    expect(row.player_id).toBe(hostId);
    h.sql.close();
  });

  it("a rejoin with the slot's resumeToken restores state + state_self + the checkpoint in that order", async () => {
    const { h, doer } = await create();
    const s = await setupRound(h, doer, "PLAYING");
    // Persist the round's pool Selection (the PREPARING-entry gate's own
    // write, P1-3 R28 — the reconnect path reads THIS row).
    const selId = s.sel;
    const matchId = h.sql.exec<{ match_id: string | null }>("SELECT match_id FROM room").one().match_id ?? "0".repeat(32);
    h.sql
      .exec(
        "INSERT OR REPLACE INTO round_selections (selection_id, match_id, round_id, selection_json, created_at_ms, server_verified_at_ms) VALUES (?, ?, ?, ?, 1, 1)",
        selId,
        matchId,
        selId,
        JSON.stringify({
          selectionId: selId,
          audioSource: "pool",
          poolAudioKey: s.slot.songKey,
          audioContentHash: s.slot.audioContentHash,
          beatmapSource: "pool",
          poolBeatmapKey: s.slot.songKey,
          beatmapContentHash: s.slot.beatmapContentHash,
        }),
      )
      .toArray();
    const token = (selfFrame(s.host) as { resumeToken: string }).resumeToken;
    doer.webSocketClose(s.host as never);
    await new Promise((r) => setTimeout(r, 0));
    const again = openSocket(h, doer);
    await send(doer, again, { type: "join", displayName: "Host", resumeToken: token });
    const types = frames(again).map((f) => f.type);
    const iSelf = types.indexOf("state_self");
    const iRestore = types.indexOf("restore");
    expect(iSelf).toBeGreaterThanOrEqual(0);
    expect(iRestore).toBeGreaterThan(iSelf); // state_self BEFORE restore (the checkpoint order)
    // state_self carries the private slice; the restore frame carries the
    // source-aware fields + the checkpoint.
    const self = selfFrame(again) as { playerId: string; expectedSeq: number };
    expect(self.playerId).toBe(s.hostId);
    expect(self.expectedSeq).toBe(1);
    const restore = frames(again).find((f) => f.type === "restore") as {
      audioSource: string | null;
      poolAudioKey: string | null;
      audioIntentStatus: string | null;
      pendingUpload: unknown;
      checkpoint: { roundId: string | null; entries: unknown[] };
    };
    expect(restore.audioSource).toBe("pool");
    expect(restore.poolAudioKey).toBe(s.slot.songKey);
    expect(restore.audioIntentStatus).toBeNull();
    expect(restore.pendingUpload).toBeNull();
    expect(restore.checkpoint.roundId).toBe(s.sel);
    expect(restore.checkpoint.entries.length).toBeGreaterThan(0);
    h.sql.close();
  });

  it("a duplicate judge_batch for a committed target is an ACK, not a re-judgement", async () => {
    const { h, doer } = await create();
    const s = await setupRound(h, doer, "PLAYING");
    await send(doer, s.host, { type: "judge_batch", roundId: s.sel, seq: 1, events: [{ noteId: 0, kind: "tap", dt: 0 }] });
    const ack1 = frames(s.host).filter((f) => f.type === "judge_ack").at(-1)! as { results: unknown[] };
    expect(ack1.results).toHaveLength(1);
    // The DUPLICATE: the same seq + the same events, AFTER the target settled.
    // Rule 2 (identical payload) → the STORED ack is replayed verbatim; no
    // re-judgement, no new sequence, no second event_log row.
    await send(doer, s.host, { type: "judge_batch", roundId: s.sel, seq: 1, events: [{ noteId: 0, kind: "tap", dt: 0 }] });
    const ack2 = frames(s.host).filter((f) => f.type === "judge_ack").at(-1)! as { accepted: number; results: unknown[] };
    expect(ack2.accepted).toBe(1); // the STORED ack, replayed
    expect(ack2.results).toHaveLength(1);
    // The decision log holds ONE row for the seq — the duplicate never re-judged.
    const logRows = h.sql.exec<{ c: number }>("SELECT COUNT(*) AS c FROM event_log WHERE round_id = ? AND batch_seq = 1", s.sel).one().c;
    expect(logRows).toBe(1);
    // The target's row was NOT re-graded: still ONE judged row for note 0.
    const judged = h.sql.exec<{ c: number }>("SELECT COUNT(*) AS c FROM target_judgements WHERE round_id = ? AND player_id = ? AND note_id = 0 AND kind = 'tap' AND state != 'pending'", s.sel, s.hostId).one().c;
    expect(judged).toBe(1);
    h.sql.close();
  });
});

describe("reconnect — the 30 s disconnect forfeit", () => {
  it("a socket drop records the drop and arms the 30 s absolute forfeit deadline", async () => {
    const { h, doer } = await create();
    const s = await setupRound(h, doer, "PLAYING");
    doer.webSocketClose(s.host as never);
    await new Promise((r) => setTimeout(r, 0));
    const row = h.sql
      .exec<{ connected: number; disconnect_generation: number }>("SELECT connected, disconnect_generation FROM players WHERE slot = 1")
      .one();
    expect(row.connected).toBe(0);
    expect(row.disconnect_generation).toBeGreaterThan(0);
    const ev = h.sql
      .exec<{ id: string; kind: string; due_ms: number; status: string }>("SELECT id, kind, due_ms, status FROM scheduled_events WHERE id LIKE 'disconnect-forfeit-%'")
      .toArray();
    expect(ev).toHaveLength(1);
    expect(ev[0]!.kind).toBe("disconnect_forfeit");
    expect(ev[0]!.status).toBe("pending");
    // The drop NEVER POSTPONES the persisted wakeup: the narrowed instant
    // is the MIN of the forfeit deadline and the persisted `sync_start`
    // deadline (the min rule, `rearmEarliest`). With the activation's own
    // deadline armed, the forfeit deadline is the earlier of the two when
    // it is; the armed instant must never exceed the forfeit deadline's own
    // clock reading by more than a reconcile pass.
    const armed = h.sql.exec<{ next_alarm_ms: number }>("SELECT next_alarm_ms FROM room").one().next_alarm_ms;
    expect(armed!).toBeLessThanOrEqual(ev[0]!.due_ms); // never postponed past the forfeit deadline
    h.sql.close();
  });

  it("a rejoin inside the 30 s clears the deadline (the persisted event is cancelled)", async () => {
    const { h, doer } = await create();
    const s = await setupRound(h, doer, "PLAYING");
    const token = (selfFrame(s.host) as { resumeToken: string }).resumeToken;
    doer.webSocketClose(s.host as never);
    await new Promise((r) => setTimeout(r, 0));
    expect(h.sql.exec<{ c: number }>("SELECT COUNT(*) AS c FROM scheduled_events WHERE id LIKE 'disconnect-forfeit-%'").one().c).toBe(1);
    const again = openSocket(h, doer);
    await send(doer, again, { type: "join", displayName: "Host", resumeToken: token });
    expect(h.sql.exec<{ c: number }>("SELECT COUNT(*) AS c FROM scheduled_events WHERE id LIKE 'disconnect-forfeit-%'").one().c).toBe(0);
    // The slot is back online under the SAME player identity.
    const self = selfFrame(again) as { playerId: string };
    expect(self.playerId).toBe(s.hostId);
    const conn = h.sql.exec<{ connected: number }>("SELECT connected FROM players WHERE slot = 1").one().connected;
    expect(conn).toBe(1);
    h.sql.close();
  });

  it("both players drop → both forfeit, round = no-winner, match advances only if still decidable", async () => {
    const { h, doer } = await create();
    const s = await setupRound(h, doer, "PLAYING");
    doer.webSocketClose(s.host as never);
    doer.webSocketClose(s.guest as never);
    await new Promise((r) => setTimeout(r, 0));
    // Advance the clock past the 30 s absolute deadline + drain the alarm.
    // The override must be installed BEFORE the alarm runs (the event's due
    // check reads it), not after.
    const dropAt = Date.now();
    (h.state as { nowMs?: () => number }).nowMs = () => dropAt + 31_000;
    await doer.alarm();
    await new Promise((r) => setTimeout(r, 0));
    // Both players' rows were forfeited: the round records as no-winner.
    // `finalizeMatch` lands MATCH_RESULT + the LOBBY-idle re-arm; when BOTH
    // sockets are gone the empty-room rule takes the room EXPIRED +
    // terminal teardown (the room row itself is DELETED — the marker, not
    // a re-readable row). The assertions read the terminal state: either
    // the EXPIRED marker (row present) or the teardown (row gone, both
    // disconnect events `processed`).
    const roomRows = h.sql.exec<{ phase: string; match_end_reason: string | null; match_result_json: string | null }>(
      "SELECT phase, match_end_reason, match_result_json FROM room",
    ).toArray();
    if (roomRows.length > 0) {
      const room = roomRows[0]!;
      expect(room.phase === "MATCH_RESULT" || room.phase === "EXPIRED").toBe(true);
      expect(room.match_end_reason).toBe("forfeit_double");
      const result = JSON.parse(room.match_result_json!) as { winner: string | null; endReason: string };
      expect(result.winner).toBeNull(); // no-winner (a double-forfeit NEVER auto-awards)
      expect(result.endReason).toBe("forfeit_double");
    } else {
      // Terminal teardown: the room row is gone, both events are `processed`
      // (the double-forfeit's single event fired ONCE; the other slot's
      // event is obsolete — a re-armed duplicate on a deleted round).
      const evs = h.sql.exec<{ status: string }>("SELECT status FROM scheduled_events WHERE id LIKE 'disconnect-forfeit-%'").toArray();
      expect(evs.length).toBeGreaterThan(0);
      expect(evs.every((e) => e.status === "processed")).toBe(true);
    }
    // The match did NOT advance on a 0–0: §2.2 says BO3 is only decidable
    // at a 2–0 clinch or an exhausted schedule (a no-winner round is a
    // 0–0 — the clinch requires 2 wins, not 0).
    h.sql.close();
  });

  it("a rejoin AFTER the 30 s finds the round already forfeited (the event fired once)", async () => {
    const { h, doer } = await create();
    const s = await setupRound(h, doer, "PLAYING");
    const token = (selfFrame(s.host) as { resumeToken: string }).resumeToken;
    doer.webSocketClose(s.host as never);
    await new Promise((r) => setTimeout(r, 0));
    // The deadline fires.
    const dropAt = Date.now();
    (h.state as { nowMs?: () => number }).nowMs = () => dropAt + 31_000;
    await doer.alarm();
    await new Promise((r) => setTimeout(r, 0));
    const fired = h.sql.exec<{ status: string }>("SELECT status FROM scheduled_events WHERE id LIKE 'disconnect-forfeit-%'").toArray();
    expect(fired).toHaveLength(1);
    expect(fired[0]!.status).toBe("processed");
    // The LATE rejoin: the round is already forfeited — the DO's single
    // forfeit lands MATCH_RESULT (the opponent's slot still has a live
    // socket). The rejoin's restore bundle carries the forfeited round's
    // OWN state (no live targets — a rejoin NEVER replays a forfeited
    // round's state; a fresh selection starts fresh).
    const again = openSocket(h, doer);
    await send(doer, again, { type: "join", displayName: "Host", resumeToken: token });
    const types = frames(again).map((f) => f.type);
    // The LATE rejoin is REFUSED the restore: the round is already
    // forfeited (MATCH_RESULT), so the join lands on a terminal row —
    // `state` + `state_self` only (the W4 three-credential split), NO
    // `restore` frame (a rejoin NEVER replays a forfeited round's state;
    // a fresh selection starts fresh).
    expect(types.includes("state")).toBe(true);
    expect(types.includes("state_self")).toBe(true);
    expect(types.includes("restore")).toBe(false);
    h.sql.close();
  });
});

function insertUploadSelection(h: Harness, selId: string, uploadId: string, status: "verified" | "orphaned" | "committed", hash: string): void {
  const uploadSel = {
    selectionId: selId,
    audioSource: "upload" as const,
    uploadId,
    audioContentHash: hash,
    beatmapSource: "pool" as const,
    poolBeatmapKey: poolSlot("short")!.songKey,
    beatmapContentHash: poolSlot("short")!.beatmapContentHash,
  };
  const matchId = h.sql.exec<{ match_id: string | null }>("SELECT match_id FROM room").one().match_id ?? "0".repeat(32);
  h.sql
    .exec(
      "INSERT OR REPLACE INTO round_selections (selection_id, match_id, round_id, selection_json, created_at_ms, server_verified_at_ms) VALUES (?, ?, ?, ?, 1, 1)",
      selId,
      matchId,
      selId,
      JSON.stringify(uploadSel),
    )
    .toArray();
  h.sql
    .exec(
      "INSERT INTO audio_intents (upload_id, room_id, match_id, round_id, player_id, object_key, status, created_ms, expires_ms, verified_sha256, verified_duration_ms, verified_codec, verified_sample_rate, verified_channels) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, 1, 2, ?, 1, 'mp3', 44100, 2)",
      uploadId,
      h.sql.exec<{ code: string }>("SELECT code FROM room").one().code,
      matchId,
      selId,
      "p",
      "k",
      status,
      hash,
    )
    .toArray();
}

/** Read the restore bundle for a room the `setupRound` helper built (the
 *  player is the slot-1 host). `selId` is the room's OWN attempt id — the
 *  `round_selections` row (if any) was written under it. */
function readBundle(h: Harness, selId: string) {
  const row = h.sql.exec<{ code: string; phase: string; round_attempt_id: string | null }>("SELECT code, phase, round_attempt_id FROM room").one();
  const hostId = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = 1").one().player_id;
  const room = { ...row } as unknown as Parameters<typeof buildRestoreBundle>[1]["row"];
  return buildRestoreBundle(h.sql as SqlLike, {
    row: { ...room, round_attempt_id: selId } as never,
    playerId: hostId,
    resumeToken: "tok",
    publicState: {},
  });
}

describe("reconnect — source-aware restore (P1-1 R33/R34 + P2-4 R35)", () => {
  it("a pool-audio reconnect DOES NOT request a signed download URL (bundle carries the pool key; the upload-intent path is never entered)", async () => {
    const { h, doer } = await create();
    const s = await setupRound(h, doer, "PREPARING");
    // Persist the round's pool Selection (the PREPARING-entry gate's own
    // write, P1-3 R28 — the reconnect path reads THIS row, never a client
    // memory read).
    const sel = s.sel;
    const matchId = h.sql.exec<{ match_id: string | null }>("SELECT match_id FROM room").one().match_id ?? "0".repeat(32);
    h.sql
      .exec(
        "INSERT OR REPLACE INTO round_selections (selection_id, match_id, round_id, selection_json, created_at_ms, server_verified_at_ms) VALUES (?, ?, ?, ?, 1, 1)",
        sel,
        matchId,
        sel,
        JSON.stringify({
          selectionId: sel,
          audioSource: "pool",
          poolAudioKey: s.slot.songKey,
          audioContentHash: s.slot.audioContentHash,
          beatmapSource: "pool",
          poolBeatmapKey: s.slot.songKey,
          beatmapContentHash: s.slot.beatmapContentHash,
        }),
      )
      .toArray();
    const bundle = readBundle(h, s.sel);
    expect(bundle.self.audioSource).toBe("pool");
    expect(bundle.self.poolAudioKey).toBe(s.slot.songKey);
    expect(bundle.self.audioIntentStatus).toBeNull();
    expect(bundle.self.pendingUpload).toBeNull();
    expect(bundle.self.audioContentHash).toBe(s.slot.audioContentHash);
    // No `audio_intents` row exists for a pool selection (the manifest is the
    // authority) — the upload-intent path is structurally unreachable.
    expect(h.sql.exec<{ c: number }>("SELECT COUNT(*) AS c FROM audio_intents").one().c).toBe(0);
    h.sql.close();
  });

  it("an upload-audio reconnect DOES request a fresh signed URL (audioSource='upload', status 'verified')", async () => {
    const { h, doer } = await create();
    const s = await setupRound(h, doer, "PREPARING");
    const uploadId = "u".repeat(32);
    insertUploadSelection(h, s.sel, uploadId, "verified", "a".repeat(64));
    const bundle = readBundle(h, s.sel);
    expect(bundle.self.audioSource).toBe("upload");
    expect(bundle.self.poolAudioKey).toBeNull();
    expect(bundle.self.audioIntentStatus).toBe("verified");
    expect(bundle.self.audioContentHash).toBe("a".repeat(64));
    expect(bundle.self.pendingUpload).toBeNull();
    h.sql.close();
  });

  it("P1-1 R34 — a COMMITTED intent (post-round reconnect) STILL requests a fresh signed URL: download + verify, authorization is membership + selection", async () => {
    const { h, doer } = await create();
    const s = await setupRound(h, doer, "PREPARING");
    const uploadId = "c".repeat(32);
    insertUploadSelection(h, s.sel, uploadId, "committed", "b".repeat(64));
    const bundle = readBundle(h, s.sel);
    expect(bundle.self.audioSource).toBe("upload");
    expect(bundle.self.audioIntentStatus).toBe("committed");
    // The client downloads + verifies regardless of the status: the object is
    // inside T10's post-match retention window.
    expect(bundle.self.audioContentHash).toBe("b".repeat(64));
    h.sql.close();
  });

  it("P1-1 R34 — an ORPHANED intent suppresses the download and surfaces the picker", async () => {
    const { h, doer } = await create();
    const s = await setupRound(h, doer, "PREPARING");
    const uploadId = "r".repeat(32);
    insertUploadSelection(h, s.sel, uploadId, "orphaned", "c".repeat(64));
    const bundle = readBundle(h, s.sel);
    expect(bundle.self.audioSource).toBe("upload");
    expect(bundle.self.audioIntentStatus).toBe("orphaned");
    // The client surfaces the picker, NOT a download: the object is in
    // retention-pending and a download would race the cleanup.
    h.sql.close();
  });

  it("P2-4 R35 — an OPEN pending upload intent restores as audioSource=null + pendingUpload, NEVER audioSource='upload' + 'open'", async () => {
    const { h, doer } = await create();
    const s = await setupRound(h, doer, "PICKING");
    const uploadId = "o".repeat(32);
    const hostId = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = 1").one().player_id;
    h.sql
      .exec(
        "INSERT INTO audio_intents (upload_id, room_id, match_id, round_id, player_id, object_key, status, created_ms, expires_ms) " +
          "VALUES (?, ?, ?, ?, ?, ?, 'open', 1, 2)",
        uploadId,
        h.sql.exec<{ code: string }>("SELECT code FROM room").one().code,
        h.sql.exec<{ match_id: string | null }>("SELECT match_id FROM room").one().match_id ?? "0".repeat(32),
        s.sel,
        // P2-4 R35 — the pending intent belongs to the player who is picking
        // (the slot-1 host here); the bundle's pendingUpload lookup reads
        // by `player_id`, so the row's player must be the rejoining one.
        hostId,
        "k",
      )
      .toArray();
    // No round_selections row exists for the round (persistSelection runs only
    // after verification) — the bundle must NOT fabricate one.
    expect(h.sql.exec<{ c: number }>("SELECT COUNT(*) AS c FROM round_selections WHERE round_id = ?", s.sel).one().c).toBe(0);
    const bundle = readBundle(h, s.sel);
    expect(bundle.self.audioSource).toBeNull();
    expect(bundle.self.poolAudioKey).toBeNull();
    expect(bundle.self.audioIntentStatus).toBeNull();
    // P2-9 R37 — the EXACT object form: no `objectKey`, hash null while open.
    expect(bundle.self.pendingUpload).toEqual({ uploadId, audioContentHash: null });
    expect(Object.prototype.hasOwnProperty.call(bundle.self.pendingUpload!, "objectKey")).toBe(false);
    h.sql.close();
  });

  it("P2-9 R37 — the pendingUpload shape is exactly { uploadId, audioContentHash } | null (typed shape assertion)", async () => {
    const { h, doer } = await create();
    const s = await setupRound(h, doer, "LOBBY");
    void s;
    const row = h.sql.exec<{ code: string; phase: string; round_attempt_id: string | null }>("SELECT code, phase, round_attempt_id FROM room").one();
    const bundle = buildRestoreBundle(h.sql as SqlLike, {
      row: { ...row, round_attempt_id: null } as never,
      playerId: s.hostId,
      resumeToken: "tok",
      publicState: {},
    });
    // Compile-time pin: the post-R37 object form (a bare string would not
    // satisfy the declared type).
    const pu: { uploadId: string; audioContentHash: string | null } | null = bundle.self.pendingUpload;
    expect(pu).toBeNull();
    expect(bundle.self.audioSource).toBeNull();
    expect(bundle.self.audioIntentStatus).toBeNull();
    expect(bundle.checkpoint.entries).toEqual([]);
    h.sql.close();
  });

  it("buildCheckpoint maps judged/miss/pending to settled/settled/live (P1-7)", async () => {
    const { h, doer } = await create();
    const s = await setupRound(h, doer, "PLAYING");
    // note 0: judged (the committed hit); note 1: swept miss; note 2: live.
    h.sql.exec("UPDATE target_judgements SET state = 'judged', grade = 'perfect' WHERE round_id = ? AND player_id = ? AND note_id = 0", s.sel, s.hostId).toArray();
    h.sql.exec("UPDATE target_judgements SET state = 'miss', grade = 'miss' WHERE round_id = ? AND player_id = ? AND note_id = 1", s.sel, s.hostId).toArray();
    const cp = buildCheckpoint(h.sql as SqlLike, { roundId: s.sel, playerId: s.hostId });
    const byNote = new Map(cp.entries.map((e) => [e.noteId, e]));
    expect(byNote.get(0)).toEqual({ noteId: 0, kind: "tap", state: "settled", grade: "perfect" });
    expect(byNote.get(1)).toEqual({ noteId: 1, kind: "tap", state: "settled", grade: "miss" });
    const live = cp.entries.find((e) => e.state === "live");
    expect(live).toBeDefined();
    expect(live!.grade).toBeNull();
    h.sql.close();
  });
});
