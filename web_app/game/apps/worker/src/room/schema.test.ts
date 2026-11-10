// W4 T6 — room SQLite schema: constraints exercised on real node:sqlite, not DDL text.
// The harness (../test-harness.js) opens a real `node:sqlite` database and runs the
// same DDL the Durable Object runs, so every assertion below is a constraint proof.
import { describe, expect, it } from "vitest";
import { PLAYING_TAIL_MS, RESULT_ADVANCE_MS } from "@airhythm/shared";
import {
  DDL,
  deriveDeadlines,
  ensureSchema,
  matchSeedHex,
  mintMatchSeed,
  resultAdvanceDeadline,
  type SqlLike,
} from "./schema.js";
import { makeState } from "../test-harness.js";
import { processDueEvents } from "./scheduler.js";

const PHASES = ["LOBBY", "SYNC_START", "PLAYING", "ROUND_RESULT", "EXPIRED"] as const;
const SEED16 = new Uint8Array(16); // satisfies CHECK(length(match_seed) = 16)

type Harness = ReturnType<typeof makeState>;

function roomInsert(h: Harness, code: string, phase: string, seed: Uint8Array = SEED16): void {
  h.sql
    .exec(
      "INSERT INTO room (code, generation, host_id, match_seed, created_ms, phase, revision) VALUES (?, ?, NULL, ?, 0, ?, 0)",
      code,
      "g",
      seed,
      phase,
    )
    .toArray();
}

function roundInsert(h: Harness, roundId: string): void {
  h.sql.exec("INSERT INTO rounds (round_id, pool_id, song_key, content_hash) VALUES (?, 'pool', 'song', 'hash')", roundId).toArray();
}

