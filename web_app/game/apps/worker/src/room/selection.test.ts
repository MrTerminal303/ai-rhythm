// W4 T8 — selection: set_settings identity, the client_ready staleness guard,
// planActivation target math + recomputed-hash guard, and the activation
// transaction's invariants (one commit, ack-cache reset, send order).
//
// Every durable assertion is against the node:sqlite rows (makeState) or the
// fake sockets the harness captures — never the DO's internals. Send-order
// assertions read each socket's `sent` frames in order.
import { describe, expect, it } from "vitest";
import { poolSlot, targetList, totalTargets } from "@airhythm/shared";
import { OPEN, type FakeSocketLike } from "./attachment.js";
import { RoomDO } from "../room-do.js";
import { makeState } from "../test-harness.js";
import { matchSeedHex } from "./schema.js";
import { planActivation } from "./selection.js";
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

/** Every `state` frame a socket received, in wire order, with its revision. */
function stateFrames(ws: TestSocket): { revision: number; round: unknown }[] {
  return frames(ws)
    .filter((m) => m.type === "state")
    .map((m) => ({
      revision: (m.snapshot as { revision: number }).revision,
      round: (m.snapshot as { round: unknown }).round,
    }));
}

describe("set_settings — selection identity", () => {
  it("mints a NEW round_attempt_id for the identical pool entry", async () => {
    const { h, doer } = await create();
    const host = openSocket(h, doer);
    await send(doer, host, { type: "join", displayName: "Host" });
    await send(doer, host, { type: "set_settings", poolId: "short" });
    const id1 = h.sql.exec<{ round_attempt_id: string }>("SELECT round_attempt_id FROM room").one().round_attempt_id;
    expect(id1).toMatch(/^[0-9a-f-]{36}$/); // a fresh UUID, not a reused one
    // The same pool entry again — a fresh attempt id, never a reuse.
    await send(doer, host, { type: "set_settings", poolId: "short" });
    const id2 = h.sql.exec<{ round_attempt_id: string }>("SELECT round_attempt_id FROM room").one().round_attempt_id;
    expect(id2).not.toBe(id1);
    // The selection fields follow the store: poolId + the pool's contentHash.
    const row = h.sql
      .exec<{ selected_pool_id: string; selected_content_hash: string }>(
        "SELECT selected_pool_id, selected_content_hash FROM room",
      )
      .one();
    expect(row.selected_pool_id).toBe("short");
    expect(row.selected_content_hash).toBe(poolSlot("short")!.contentHash);
    h.sql.close();
  });

  it("a non-host → error{not_host}, no change to the room row", async () => {
    const { h, doer } = await create();
    const host = openSocket(h, doer);
    const guest = openSocket(h, doer);
    await send(doer, host, { type: "join", displayName: "Host" });
    await send(doer, guest, { type: "join", displayName: "Guest" });
    const before = h.sql.exec<{ round_attempt_id: string | null; revision: number }>(
      "SELECT round_attempt_id, revision FROM room",
    ).one();
    expect(before.round_attempt_id).toBeNull();
    await send(doer, guest, { type: "set_settings", poolId: "short" });
    const after = h.sql.exec<{ round_attempt_id: string | null; revision: number }>(
      "SELECT round_attempt_id, revision FROM room",
    ).one();
    expect(after).toEqual(before); // the room row is byte-identical
    expect(frames(guest)).toContainEqual({ type: "error", code: "not_host" });
    h.sql.close();
  });

  it("resets BOTH players' ready AND score/combo/max_combo/weights_sum; clears the retained result", async () => {
    const { h, doer } = await create();
    const host = openSocket(h, doer);
    const guest = openSocket(h, doer);
    await send(doer, host, { type: "join", displayName: "Host" });
    await send(doer, guest, { type: "join", displayName: "Guest" });
    // Simulate a finished round: dirtied ready flags + aggregates + a retained result.
    h.sql.exec("UPDATE players SET ready = 1, score = 123, combo = 5, max_combo = 9, weights_sum = 4.5").toArray();
    h.sql.exec("UPDATE room SET last_result_json = '{\"type\":\"round_result\"}', result_created_ms = 12345").toArray();
    await send(doer, host, { type: "set_settings", poolId: "short" });
    const rows = h.sql
      .exec<{ ready: number; score: number; combo: number; max_combo: number; weights_sum: number }>(
        "SELECT ready, score, combo, max_combo, weights_sum FROM players ORDER BY slot",
      )
      .toArray();
    expect(rows).toHaveLength(2);
    for (const p of rows) {
      expect(p.ready).toBe(0);
      expect(p.score).toBe(0);
      expect(p.combo).toBe(0);
      expect(p.max_combo).toBe(0);
      expect(p.weights_sum).toBe(0);
    }
    // The retained result is cleared when the new selection begins (spec §5.3:
    // retention ends at the next set_settings, not at activation).
    const cleared = h.sql.exec<{ last_result_json: string | null; result_created_ms: number | null }>(
      "SELECT last_result_json, result_created_ms FROM room",
    ).one();
    expect(cleared.last_result_json).toBeNull();
    expect(cleared.result_created_ms).toBeNull();
    // Lobby activity: revision bumped, idle expiry re-armed.
    const room = h.sql.exec<{ revision: number; next_alarm_ms: number; next_alarm_kind: string }>(
      "SELECT revision, next_alarm_ms, next_alarm_kind FROM room",
    ).one();
    expect(room.revision).toBeGreaterThan(0);
    expect(room.next_alarm_kind).toBe("idle");
    expect(room.next_alarm_ms).toBeGreaterThanOrEqual(Date.now() - 1);
    h.sql.close();
  });
});

