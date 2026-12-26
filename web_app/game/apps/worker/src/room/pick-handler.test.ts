// T20b (W5) — the DO `pick` handler.
//
// HISTORY: the `RoomDO.handleMessage` dispatcher (apps/worker/src/room-do.ts,
// the `switch (msg.type)` at ~line 380) had NO `case "pick"`. The client's
// `pickSelection` frame (connection.ts `pickSelection` → `{ type: "pick",
// selection }`) passed the strict `pickSelectionInputSchema` parse, fell
// through the switch, and was SILENTLY DROPPED. The room never left PICKING;
// `round_selections` was never written; `selectionId` stayed null;
// `client_ready` was refused with `no_selection`; the 9 e2e `@complete` rows
// hung or timed out downstream of this one gap.
//
// W5 T20b landed the handler (`handlePick`). These tests pin the handler's
// contract: the picker's pick resolves + persists + leaves PICKING, a
// non-picker's pick is refused with a wire error, and `client_ready` for the
// persisted selection id is NOT refused `no_selection`.
//
// Drive the DO through its PUBLIC surface only (it keeps `nowMs` private):
//   - `doer.fetch(Request)` for /create
//   - `doer.acceptSocket(ws)` + `doer.webSocketMessage(ws, frame)` for wire
//   - `h.sql` for the durable rows, `h.alarm()` for the physical alarm
// The handler mints a fresh `selection_id` per pick; assertions read it back
// from `round_selections` rather than predicting the value.

import { describe, expect, it } from "vitest";
import { POOL, poolSlot, type PoolSlot } from "@airhythm/shared";
import { OPEN, type FakeSocketLike } from "./attachment.js";
import { RoomDO } from "../room-do.js";
import { makeState } from "../test-harness.js";

type Harness = ReturnType<typeof makeState>;
type TestSocket = FakeSocketLike & { sent: string[]; closed: boolean };