describe("room/schema.ts", () => {
  it("is idempotent — every DDL statement applies twice without error", () => {
    const h = makeState();
    ensureSchema(h.sql);
    for (const stmt of DDL) h.sql.exec(stmt).toArray();
    for (const stmt of DDL) h.sql.exec(stmt).toArray(); // second application
    h.sql.close();
  });

  it("STRICT: tables declare STRICT in the DDL (node:sqlite does not enforce STRICT at the binding layer)", () => {
    // Documented engine difference: workerd's SQLite enforces the `STRICT`
    // table option at insert time (a float in an INTEGER column is rejected);
    // node:sqlite's binding layer silently coerces the value instead. The
    // harness therefore asserts the DDL declares `STRICT` on every table —
    // the guarantee that holds in production — and that the engine created
    // the tables successfully.
    const h = makeState();
    for (const stmt of DDL) if (/^CREATE TABLE/i.test(stmt)) expect(stmt).toMatch(/\bSTRICT\b/);
    // the tables exist and accept the full column set
    h.sql
      .exec(
        "INSERT INTO room (code, generation, match_seed, created_ms, phase, revision) VALUES ('T6A', 'g', ?, 0, 'LOBBY', 0)",
        SEED16,
      )
      .toArray();
    h.sql.close();
  });

  it("players: a second row on slot 1 violates UNIQUE(slot)", () => {
    const h = makeState();
    const ins = (pid: string) =>
      h.sql
        .exec("INSERT INTO players (player_id, slot, display_name, ready, connected, socket_gen) VALUES (?, 1, 'a', 0, 0, 0)", pid)
        .toArray();
    ins("p1");
    expect(() => ins("p2")).toThrow(/UNIQUE/);
    h.sql.close();
  });

  it("players: slot 3 violates CHECK (slot IN (1,2))", () => {
    const h = makeState();
    expect(() =>
      h.sql.exec("INSERT INTO players (player_id, slot, display_name, ready, connected, socket_gen) VALUES ('p3', 3, 'x', 0, 0, 0)"),
    ).toThrow(/CHECK/);
    h.sql.close();
  });

  it("room.phase accepts all five phases and rejects ROUND_CLOSING", () => {
    const h = makeState();
    for (const phase of PHASES) roomInsert(h, `R${phase}`, phase);
    expect(() => roomInsert(h, "T6RC", "ROUND_CLOSING")).toThrow(/CHECK/);
    h.sql.close();
  });

  it("event_log accepts a sweep row (NULL batch_seq/canonical_json) and a batch row", () => {
    const h = makeState();
    roomInsert(h, "T6E", "LOBBY");
    roundInsert(h, "T6E");
    const ins = (
      logOrder: number,
      entryKind: "batch" | "sweep",
      batchSeq: number | null,
      canonical: string | null,
      recv: number | null,
      outcomes: string,
    ) =>
      h.sql
        .exec(
          "INSERT INTO event_log (round_id, log_order, entry_kind, player_id, batch_seq, canonical_json, recv_server_song_ms, outcomes_json) VALUES ('T6E', ?, ?, 'p1', ?, ?, ?, ?)",
          logOrder,
          entryKind,
          batchSeq,
          canonical,
          recv,
          outcomes,
        )
        .toArray();
    ins(0, "sweep", null, null, null, "[]"); // sweep row: batch_seq/canonical_json/recv NULL
    ins(1, "batch", 1, '{"seq":1}', 1000, '{"ok":true}'); // batch row
    const rows = h.sql.exec("SELECT batch_seq, canonical_json FROM event_log WHERE round_id = 'T6E' ORDER BY log_order").toArray();
    expect(rows).toEqual([
      { batch_seq: null, canonical_json: null },
      { batch_seq: 1, canonical_json: '{"seq":1}' },
    ]);
    h.sql.close();
  });

  it("chart_targets PK rejects a duplicate (round_id, note_id, kind)", () => {
    const h = makeState();
    roomInsert(h, "T6C", "LOBBY");
    roundInsert(h, "T6C");
    const tap = () =>
      h.sql.exec("INSERT INTO chart_targets (round_id, note_id, kind, t_ms, max_window_ms) VALUES ('T6C', 0, 'tap', 100, 110)").toArray();
    tap();
    expect(() => tap()).toThrow(/UNIQUE/);
    // distinct kind on the same note is fine
    h.sql.exec("INSERT INTO chart_targets (round_id, note_id, kind, t_ms, max_window_ms) VALUES ('T6C', 0, 'head', 100, 110)").toArray();
    h.sql.close();
  });

  it("target_judgements PK rejects a duplicate (round_id, player_id, note_id, kind)", () => {
    const h = makeState();
    roomInsert(h, "T6J", "LOBBY");
    roundInsert(h, "T6J");
    const ins = () =>
      h.sql
        .exec(
          "INSERT INTO target_judgements (round_id, player_id, note_id, kind, state, grade, dt_ms) VALUES ('T6J', 'p1', 0, 'tap', 'pending', NULL, NULL)",
        )
        .toArray();
    ins();
    expect(() => ins()).toThrow(/UNIQUE/);
    h.sql.close();
  });

  it("match_seed round-trips 16 raw bytes; matchSeedHex is 32 lowercase hex chars", () => {
    const h = makeState();
    const seed = new Uint8Array(16);
    for (let i = 0; i < 16; i += 1) seed[i] = (i * 17 + 3) & 0xff;
    roomInsert(h, "T6M", "LOBBY", seed);
    const row = h.sql.exec("SELECT match_seed FROM room WHERE code = 'T6M'").one() as { match_seed: Uint8Array };
    expect(row.match_seed).toBeInstanceOf(Uint8Array);
    expect(row.match_seed).toHaveLength(16);
    expect(new Uint8Array(row.match_seed)).toEqual(seed);
    const hex = matchSeedHex(row.match_seed);
    expect(hex).toMatch(/^[0-9a-f]{32}$/);
    const back = new Uint8Array(hex.match(/../g)!.map((p) => Number.parseInt(p, 16)));
    expect(back).toEqual(seed);
    h.sql.close();
  });

  it("a non-16-byte match_seed is rejected (CHECK length = 16)", () => {
    const h = makeState();
    expect(() => roomInsert(h, "T6N", "LOBBY", new Uint8Array(4))).toThrow(/CHECK/);
    h.sql.close();
  });

  it("matchSeedHex is Buffer-free — the same string the plain Uint8Array encoder produces", () => {
    // The worker runtime (workerd, no nodejs_compat) has no `Buffer`; the module
    // references no Node built-in. Prove the encoder byte-for-byte on fixed inputs.
    const b = new Uint8Array([0, 1, 15, 16, 250, 255]);
    expect(matchSeedHex(b)).toBe("00010f10faff");
    const other = new Uint8Array(16);
    for (let i = 0; i < 16; i += 1) other[i] = i;
    expect(matchSeedHex(other)).toBe("000102030405060708090a0b0c0d0e0f");
  });

  // T15 — the read-back shape is runtime-dependent: node:sqlite hands blobs
  // back as Uint8Array, workerd as ArrayBuffer. `Array.from(ArrayBuffer)` is
  // `[]`, which put an EMPTY matchSeed on the wire and made the client's
  // strict schema drop every `state` frame (the lobby never rendered).
  it("matchSeedHex accepts the workerd ArrayBuffer read-back (16 raw bytes → 32 hex)", () => {
    const bytes = new Uint8Array(16);
    for (let i = 0; i < 16; i += 1) bytes[i] = i;
    const fromArrayBuffer = matchSeedHex(bytes.buffer);
    expect(fromArrayBuffer).toBe("000102030405060708090a0b0c0d0e0f");
    expect(fromArrayBuffer).toBe(matchSeedHex(bytes)); // both shapes agree
    expect(fromArrayBuffer).toHaveLength(32);
  });

  it("mintMatchSeed yields 16 bytes, with or without an injected RNG", () => {
    const a = mintMatchSeed();
    expect(a).toBeInstanceOf(Uint8Array);
    expect(a).toHaveLength(16);
    const deterministic = (out: Uint8Array) => {
      for (let i = 0; i < out.length; i += 1) out[i] = i + 1;
      return out;
    };
    const b = mintMatchSeed(deterministic);
    expect(Array.from(b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
  });

  it("chart_end is start_at + chart length + the 5 s tail", () => {
    expect(deriveDeadlines(10_000, 30_000).chartEndDeadlineMs).toBe(10_000 + 30_000 + PLAYING_TAIL_MS);
  });

  it("W5 T4: scheduled_events — ten columns, kind CHECK set, four-value status CHECK set, index present", () => {
    const h = makeState();
    // PRAGMA table_info: the TEN columns, in DDL order.
    const cols = h.sql
      .exec<{ name: string }>("SELECT name FROM pragma_table_info('scheduled_events') ORDER BY cid")
      .toArray()
      .map((c) => c.name);
    expect(cols).toEqual([
      "id",
      "kind",
      "due_ms",
      "payload_json",
      "status",
      "failed_at_ms",
      "last_error",
      "attempt_count",
      "created_at_ms",
      "processed_at_ms",
    ]);
    // P0-2: the status CHECK set is the four-value set — deletion_pending is
    // the two-stage audio-cleanup state the generic success path never writes.
    const statusOk = ["pending", "deletion_pending", "processed", "failed"];
    for (const s of statusOk) {
      h.sql.exec(
        "INSERT INTO scheduled_events (id, kind, due_ms, payload_json, status, attempt_count, created_at_ms) VALUES (?, 'state', 0, '{}', ?, 0, 0)",
        `s-${s}`,
        s,
      );
    }
    // kind CHECK rejects out-of-set values (and status CHECK rejects a fifth):
    expect(() =>
      h.sql.exec(
        "INSERT INTO scheduled_events (id, kind, due_ms, payload_json, status, attempt_count, created_at_ms) VALUES ('k-bad', 'bogus', 0, '{}', 'pending', 0, 0)",
      ),
    ).toThrow(/CHECK|constraint/i);
    expect(() =>
      h.sql.exec(
        "INSERT INTO scheduled_events (id, kind, due_ms, payload_json, status, attempt_count, created_at_ms) VALUES ('s-bad', 'state', 0, '{}', 'zombie', 0, 0)",
      ),
    ).toThrow(/CHECK|constraint/i);
    // attempt_count CHECK (>= 0):
    expect(() =>
      h.sql.exec(
        "INSERT INTO scheduled_events (id, kind, due_ms, payload_json, status, attempt_count, created_at_ms) VALUES ('n-neg', 'state', 0, '{}', 'pending', -1, 0)",
      ),
    ).toThrow(/CHECK|constraint/i);
    // The index exists:
    const idx = h.sql
      .exec<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'scheduled_events_due'",
      )
      .toArray();
    expect(idx).toHaveLength(1);
    h.sql.close();
  });

  it("W5 T4: a successful cleanup_retry through processDueEvents resolves the ORIGINAL to processed (state kind) — an audio_cleanup original stays failed and the CHILD re-enters deletion_pending (the two-stage model, P1-1 R23)", () => {
    const h = makeState();
    const s = h.sql;
    // A state-kind original failed once, its retry-1 child succeeds through
    // the REAL processDueEvents path:
    s.exec(
      "INSERT INTO scheduled_events (id, kind, due_ms, payload_json, status, attempt_count, created_at_ms, failed_at_ms, last_error) VALUES ('state-1', 'state', 0, '{\"roundId\":\"r1\"}', 'failed', 1, 0, 0, 'e1')",
    );
    s.exec(
      "INSERT INTO scheduled_events (id, kind, due_ms, payload_json, status, attempt_count, created_at_ms) VALUES ('cleanup_retry-state-1-1', 'cleanup_retry', 0, '{\"eventId\":\"state-1\"}', 'pending', 0, 0)",
    );
    // An audio_cleanup original failed once, its retry-1 child pending:
    s.exec(
      "INSERT INTO scheduled_events (id, kind, due_ms, payload_json, status, attempt_count, created_at_ms, failed_at_ms, last_error) VALUES ('ac-1', 'audio_cleanup', 0, '{\"uploadId\":\"u1\"}', 'failed', 1, 0, 0, 'e1')",
    );
    s.exec(
      "INSERT INTO scheduled_events (id, kind, due_ms, payload_json, status, attempt_count, created_at_ms) VALUES ('cleanup_retry-ac-1-1', 'cleanup_retry', 0, '{\"eventId\":\"ac-1\"}', 'pending', 0, 0)",
    );
    const out = h.state.storage.transactionSync(() =>
      processDueEvents(s, 1_000, (t, e) => {
        // Stage 1 for an audio_cleanup original: the decision is committed,
        // the async Storage delete is NOT yet acknowledged.
        if (e.kind === "audio_cleanup") {
          return { kind: "deletion_pending", intent: { intent: "delete", objectKey: "uploads/u1" } };
        }
        return { kind: "applied" };
      }),
    );
    // The state-kind original resolved to processed + failure metadata cleared:
    const o = s.exec<{ status: string; attempt_count: number; last_error: string | null; failed_at_ms: number | null }>(
      "SELECT status, attempt_count, last_error, failed_at_ms FROM scheduled_events WHERE id = 'state-1'",
    ).one();
    expect(o.status).toBe("processed");
    expect(o.attempt_count).toBe(0);
    expect(o.last_error).toBeNull();
    expect(o.failed_at_ms).toBeNull();
    expect(s.exec<{ status: string }>("SELECT status FROM scheduled_events WHERE id = 'cleanup_retry-state-1-1'").one().status).toBe("processed");
    // The audio_cleanup original RETAINS its failed status (the async
    // Storage delete owns the terminal transition — P1-1 R23); the CHILD is
    // the row in deletion_pending:
    const ac = s.exec<{ status: string; attempt_count: number }>(
      "SELECT status, attempt_count FROM scheduled_events WHERE id = 'ac-1'",
    ).one();
    expect(ac.status).toBe("failed");
    expect(ac.attempt_count).toBe(1); // the budget is untouched by the sync pass
    expect(s.exec<{ status: string }>("SELECT status FROM scheduled_events WHERE id = 'cleanup_retry-ac-1-1'").one().status).toBe("deletion_pending");
    // The handoff names the CHILD (executingEventId) + the original identity:
    expect(out.deletionPending).toEqual([
      expect.objectContaining({ executingEventId: "cleanup_retry-ac-1-1" }),
    ]);
    expect((out.deletionPending[0]!.originalEvent as { id: string }).id).toBe("ac-1");
    h.sql.close();
  });

  it("result_advance is the persisted result instant + 4 s, never handler time", () => {
    expect(resultAdvanceDeadline(1_000)).toBe(1_000 + RESULT_ADVANCE_MS);
  });
});