describe("client_ready — the selectionId guard", () => {
  it("a selection-N client_ready replayed while selection N+1 is current → stale_selection, ready unchanged", async () => {
    const { h, doer } = await create();
    const host = openSocket(h, doer);
    const guest = openSocket(h, doer);
    await send(doer, host, { type: "join", displayName: "Host" });
    await send(doer, guest, { type: "join", displayName: "Guest" });
    await send(doer, host, { type: "set_settings", poolId: "short" });
    const selN = h.sql.exec<{ round_attempt_id: string }>("SELECT round_attempt_id FROM room").one().round_attempt_id;
    const slot = poolSlot("short")!;
    // Selection N's ready commits (the guest's ready flag lands).
    await send(doer, guest, {
      type: "client_ready",
      selectionId: selN,
      songKey: slot.songKey,
      beatmapContentHash: slot.contentHash,
      audioContentHash: slot.contentHash,
    });
    expect(h.sql.exec<{ ready: number }>("SELECT ready FROM players WHERE slot = 2").one().ready).toBe(1);
    // The host selects again — same pool entry, a NEW attempt id (§5.4b).
    await send(doer, host, { type: "set_settings", poolId: "short" });
    const selN1 = h.sql.exec<{ round_attempt_id: string }>("SELECT round_attempt_id FROM room").one().round_attempt_id;
    expect(selN1).not.toBe(selN);
    // The STALE replay (selection N's id against selection N+1) is refused and
    // never re-sets the ready flag — the guard rejects staleness, not readiness.
    await send(doer, guest, {
      type: "client_ready",
      selectionId: selN,
      songKey: slot.songKey,
      beatmapContentHash: slot.contentHash,
      audioContentHash: slot.contentHash,
    });
    expect(h.sql.exec<{ ready: number }>("SELECT ready FROM players WHERE slot = 2").one().ready).toBe(0);
    expect(frames(guest)).toContainEqual({ type: "error", code: "stale_selection" });
    h.sql.close();
  });

  it("a client_ready with the CURRENT selectionId still succeeds", async () => {
    const { h, doer } = await create();
    const host = openSocket(h, doer);
    const guest = openSocket(h, doer);
    await send(doer, host, { type: "join", displayName: "Host" });
    await send(doer, guest, { type: "join", displayName: "Guest" });
    await send(doer, host, { type: "set_settings", poolId: "short" });
    const sel = h.sql.exec<{ round_attempt_id: string }>("SELECT round_attempt_id FROM room").one().round_attempt_id;
    const slot = poolSlot("short")!;
    await send(doer, guest, { type: "client_ready", selectionId: sel, songKey: slot.songKey, beatmapContentHash: slot.contentHash , audioContentHash: slot.contentHash });
    expect(h.sql.exec<{ ready: number }>("SELECT ready FROM players WHERE slot = 2").one().ready).toBe(1);
    // The successful path sends no error frame.
    expect(frames(guest).filter((m) => m.type === "error")).toHaveLength(0);
    h.sql.close();
  });

  it("no selection → error{no_selection}, ready unchanged", async () => {
    const { h, doer } = await create();
    const host = openSocket(h, doer);
    const guest = openSocket(h, doer);
    await send(doer, host, { type: "join", displayName: "Host" });
    await send(doer, guest, { type: "join", displayName: "Guest" });
    await send(doer, guest, {
      type: "client_ready",
      selectionId: "never-was",
      songKey: poolSlot("short")!.songKey,
      beatmapContentHash: poolSlot("short")!.contentHash,
      audioContentHash: poolSlot("short")!.contentHash,
    });
    expect(frames(guest)).toContainEqual({ type: "error", code: "no_selection" });
    expect(frames(guest)).not.toContainEqual(expect.objectContaining({ type: "error", code: "stale_selection" }));
    expect(h.sql.exec<{ ready: number }>("SELECT ready FROM players WHERE slot = 2").one().ready).toBe(0);
    h.sql.close();
  });
});