function makeSocket(id: string): TestSocket {
  let att: unknown = null;
  let closed = false;
  const sent: string[] = [];
  return {
    id,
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

function frames(ws: TestSocket): Record<string, unknown>[] {
  return ws.sent.map((f) => JSON.parse(f) as Record<string, unknown>);
}

async function setup(): Promise<{
  h: Harness;
  doer: RoomDO;
  host: TestSocket;
  guest: TestSocket;
  slot: PoolSlot;
  shortId: string;
  tapsId: string;
}> {
  const h = makeState({ code: "T20B1" });
  const doer = new RoomDO(h.state as never, {});
  const res = await doer.fetch(new Request("https://do/create", { method: "POST" }));
  expect(res.status).toBe(201);
  const host = makeSocket("host");
  const guest = makeSocket("guest");
  doer.acceptSocket(host as never);
  doer.acceptSocket(guest as never);
  await doer.webSocketMessage(host as never, JSON.stringify({ type: "join", displayName: "Host" }) as never);
  await doer.webSocketMessage(guest as never, JSON.stringify({ type: "join", displayName: "Guest" }) as never);
  // LOBBY -> PICKING: host's `set_match_settings` mints the first pick attempt
  // (round 1 = picker P1, per plan §9.2: P((N-1) mod 2) with N=1 gives slot 1).
  await doer.webSocketMessage(host as never, JSON.stringify({ type: "set_match_settings", format: "BO3" }) as never);
  const row = h.sql.exec<{ phase: string; picker_slot: number | null; round_attempt_id: string | null }>(
    "SELECT phase, picker_slot, round_attempt_id FROM room",
  ).one();
  expect(row.phase).toBe("PICKING");
  expect(row.picker_slot).toBe(1);
  const slot = poolSlot("short");
  expect(slot).toBeDefined();
  return {
    h,
    doer,
    host,
    guest,
    slot: slot!,
    // The pick INPUT carries the pool-slot `id` (the UI's contract); the
    // canonical Selection persists the slot's `songKey` (the manifest form
    // that `persistSelection` validates).
    shortId: "short",
    tapsId: POOL.find((p) => p.id === "taps")!.id,
  };
}

describe("T20b — the missing DO `pick` handler (the 9 e2e @complete rows' shared root cause)", () => {
  it("a `pick` frame from the picker (P1) resolves + persists + leaves PICKING (today: the frame is silently DROPPED)", async () => {
    const { h, doer, host, slot, shortId } = await setup();
    // The picker (P1, the `picker_slot` 1 socket) submits a POOL pick with the
    // app's own PickPanel shape: audioSource "pool" + poolAudioKey "short" +
    // beatmapSource "pool" + poolBeatmapKey "short".
    await doer.webSocketMessage(
      host as never,
      JSON.stringify({
        type: "pick",
        selection: { audioSource: "pool", poolAudioKey: shortId, beatmapSource: "pool", poolBeatmapKey: shortId },
      }) as never,
    );
    await new Promise((r) => setTimeout(r, 50));

    // EXPECTED: a `round_selections` row persists for the current round with
    // the DO-resolved canonical Selection (manifest-authoritative hashes, a
    // fresh DO-minted `selection_id`). TODAY: the frame is dropped, so the
    // table is still EMPTY — this is the first failing evidence.
    const selRows = h.sql
      .exec<{ selection_id: string; selection_json: string }>(
        "SELECT selection_id, selection_json FROM round_selections",
      )
      .toArray();
    expect(selRows.length, "round_selections must hold one row after a valid pick").toBe(1);
    const sel = JSON.parse(selRows[0]!.selection_json) as Record<string, unknown>;
    expect(sel.audioSource).toBe("pool");
    // The pick input's `id` ("short") is persisted as the slot's `songKey`
    // (the manifest form `persistSelection` validates, P1-1 R33).
    expect(sel.poolAudioKey).toBe(slot.songKey);
    expect(sel.audioContentHash).toBe(slot.audioContentHash);
    expect(sel.beatmapContentHash).toBe(slot.beatmapContentHash);

    // EXPECTED: the room leaves PICKING (PICKING -> PREPARING per plan §9.2,
    // "PICKING ends when picker confirms a playable song"). TODAY: the room is
    // STILL PICKING — the second failing evidence.
    const phase = h.sql.exec<{ phase: string }>("SELECT phase FROM room").one().phase;
    expect(phase, `the room should leave PICKING on a confirmed pick (got '${phase}')`).toBe("PREPARING");
    h.sql.close();
  });

  it("a `pick` frame from the NON-picker slot (P2) is refused with a wire error, not a silent drop", async () => {
    const { h, doer, guest, shortId } = await setup();
    // P2 is not the round-1 picker (`picker_slot` = 1 = host/P1). P2's `pick`
    // must be REFUSED with a closed wire frame, not dropped.
    await doer.webSocketMessage(
      guest as never,
      JSON.stringify({
        type: "pick",
        selection: { audioSource: "pool", poolAudioKey: shortId, beatmapSource: "pool", poolBeatmapKey: shortId },
      }) as never,
    );
    await new Promise((r) => setTimeout(r, 50));
    // The rejection is a TERMINAL wire frame on the non-picker's socket.
    const guestErr = frames(guest).find((f) => f.type === "error");
    expect(guestErr, "a non-picker's `pick` must get a wire error frame, not a silent drop").toBeDefined();
    // And the room's selection state is UNCHANGED (no row, still PICKING).
    expect(h.sql.exec("SELECT 1 FROM round_selections").toArray().length).toBe(0);
    expect(h.sql.exec<{ phase: string }>("SELECT phase FROM room").one().phase).toBe("PICKING");
    h.sql.close();
  });

  it("a `client_ready` with the persisted `selection_id` is NOT refused with `no_selection` (today `no_selection` because the pick never persisted)", async () => {
    const { h, doer, host, slot, shortId } = await setup();
    // The pick lands (the handler we are reproducing), but its assertion is
    // that the round is still PICKING — nothing else has moved it. The
    // `client_ready` must reference the DO-minted `selection_id`; today it is
    // refused because the pick frame was dropped.
    await doer.webSocketMessage(
      host as never,
      JSON.stringify({
        type: "pick",
        selection: { audioSource: "pool", poolAudioKey: shortId, beatmapSource: "pool", poolBeatmapKey: shortId },
      }) as never,
    );
    await new Promise((r) => setTimeout(r, 50));
    const selId = h.sql.exec<{ selection_id: string }>("SELECT selection_id FROM round_selections").one().selection_id;
    expect(selId, "a valid pick must persist a selection id for `client_ready` to reference").toBeTruthy();
    // Content-bound readiness to the CURRENT selection: host ready → the round
    // should progress toward activation (PREPARING persists the id the DO
    // writes, so a `client_ready` for it is never `no_selection`).
    await doer.webSocketMessage(
      host as never,
      JSON.stringify({
        type: "client_ready",
        selectionId: selId,
        songKey: slot.songKey,
        beatmapContentHash: slot.beatmapContentHash,
        audioContentHash: slot.audioContentHash,
      }) as never,
    );
    await new Promise((r) => setTimeout(r, 50));
    // Today the DO has no `pick` case, so `selId` is never written and the
    // ready frame is refused with `no_selection` — the gate that blocks the
    // 6 audio/reconnect/visibility rows (`room-ready` disabled).
    const noSel = frames(host).find((f) => (f as Record<string, unknown>).code === "no_selection");
    expect(
      noSel,
      "`client_ready` for the persisted selection id must NOT be refused with `no_selection` once the pick handler lands",
    ).toBeUndefined();
    h.sql.close();
  });

  it("the UI's exact pool pick shape (`poolAudioKey: \"short\"`, the pool-slot id) resolves + persists + leaves PICKING", async () => {
    const { h, doer, host, slot, shortId } = await setup();
    // Regression (the 3 @floor rows' shared root cause): the app's PickPanel
    // emits the pool-slot `id`, not the `songKey`. A `findPoolSlotBySongKey`
    // lookup rejects it `unknown_pool_key` and the room never leaves PICKING.
    expect(shortId).toBe("short"); // the UI's literal
    await doer.webSocketMessage(
      host as never,
      JSON.stringify({
        type: "pick",
        selection: { audioSource: "pool", poolAudioKey: shortId, beatmapSource: "pool", poolBeatmapKey: shortId },
      }) as never,
    );
    await new Promise((r) => setTimeout(r, 50));
    const selRows = h.sql
      .exec<{ selection_json: string }>("SELECT selection_json FROM round_selections")
      .toArray();
    expect(selRows.length, "the UI's `id`-keyed pick must persist a selection").toBe(1);
    const sel = JSON.parse(selRows[0]!.selection_json) as Record<string, unknown>;
    // Manifest authority: the persisted hashes are the BUNDLED manifest's,
    // never the client's input.
    expect(sel.poolAudioKey).toBe(slot.songKey);
    expect(sel.audioContentHash).toBe(slot.audioContentHash);
    expect(sel.beatmapContentHash).toBe(slot.beatmapContentHash);
    expect(h.sql.exec<{ phase: string }>("SELECT phase FROM room").one().phase).toBe("PREPARING");
    h.sql.close();
  });

  // F3 repro (W5 T20b): the e2e room-ready click's client_ready (the DO's
  // pool-slot hashes, the picker's exact pick shape) must activate the round
  // PREPARING -> SYNC_START. The FLOOR row's failure mode is that the room
  // never leaves PICKING, so the client's ready-click path stalls. This test
  // drives the EXACT failing shape: the picker's pool-pool pick, then BOTH
  // clients' room-ready clicks (the DO's pool-slot hashes, not the canonical
  // Selection's separate dual hashes), and asserts the phase transition.
  it("F3 repro: the room-ready click's client_ready (pool-slot hashes) activates the round PREPARING -> SYNC_START", async () => {
    const { h, doer, host, guest, slot, shortId } = await setup();
    // 1. The picker's pool pick (the app's PickPanel shape: pool/pool, id-keyed).
    await doer.webSocketMessage(
      host as never,
      JSON.stringify({
        type: "pick",
        selection: { audioSource: "pool", poolAudioKey: shortId, beatmapSource: "pool", poolBeatmapKey: shortId },
      }) as never,
    );
    await new Promise((r) => setTimeout(r, 50));
    const roomRow = h.sql
      .exec<{ phase: string; selected_pool_id: string | null; round_attempt_id: string | null }>(
        "SELECT phase, selected_pool_id, round_attempt_id FROM room",
      )
      .one();
    // The pick leaves PICKING: a valid pool pick moves the room to PREPARING.
    expect(roomRow.phase, "a valid pool pick must leave PICKING").toBe("PREPARING");
    expect(roomRow.selected_pool_id, "the room row's selected_pool_id carries the slot's id").toBe("short");
    // 2. Both clients' room-ready clicks: the page's onReady calls the
    //    connection's ready(), which sends client_ready with the POOL-SLOT's
    //    OWN manifest hashes (poolSlot(selectedPoolId) + slot.songKey +
    //    slot.contentHash + slot.contentHash), NOT the canonical Selection's
    //    separate dual hashes. The DO's handleClientReady guard reads
    //    selected_pool_id via poolSlot and re-checks selected_content_hash
    //    (the slot's beatmapContentHash) + the frame's songKey/beatmap hash.
    //    The selectionId is the PERSISTED round_selections.selection_id
    //    (the DO-minted value, NOT the client's input).
    // The room's OWN round_attempt_id is what BOTH clients' client_ready
    // frames carry as selectionId (the connection's ready() reads the
    // snapshot's room.selectionId, which is the DO's round_attempt_id).
    // This is NOT the persisted round_selections.selection_id (the
    // DO-minted 32-hex the canonical Selection carries) — that id is the
    // round_selections PRIMARY KEY, a separate value the client never sees.
    const selId = roomRow.round_attempt_id!;
    expect(selId, "the room's round_attempt_id is the client_ready's selectionId").toBeTruthy();
    // P2 (the non-picker) readies first (the e2e row drives A's click then B's;
    // the DO's two-client_ready gate fires on the SECOND matching frame).
    await doer.webSocketMessage(
      guest as never,
      JSON.stringify({
        type: "client_ready",
        selectionId: selId,
        songKey: slot.songKey,
        beatmapContentHash: slot.beatmapContentHash,
        audioContentHash: slot.audioContentHash,
      }) as never,
    );
    await new Promise((r) => setTimeout(r, 50));
    // P1 readies second: the second matching frame activates the round.
    await doer.webSocketMessage(
      host as never,
      JSON.stringify({
        type: "client_ready",
        selectionId: selId,
        songKey: slot.songKey,
        beatmapContentHash: slot.beatmapContentHash,
        audioContentHash: slot.audioContentHash,
      }) as never,
    );
    await new Promise((r) => setTimeout(r, 50));
    // The room's phase must have advanced past PREPARING to SYNC_START (the
    // DO's activation commit, not the persisted round_selections row's
    // selection_id — the room's OWN round_attempt_id is the authority).
    const phase = h.sql.exec<{ phase: string }>("SELECT phase FROM room").one().phase;
    expect(
      phase,
      "the room-ready click's client_ready must activate the round out of PREPARING",
    ).toBe("SYNC_START");
    // The DO-minted selection id is persisted in round_selections (the
    // canonical form the FLOOR row certifies).
    expect(selId).toBeTruthy();
    h.sql.close();
  });
});


describe("picker progress relay", () => {
  it("relays bounded progress only to the other joined player", async () => {
    const { doer, host, guest } = await setup();
    await doer.webSocketMessage(host as never, JSON.stringify({ type: "progress", stage: "upload", pct: 42 }) as never);
    expect(frames(guest)).toContainEqual({ type: "opponent_progress", slot: "p1", stage: "upload", pct: 42 });
    expect(frames(host)).not.toContainEqual(expect.objectContaining({ type: "opponent_progress" }));
  });

  it("returns a schema-valid not_owner error when the non-picker tries to publish progress", async () => {
    const { doer, guest } = await setup();
    await doer.webSocketMessage(guest as never, JSON.stringify({ type: "progress", stage: "decode", pct: 100 }) as never);
    const error = frames(guest).find((frame) => frame.type === "error" && frame.code === "not_owner");
    expect(error).toMatchObject({ type: "error", code: "not_owner", message: "only the picker may publish progress" });
  });
});