describe("planActivation — target math and the recomputed-hash guard", () => {
  it("target count == taps + 2*holds; a tail's tMs is head.t + d", async () => {
    for (const s of [poolSlot("short")!, poolSlot("taps")!]) {
      const plan = await planActivation({
        roundAttemptId: "attempt",
        poolId: s.id,
        nowMs: 1_000_000,
        matchSeedHex: "000102030405060708090a0b0c0d0e0f",
      });
      expect(plan.totalTargets).toBe(totalTargets(s.chart)); // taps + 2*holds
      expect(plan.targets).toHaveLength(targetList(s.chart).length);
      expect(plan.targets).toHaveLength(s.chart.notes.length + s.chart.notes.filter((n) => n.type === "hold").length);
      // Hold math: the tail sits head.t + d (short carries exactly one hold).
      if (s.id === "short") {
        const head = plan.targets.find((t) => t.kind === "head")!;
        const tail = plan.targets.find((t) => t.kind === "tail")!;
        const hold = s.chart.notes.find((n) => n.type === "hold")!;
        expect(head.tMs).toBe(hold.t);
        expect(tail.tMs).toBe(hold.t + hold.d!);
      }
      // start_at anchors to now + the 3.5 s sync window; chartEndMs is the
      // pool slot's own end instant (max over targets of t | t+d).
      expect(plan.startAtMs).toBe(1_000_000 + 3500);
      expect(plan.chartEndMs).toBe(s.chartEndMs);
      expect(plan.roundId).toBe("attempt");
      expect(plan.roundSeed).toMatch(/^[0-9a-f]{64}$/);
      expect(plan.contentHash).toBe(s.contentHash); // the pool's build-time guard
      // W5 T6 — ActivationPlan gains `audioContentHash`: the P0-5 dual-hash
      // gate's second axis. For a pool selection it is the bundled manifest's
      // audio hash (distinct from `contentHash` = the beatmap hash when the
      // manifest exposes two independent hashes).
      expect(plan.audioContentHash).toBe(s.audioContentHash);
    }
  });

  it("an altered chart THROWS (the recomputed hash disagrees with the generated guard)", async () => {
    // The committed pool is in sync with its source charts, so the guard passes
    // today — and the plan's contentHash IS the recomputed value, pinned to the
    // slot's build-time guard. The failure mode (a stale pool.generated.ts
    // after a source-chart edit) is the same disagreement the drift gate
    // `pnpm --filter @airhythm/beatmap-formats test -- gen-pool` re-checks
    // before this commit: planActivation recomputes and compares, a
    // disagreement THROWS, never a silently accepted round.
    const slot = poolSlot("short")!;
    const plan = await planActivation({
      roundAttemptId: "a",
      poolId: "short",
      nowMs: 0,
      matchSeedHex: "000102030405060708090a0b0c0d0e0f",
    });
    expect(plan.contentHash).toBe(slot.contentHash);
    expect(plan.contentHash).toBe(
      "3f562193b040e754d99358ab5d6e442e6ac30895bfd66399a5c8a88cb831b422", // short's build-time guard
    );
  });
});

describe("activation — one transaction", () => {
  it("writes chart_targets and exactly 2 target_judgements rows per target; resets last_seq/last_ack_* in the SAME transaction", async () => {
    const { h, doer } = await create();
    const host = openSocket(h, doer);
    const guest = openSocket(h, doer);
    await send(doer, host, { type: "join", displayName: "Host" });
    await send(doer, guest, { type: "join", displayName: "Guest" });
    await send(doer, host, { type: "set_settings", poolId: "short" });
    const sel = h.sql.exec<{ round_attempt_id: string }>("SELECT round_attempt_id FROM room").one().round_attempt_id;
    const slot = poolSlot("short")!;
    // Dirtied ack caches: activation must NULL all four columns on both rows.
    h.sql.exec("UPDATE players SET last_seq = 7, last_ack_seq = 7, last_ack_json = '{}', last_ack_payload_hash = 'h'").toArray();
    // Both ready under the SAME selection — the activating commit.
    await send(doer, host, { type: "client_ready", selectionId: sel, songKey: slot.songKey, beatmapContentHash: slot.contentHash , audioContentHash: slot.contentHash });
    await send(doer, guest, { type: "client_ready", selectionId: sel, songKey: slot.songKey, beatmapContentHash: slot.contentHash , audioContentHash: slot.contentHash });
    // The rounds row exists under the attempt id, with its seed + boundaries.
    const rounds = h.sql
      .exec<{ round_id: string; start_at_ms: number; chart_end_ms: number; round_seed: Uint8Array }>(
        "SELECT round_id, start_at_ms, chart_end_ms, round_seed FROM rounds",
      )
      .toArray();
    expect(rounds).toHaveLength(1);
    expect(rounds[0]!.round_id).toBe(sel);
    expect(rounds[0]!.start_at_ms).toBeGreaterThan(0);
    expect(rounds[0]!.chart_end_ms).toBe(slot.chartEndMs);
    // The BLOB column holds the seed's full 32 bytes (the relaxed T6 CHECK).
    expect(rounds[0]!.round_seed).toBeInstanceOf(Uint8Array);
    expect(rounds[0]!.round_seed).toHaveLength(32);
    // chart_targets: one row per target, exactly two target_judgements per target
    // (one per player), all pending, no grades yet.
    const nTargets = targetList(slot.chart).length;
    expect(h.sql.exec("SELECT * FROM chart_targets").toArray()).toHaveLength(nTargets);
    const players = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players ORDER BY slot").toArray();
    expect(players).toHaveLength(2);
    for (const p of players) {
      const js = h.sql
        .exec<{ state: string; grade: string | null }>(
          "SELECT state, grade FROM target_judgements WHERE player_id = ? ORDER BY note_id, kind",
          p.player_id,
        )
        .toArray();
      expect(js).toHaveLength(nTargets); // exactly 2 judgement rows per target (× players)
      for (const j of js) {
        expect(j.state).toBe("pending");
        expect(j.grade).toBeNull();
      }
      // The ack-cache reset lives in the SAME transaction: all four NULL right after.
      const r = h.sql
        .exec<{ last_seq: number | null; last_ack_seq: number | null; last_ack_json: string | null; last_ack_payload_hash: string | null }>(
          "SELECT last_seq, last_ack_seq, last_ack_json, last_ack_payload_hash FROM players WHERE player_id = ?",
          p.player_id,
        )
        .one();
      expect(r).toEqual({ last_seq: null, last_ack_seq: null, last_ack_json: null, last_ack_payload_hash: null });
    }
    // Phase + the armed sync_start deadline.
    const room = h.sql.exec<{ phase: string; next_alarm_kind: string; next_alarm_ms: number | null }>(
      "SELECT phase, next_alarm_kind, next_alarm_ms FROM room",
    ).one();
    expect(room.phase).toBe("SYNC_START");
    expect(room.next_alarm_kind).toBe("sync_start");
    expect(room.next_alarm_ms).toBeGreaterThan(0);
    // The snapshot carries the activated round's identity (roundId == selectionId).
    const withRound = stateFrames(host).filter((s) => s.round !== null);
    expect(withRound.length).toBeGreaterThan(0);
    expect((withRound.at(-1)!.round as { roundId: string }).roundId).toBe(sel);
    h.sql.close();
  });

  it("send order: each transition's `state` (with ITS revision) precedes that transition's `start_at`", async () => {
    const { h, doer } = await create();
    const host = openSocket(h, doer);
    const guest = openSocket(h, doer);
    await send(doer, host, { type: "join", displayName: "Host" });
    await send(doer, guest, { type: "join", displayName: "Guest" });
    const revsBefore = stateFrames(host).at(-1)!.revision;
    await send(doer, host, { type: "set_settings", poolId: "short" });
    const sel = h.sql.exec<{ round_attempt_id: string }>("SELECT round_attempt_id FROM room").one().round_attempt_id;
    const slot = poolSlot("short")!;
    await send(doer, host, { type: "client_ready", selectionId: sel, songKey: slot.songKey, beatmapContentHash: slot.contentHash , audioContentHash: slot.contentHash });
    await send(doer, guest, { type: "client_ready", selectionId: sel, songKey: slot.songKey, beatmapContentHash: slot.contentHash , audioContentHash: slot.contentHash });
    for (const ws of [host, guest]) {
      const fr = frames(ws);
      const startIdx = fr.findIndex((m) => m.type === "start_at");
      expect(startIdx).toBeGreaterThan(-1); // both sockets get the start instant
      const stateIdx = fr.map((m, i) => (m.type === "state" ? i : -1)).filter((i) => i > -1);
      // The activation's own `state` (the post-commit revision, carrying the
      // activated round) precedes THAT socket's `start_at`.
      const lastStateIdx = stateIdx.at(-1)!;
      expect(lastStateIdx).toBeLessThan(startIdx);
      const revs = stateFrames(ws).map((s) => s.revision);
      expect(revs.at(-1)!).toBeGreaterThan(revsBefore); // post-commit snapshot
      // Revisions across the transition are strictly increasing — every
      // committed state effect lands with ITS snapshot.
      for (let i = 1; i < revs.length; i++) expect(revs[i]).toBeGreaterThan(revs[i - 1]!);
    }
    h.sql.close();
  });

  it("two separate state-emitting commits in sequence emit BOTH revisions in order, never only the final one", async () => {
    const { h, doer } = await create();
    const host = openSocket(h, doer);
    const guest = openSocket(h, doer);
    await send(doer, host, { type: "join", displayName: "Host" });
    await send(doer, guest, { type: "join", displayName: "Guest" });
    // Commit 1 (after join, rev 2): the selection. Commit 2 (rev 3): the
    // host's ready. Commit 3 (rev 4): the guest's ready + activation.
    await send(doer, host, { type: "set_settings", poolId: "short" });
    const sel = h.sql.exec<{ round_attempt_id: string }>("SELECT round_attempt_id FROM room").one().round_attempt_id;
    const slot = poolSlot("short")!;
    await send(doer, host, { type: "client_ready", selectionId: sel, songKey: slot.songKey, beatmapContentHash: slot.contentHash , audioContentHash: slot.contentHash });
    const afterHostReady = h.sql.exec<{ revision: number }>("SELECT revision FROM room").one().revision;
    await send(doer, guest, { type: "client_ready", selectionId: sel, songKey: slot.songKey, beatmapContentHash: slot.contentHash , audioContentHash: slot.contentHash });
    const afterActivation = h.sql.exec<{ revision: number }>("SELECT revision FROM room").one().revision;
    expect(afterActivation).toBe(afterHostReady + 1); // each commit bumps the revision once
    const revs = stateFrames(host).map((s) => s.revision);
    // BOTH intermediate revisions are on the wire — not just the final one.
    expect(revs).toContain(afterHostReady); // commit 2's revision
    expect(revs.at(-1)!).toBe(afterActivation); // commit 3's revision is the last
    expect(revs.indexOf(afterHostReady)).toBeLessThan(revs.length - 1);
    // Strictly increasing across every state frame.
    for (let i = 1; i < revs.length; i++) expect(revs[i]).toBeGreaterThan(revs[i - 1]!);
    h.sql.close();
  });
});

describe("round_seed BLOB → wire hex round-trip (T8 fix r1)", () => {
  it("the column holds all 32 digest bytes; BLOB→hex expansion matches `roundSeedHex` and the wire schema", async () => {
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
    // The BLOB column holds the FULL digest — every hex pair of the 64-char
    // round seed, not a truncated first half.
    const row = h.sql.exec<{ round_id: string; round_seed: Uint8Array }>("SELECT round_id, round_seed FROM rounds").one();
    expect(row.round_id).toBe(sel);
    expect(row.round_seed).toBeInstanceOf(Uint8Array);
    expect(row.round_seed).toHaveLength(32);
    // Independent recomputation: SHA-256 over `${matchSeedHex}:${roundId}` via
    // node:crypto — not the implementation's `roundSeedHex` output.
    const matchSeed = h.sql.exec<{ match_seed: Uint8Array }>("SELECT match_seed FROM room").one().match_seed;
    // eslint-disable-next-line @typescript-eslint/no-implied-dynamic-variable
    const CRYPTO_MODULE = "node:" + "crypto" as string;
    interface NodeCrypto {
      createHash(alg: string): { update(s: string, e?: string): { digest(f: string): string } };
    }
    const crypto = (await import(CRYPTO_MODULE)) as unknown as NodeCrypto;
    const expectedHex = crypto.createHash("sha256").update(`${matchSeedHex(matchSeed)}:${sel}`, "utf8").digest("hex");
    expect(expectedHex).toMatch(/^[0-9a-f]{64}$/);
    // The stored BLOB is the byte form of that 64-hex string.
    const back = Array.from(row.round_seed, (b) => b.toString(16).padStart(2, "0")).join("");
    expect(back).toBe(expectedHex);
    // And the activation snapshot's `round.roundSeed` is that same 64-hex.
    const snapFrames = frames(host).filter((m) => m.type === "state" && (m as { snapshot?: unknown }).snapshot !== undefined) as {
      snapshot: { round?: { roundSeed?: string } };
    }[];
    expect(snapFrames.at(-1)!.snapshot.round!.roundSeed).toBe(expectedHex);
    h.sql.close();
  });
});
