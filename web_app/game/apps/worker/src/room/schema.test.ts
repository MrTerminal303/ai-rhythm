// W4 T6 — room SQLite schema: constraints exercised on real node:sqlite, not DDL text.
// The harness (../test-harness.js) opens a real `node:sqlite` database and runs the
// same DDL the Durable Object runs, so every assertion below is a constraint proof.
import { describe, expect, it } from "vitest";
import { PLAYING_TAIL_MS, RESULT_ADVANCE_MS, POOL } from "@airhythm/shared";
import {
  DDL,
  deriveDeadlines,
  ensureSchema,
  matchSeedHex,
  mintMatchSeed,
  migrateW4ToW5,
  resultAdvanceDeadline,
  type SqlLike,
} from "./schema.js";
import { makeState, makeW4FixtureState } from "../test-harness.js";
import { processDueEvents, nextDueMs } from "./scheduler.js";

const PHASES = ["LOBBY", "SYNC_START", "PLAYING", "ROUND_RESULT", "EXPIRED"] as const;
const W5_PHASES = [
  "LOBBY", "PICKING", "PICKING_FINAL", "PREPARING",
  "SYNC_START", "PLAYING", "ROUND_RESULT", "MATCH_RESULT", "EXPIRED",
] as const;
const SEED16 = new Uint8Array(16); // satisfies CHECK(length(match_seed) = 16)

type Harness = ReturnType<typeof makeState>;
type W4Fixture = ReturnType<typeof makeW4FixtureState>;

function userVersion(h: Harness | W4Fixture): number {
  // Read the app-owned version marker (the `schema_meta` table the code now
  // writes); the table is created lazily on first stamp, so a fresh DB
  // reports 0. A missing table would ERROR on SELECT, so guard with a
  // table-existence probe first.
  const has = h.sql
    .exec<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_meta'",
    )
    .toArray();
  if (has.length === 0) return 0;
  const rows = h.sql.exec<{ version: number }>("SELECT version FROM schema_meta LIMIT 1").toArray();
  return rows.length > 0 ? rows[0]!.version : 0;
}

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

  it("W5: the room.phase CHECK is the NINE-value W5 set; a W5 phase parses, ROUND_CLOSING does not", () => {
    const h = makeState(); // the harness runs the W5 DDL
    for (const p of W5_PHASES) roomInsert(h, `w5-${p}`, p);
    expect(() => roomInsert(h, "w5-bad", "ROUND_CLOSING")).toThrow(/CHECK/);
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

// ---------------------------------------------------------------------------
// W5 T5 — the round_selections DDL (P1-3 R28: T5 OWNS the table + index).
// ---------------------------------------------------------------------------

describe("W5 T5 — round_selections (the SOLE authoritative Selection store)", () => {
  it("fresh ensureSchema creates the table with the six columns; server_verified_at_ms is NOT NULL", () => {
    const h = makeState();
    const cols = h.sql
      .exec<{ name: string; notnull: number }>("SELECT * FROM pragma_table_info('round_selections')")
      .toArray()
      .map((c) => c.name);
    expect(cols).toEqual([
      "selection_id", "match_id", "round_id", "selection_json", "created_at_ms", "server_verified_at_ms",
    ]);
    const notnull = h.sql
      .exec<{ name: string; notnull: number }>("SELECT * FROM pragma_table_info('round_selections')")
      .toArray()
      .find((c) => c.name === "server_verified_at_ms")!;
    expect(notnull.notnull).toBe(1);
    h.sql.close();
  });

  it("ensureSchema run a SECOND time against the same database succeeds (IF NOT EXISTS is idempotent across a DO restart)", () => {
    const h = makeState();
    ensureSchema(h.sql as unknown as SqlLike); // a second boot
    h.sql.close();
  });

  it("round_selections_round is a UNIQUE index (not a plain index)", () => {
    const h = makeState();
    const idx = h.sql
      .exec<{ name: string; "unique": number }>(
        `SELECT name, "unique" FROM pragma_index_list('round_selections')`,
      )
      .toArray();
    const unique = idx.find((i) => i.name === "round_selections_round")!;
    expect(unique.unique).toBe(1);
    h.sql.close();
  });

  it("an INSERTed row re-reads byte-identical after a re-run ensureSchema (restart restoration proof at the DDL level)", () => {
    const h = makeState();
    const s = h.sql;
    const selJson = JSON.stringify({ selectionId: "sel-1", audioSource: "pool" });
    s.exec(
      `INSERT INTO round_selections (selection_id, match_id, round_id, selection_json, created_at_ms, server_verified_at_ms)
       VALUES ('sel-1', ?, 'rnd-1', ?, 0, 0)`,
      "00".repeat(16),
      selJson,
    );
    ensureSchema(s as unknown as SqlLike); // a simulated DO restart
    const row = s
      .exec<{ selection_json: string; match_id: string }>(
        "SELECT selection_json, match_id FROM round_selections WHERE selection_id = 'sel-1'",
      )
      .one();
    expect(row.selection_json).toBe(selJson); // byte-identical
    expect(row.match_id).toBe("00".repeat(16));
    h.sql.close();
  });

  it("a 32-char value with an invalid character or UPPERCASE hex is rejected by the match_id GLOB CHECK", () => {
    const h = makeState();
    const s = h.sql;
    // An invalid character ('g') inside 32 hex chars:
    expect(() =>
      s.exec(
        `INSERT INTO round_selections (selection_id, match_id, round_id, selection_json, created_at_ms, server_verified_at_ms)
         VALUES ('sel-bad', '0123456789abcdef0123456789abcgff', 'rnd', '{}', 0, 0)`,
      ),
    ).toThrow(/CHECK|constraint/);
    // UPPERCASE hex: the GLOB `*[^0-9a-f]*` rejects it (P2-3 R35):
    expect(() =>
      s.exec(
        `INSERT INTO round_selections (selection_id, match_id, round_id, selection_json, created_at_ms, server_verified_at_ms)
         VALUES ('sel-upper', '0123456789ABCDEF0123456789ABCDEF', 'rnd', '{}', 0, 0)`,
      ),
    ).toThrow(/CHECK|constraint/);
    h.sql.close();
  });
});

// ---------------------------------------------------------------------------
// W5 T5 — the W4→W5 migration boot tests (P0-1 R11: the W4-fixture is
// built in the W4 shape with user_version left at its DEFAULT 0; the
// migration branch runs + lands at user_version = 2).
// ---------------------------------------------------------------------------

function seedW4Room(
  f: W4Fixture,
  o: {
    code?: string;
    phase?: string;
    host_id?: string | null;
    next_alarm_ms?: number | null;
    next_alarm_kind?: string | null;
    last_result_json?: string | null;
    result_created_ms?: number | null;
    selected_pool_id?: string | null;
    selected_content_hash?: string | null;
    round_attempt_id?: string | null;
    revision?: number;
    seed?: Uint8Array;
  } = {},
): void {
  const seed = o.seed ?? new Uint8Array(16).fill(7);
  f.sql
    .exec(
      `INSERT INTO room (code, generation, host_id, match_seed, created_ms, phase, revision,
         selected_pool_id, selected_content_hash, round_attempt_id,
         next_alarm_ms, next_alarm_kind, last_result_json, result_created_ms)
       VALUES (?, 'g', ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      o.code ?? "AAAAAA",
      o.host_id ?? null,
      seed,
      o.phase ?? "LOBBY",
      o.revision ?? 0,
      o.selected_pool_id ?? null,
      o.selected_content_hash ?? null,
      o.round_attempt_id ?? null,
      o.next_alarm_ms ?? null,
      o.next_alarm_kind ?? null,
      o.last_result_json ?? null,
      o.result_created_ms ?? null,
    );
}

function seedW4Player(f: W4Fixture, playerId: string, slot: 1 | 2): void {
  f.sql
    .exec(
      `INSERT INTO players (player_id, slot, display_name, ready, connected, socket_gen)
       VALUES (?, ?, 'name', 0, 1, 0)`,
      playerId,
      slot,
    );
}

describe("W5 T5 — the W4→W5 migration (P0-1 R11 + P0-2 R29 + P0-1 R31 + P1-3 R33/R34)", () => {
  it("(1) an actual W4 fixture with user_version=0 + real room/player/round data → the legacy branch runs + lands at user_version=2 + pre-existing records preserved", () => {
    const f = makeW4FixtureState();
    const s = f.sql;
    seedW4Room(f, { code: "AAAAAA", phase: "LOBBY", host_id: "u1" });
    seedW4Room(f, { code: "BBBBBB", phase: "LOBBY", host_id: "u2" });
    seedW4Player(f, "u1", 1);
    seedW4Player(f, "u2", 2);
    // A finished round row (the W4 `rounds` table carries forward):
    s.exec(
      "INSERT INTO rounds (round_id, pool_id, song_key, content_hash) VALUES ('r1', 'short', 'file:w4-short', 'h')",
    );
    expect(userVersion(f)).toBe(0); // the W4 marker: NEVER stamped

    // Run the W5 boot over the W4 fixture:
    const txn = f.state.storage.transactionSync;
    txn(() => {
      ensureSchema(s as unknown as SqlLike, f.state.storage as never);
    });

    // P0-2 R29: the migration's row-count check passed (room count before
    // the DROP === after); the post-migration room count matches:
    const roomCount = s.exec<{ c: number }>("SELECT count(*) AS c FROM room").one().c;
    expect(roomCount).toBe(2);
    // P0-1 R31: all 14 W4 source columns preserved on each row:
    const rowA = s
      .exec<Record<string, unknown>>("SELECT * FROM room WHERE code = 'AAAAAA'")
      .one();
    const rowB = s.exec<Record<string, unknown>>("SELECT * FROM room WHERE code = 'BBBBBB'").one();
    for (const col of [
      "code", "generation", "host_id", "match_seed", "created_ms", "phase",
      "revision", "selected_pool_id", "selected_content_hash", "round_attempt_id",
      "next_alarm_ms", "next_alarm_kind", "last_result_json", "result_created_ms",
    ]) {
      expect(rowA[col], `AAAAAA.${col} preserved`).toBeDefined();
      expect(rowB[col], `BBBBBB.${col} preserved`).toBeDefined();
    }
    // P0-1 R31 (9): every W5-only column on each migrated row carries its
    // specified default:
    for (const row of [rowA, rowB]) {
      expect(row.format).toBe("BO3");
      expect(row.player1_wins).toBe(0);
      expect(row.player2_wins).toBe(0);
      expect(row.rounds_finalized).toBe(0);
      expect(row.pick_attempt_id).toBeNull();
      expect(row.pick_attempt_number).toBe(0);
      expect(row.pick_attempt_started_ms).toBeNull();
      expect(row.pick_attempt_deadline_ms).toBeNull();
      expect(row.picker_slot).toBeNull();
      expect(row.preparing_started_ms).toBeNull();
      expect(row.preparing_deadline_ms).toBeNull();
      expect(row.preparing_extended).toBe(0);
      expect(row.match_result_json).toBeNull();
      expect(row.match_end_reason).toBeNull();
    }
    // P0-1 R31 (8): each migrated room's match_id is a distinct 32-char
    // lowercase hex string:
    const matchIdA = rowA.match_id as string;
    const matchIdB = rowB.match_id as string;
    expect(matchIdA).toMatch(/^[0-9a-f]{32}$/);
    expect(matchIdB).toMatch(/^[0-9a-f]{32}$/);
    expect(matchIdA).not.toBe(matchIdB);
    // P0-1 R11: user_version reads 2 AFTER the upgrade:
    expect(userVersion(f)).toBe(2);
    // P0-2 R29: the migrated room's column set + CHECKs are the W5 target
    // (room_w5 IS the target schema — no later ALTER needed): the W5-only
    // column match_result_json is now readable/writable on the table:
    s.exec("UPDATE room SET match_result_json = ? WHERE code = 'AAAAAA'", "{}");
    expect(s.exec<{ match_result_json: string }>("SELECT match_result_json FROM room WHERE code = 'AAAAAA'").one().match_result_json).toBe("{}");
    // P0-2 R29: the four new players columns exist on the EXISTING rows with
    // their defaults:
    for (const pid of ["u1", "u2"]) {
      const p = s.exec<Record<string, unknown>>("SELECT * FROM players WHERE player_id = ?", pid).one();
      expect(p.pending_forfeit).toBe(0);
      expect(p.forfeit_arbitration_deadline_ms).toBe(0);
      expect(p.disconnect_generation).toBe(0);
      expect(p.settings_snapshot_json).toBeNull();
    }
    // P0-2 R29 (6): the W4 rounds/players/event_log tables are carried
    // forward (NOT rebuilt — the migration only rebuilds room): the
    // pre-existing round row is still there:
    expect(s.exec<{ c: number }>("SELECT count(*) AS c FROM rounds WHERE round_id = 'r1'").one().c).toBe(1);
    f.sql.close();
  });

  it("(2) a fresh database with zero application tables → the fresh-schema branch creates all W5 tables + lands at user_version=2", () => {
    const f = makeW4FixtureState(); // the W4 fixture starts with W4 tables;
    // a TRUE fresh DB has NO application tables at all. The harness's
    // makeState already ran the W5 DDL (the fresh-schema proof is there);
    // this case exercises ensureSchema's FRESH branch on a version-0 DB
    // with zero non-system tables — simulate by dropping the W4 room table
    // (the detector's "no app tables" path):
    const s = f.sql;
    s.exec("DROP TABLE room");
    // version-0 + no room table → the fail-closed path for a version-0 DB
    // with a NON-ROOM app table is NOT this case (zero tables = fresh).
    // A fully empty DB (only system tables) is the fresh-schema branch:
    const empty = makeW4FixtureState();
    const es = empty.sql;
    // Drop every W4 application table to simulate a brand-new empty DB:
    for (const t of ["room", "rounds", "chart_targets", "target_judgements", "players", "event_log"]) {
      es.exec(`DROP TABLE IF EXISTS ${t}`);
    }
    es.exec("DROP INDEX IF EXISTS idx_target_judgements");
    expect(userVersion(empty)).toBe(0);
    empty.state.storage.transactionSync(() => {
      ensureSchema(es as unknown as SqlLike, empty.state.storage as never);
    });
    expect(userVersion(empty)).toBe(2);
    // All W5 tables now exist:
    for (const t of ["room", "players", "audio_readiness", "visibility_episodes", "round_selections", "scheduled_events"]) {
      const exists = es.exec<{ c: number }>(
        "SELECT count(*) AS c FROM sqlite_master WHERE type IN ('table','index') AND name = ?", t,
      ).one().c;
      expect(exists, `W5 table ${t}`).toBeGreaterThanOrEqual(1);
    }
    s.close();
    es.close();
  });

  it("(3) a version-0 DB with a non-system table present but NO room table → fail-closed W5_MIGRATION_STATE_UNRECOGNIZED + no table modified", () => {
    const f = makeW4FixtureState();
    const s = f.sql;
    // Simulate a partially-initialized DB: drop room (the migration key),
    // leave players/rounds/etc. in place:
    s.exec("DROP TABLE room");
    // A room row seeded BEFORE the failed boot must survive:
    s.exec(
      "INSERT INTO players (player_id, slot, display_name, ready, connected, socket_gen) VALUES ('solo', 1, 'x', 0, 1, 0)",
    );
    let threw = false;
    try {
      f.state.storage.transactionSync(() => {
        ensureSchema(s as unknown as SqlLike, f.state.storage as never);
      });
    } catch (e) {
      threw = true;
      expect((e as Error).message).toContain("W5_MIGRATION_STATE_UNRECOGNIZED");
    }
    expect(threw).toBe(true);
    // P0-2 R29: NO table was modified — user_version still 0, the seeded
    // player row intact:
    expect(userVersion(f)).toBe(0);
    expect(s.exec<{ c: number }>("SELECT count(*) AS c FROM players WHERE player_id = 'solo'").one().c).toBe(1);
    f.sql.close();
  });

  it("(4) a version-0 DB with a room table whose phase CHECK is an unrecognized set (7 values) → fail-closed + no modification", () => {
    const f = makeW4FixtureState();
    const s = f.sql;
    // Build a DAMAGED W4-like room: the W4 fixture's room has the W4
    // 5-value CHECK. Simulate a 7-value set by dropping + recreating room
    // with an unrecognized CHECK (neither W4's 5 nor W5's 9):
    s.exec("DROP TABLE room");
    s.exec(`CREATE TABLE room (
      code TEXT PRIMARY KEY,
      generation TEXT NOT NULL,
      host_id TEXT NULL,
      match_seed BLOB NOT NULL CHECK (length(match_seed) = 16),
      created_ms INTEGER NOT NULL CHECK (created_ms >= 0),
      phase TEXT NOT NULL CHECK (phase IN ('LOBBY','SYNC_START','PLAYING','ROUND_RESULT','EXPIRED','PICKING','PREPARING')),
      revision INTEGER NOT NULL CHECK (revision >= 0),
      selected_pool_id TEXT NULL,
      selected_content_hash TEXT NULL,
      round_attempt_id TEXT NULL,
      next_alarm_ms INTEGER NULL,
      next_alarm_kind TEXT NULL,
      last_result_json TEXT NULL,
      result_created_ms INTEGER NULL
    ) STRICT`);
    let threw = false;
    try {
      f.state.storage.transactionSync(() => {
        ensureSchema(s as unknown as SqlLike, f.state.storage as never);
      });
    } catch (e) {
      threw = true;
      expect((e as Error).message).toContain("W5_MIGRATION_STATE_UNRECOGNIZED");
    }
    expect(threw).toBe(true);
    // user_version still 0:
    expect(userVersion(f)).toBe(0);
    f.sql.close();
  });

  it("(5) a successful migration followed by a second boot → no data changes, no re-migration, user_version still 2 (idempotent)", () => {
    const f = makeW4FixtureState();
    const s = f.sql;
    seedW4Room(f, { code: "AAAAAA", phase: "LOBBY", host_id: "u1" });
    seedW4Player(f, "u1", 1);
    const txn = f.state.storage.transactionSync;
    txn(() => { ensureSchema(s as unknown as SqlLike, f.state.storage as never); });
    const matchIdAfterFirst = s.exec<Record<string, unknown>>("SELECT match_id FROM room WHERE code = 'AAAAAA'").one().match_id;
    const revisionAfterFirst = s.exec<Record<string, unknown>>("SELECT revision FROM room WHERE code = 'AAAAAA'").one().revision;
    // A SECOND boot over the same upgraded database:
    txn(() => { ensureSchema(s as unknown as SqlLike, f.state.storage as never); });
    // No data changes (the second boot is a no-op: version already 2):
    expect(s.exec<Record<string, unknown>>("SELECT match_id FROM room WHERE code = 'AAAAAA'").one().match_id).toBe(matchIdAfterFirst);
    expect(s.exec<Record<string, unknown>>("SELECT revision FROM room WHERE code = 'AAAAAA'").one().revision).toBe(revisionAfterFirst);
    expect(userVersion(f)).toBe(2);
    f.sql.close();
  });

  it("(6) pre-existing room/players/rounds records + their indexes are asserted present after the migration (carried forward, NOT rebuilt)", () => {
    const f = makeW4FixtureState();
    const s = f.sql;
    seedW4Room(f, { code: "CCCCC", phase: "LOBBY" });
    seedW4Player(f, "u3", 1);
    s.exec("INSERT INTO rounds (round_id, pool_id, song_key, content_hash) VALUES ('round-x', 'short', 'file:w4-short', 'h')");
    s.exec("INSERT INTO event_log (round_id, log_order, entry_kind, player_id, outcomes_json) VALUES ('round-x', 0, 'batch', 'u3', '[]')");
    const txn = f.state.storage.transactionSync;
    txn(() => { ensureSchema(s as unknown as SqlLike, f.state.storage as never); });
    // The room row survived the rebuild:
    expect(s.exec<{ c: number }>("SELECT count(*) AS c FROM room WHERE code = 'CCCCC'").one().c).toBe(1);
    // players + rounds + event_log carried forward (their W4 definitions
    // + rows):
    expect(s.exec<{ c: number }>("SELECT count(*) AS c FROM players WHERE player_id = 'u3'").one().c).toBe(1);
    expect(s.exec<{ c: number }>("SELECT count(*) AS c FROM rounds WHERE round_id = 'round-x'").one().c).toBe(1);
    expect(s.exec<{ c: number }>("SELECT count(*) AS c FROM event_log WHERE round_id = 'round-x'").one().c).toBe(1);
    // The carried-forward tables keep their indexes:
    const idxExists = s.exec<{ c: number }>(
      "SELECT count(*) AS c FROM sqlite_master WHERE type = 'index' AND name = 'idx_target_judgements'",
    ).one().c;
    expect(idxExists).toBe(1);
    f.sql.close();
  });

  it("M8 — the five W7 cast-economy columns exist with correct defaults on MIGRATED rows, and a migration→SELECT energy→cast-query smoke passes", () => {
    const f = makeW4FixtureState();
    const s = f.sql;
    seedW4Room(f, { code: "M8", phase: "PLAYING", host_id: "u1" });
    seedW4Player(f, "u1", 1);
    f.state.storage.transactionSync(() => {
      ensureSchema(s as unknown as SqlLike, f.state.storage as never);
    });
    // All five W7 columns exist on the MIGRATED player row with their DDL defaults
    // (energy REAL 0, last_cast_ms/last_cast_seq/immunity_end_ms INTEGER 0, has_shield 0).
    const p = s.exec<{
      energy: number; last_cast_ms: number; last_cast_seq: number;
      immunity_end_ms: number; has_shield: number;
    }>("SELECT energy, last_cast_ms, last_cast_seq, immunity_end_ms, has_shield FROM players WHERE player_id = 'u1'").one();
    expect(p.energy).toBe(0);
    expect(p.last_cast_ms).toBe(0);
    expect(p.last_cast_seq).toBe(0);
    expect(p.immunity_end_ms).toBe(0);
    expect(p.has_shield).toBe(0);
    // The cast-query smoke — the exact UPDATE handleCast's payAndAnchor runs
    // (the original runtime bug this DDL fix came from: a missing column threw
    // here on the first cast after a W4 migration). It must now be a no-throw.
    s.exec(
      "UPDATE players SET energy = ?, last_cast_ms = ?, last_cast_seq = ? WHERE player_id = ?",
      55, 123, 1, "u1",
    );
    const p2 = s.exec<{ energy: number; last_cast_ms: number; last_cast_seq: number }>(
      "SELECT energy, last_cast_ms, last_cast_seq FROM players WHERE player_id = 'u1'",
    ).one();
    expect(p2.energy).toBe(55);
    expect(p2.last_cast_ms).toBe(123);
    expect(p2.last_cast_seq).toBe(1);
    f.sql.close();
  });

  it("(7) SEED two W4 room rows with DIFFERENT values across all 14 source columns → EVERY one of the 14 is preserved exactly on each row (P0-1 R31)", () => {
    const f = makeW4FixtureState();
    const s = f.sql;
    const seedA = new Uint8Array(16).fill(1);
    const seedB = new Uint8Array(16).fill(2);
    // Row 1: distinct values (host u1, idle alarm, no last_result):
    seedW4Room(f, {
      code: "AAAAAA", phase: "LOBBY", host_id: "u1",
      next_alarm_ms: 1_000_000, next_alarm_kind: "idle",
      last_result_json: null, result_created_ms: null,
      selected_pool_id: "short", selected_content_hash: "hashA",
      round_attempt_id: "attempt-A", revision: 3, seed: seedA,
    });
    // Row 2: distinct values (host u2, chart_end alarm, a last_result_json):
    seedW4Room(f, {
      code: "BBBBBB", phase: "PLAYING", host_id: "u2",
      next_alarm_ms: 2_000_000, next_alarm_kind: "chart_end",
      last_result_json: JSON.stringify({ roundId: "r1" }), result_created_ms: 1_700_000_000_000,
      selected_pool_id: "file:w1-fixture",
      selected_content_hash: POOL.find((p) => p.songKey === "file:w1-fixture")!.beatmapContentHash,
      round_attempt_id: "attempt-B", revision: 7, seed: seedB,
    });
    const txn = f.state.storage.transactionSync;
    txn(() => { ensureSchema(s as unknown as SqlLike, f.state.storage as never); });
    for (const [code, expected] of [
      ["AAAAAA", { host_id: "u1", next_alarm_ms: 1_000_000, next_alarm_kind: "idle", last_result_json: null, result_created_ms: null, selected_pool_id: "short", selected_content_hash: "hashA", round_attempt_id: "attempt-A", revision: 3, phase: "LOBBY" }],
      ["BBBBBB", { host_id: "u2", next_alarm_ms: 2_000_000, next_alarm_kind: "chart_end", last_result_json: JSON.stringify({ roundId: "r1" }), result_created_ms: 1_700_000_000_000, selected_pool_id: "file:w1-fixture", selected_content_hash: POOL.find((p) => p.songKey === "file:w1-fixture")!.beatmapContentHash, round_attempt_id: "attempt-B", revision: 7, phase: "PLAYING" }],
    ] as const) {
      const row = s.exec<Record<string, unknown>>("SELECT * FROM room WHERE code = ?", code).one();
      for (const [col, val] of Object.entries(expected)) {
        expect(row[col], `${code}.${col}`).toEqual(val);
      }
      // match_seed byte-compare:
      const seedVal = row.match_seed as ArrayBuffer | Uint8Array;
      const bytes = seedVal instanceof Uint8Array ? seedVal : new Uint8Array(seedVal);
      const expSeed = code === "AAAAAA" ? seedA : seedB;
      expect(Array.from(bytes)).toEqual(Array.from(expSeed));
    }
    f.sql.close();
  });

  it("(10) a simulated INSERT FAILURE part-way through the loop → the ENTIRE migration rolled back: the W4 room table is still present with its original rows, room_w5 was dropped, user_version is still 0", () => {
    const f = makeW4FixtureState();
    const s = f.sql;
    seedW4Room(f, { code: "AAAAAA", phase: "LOBBY", host_id: "u1" });
    seedW4Room(f, { code: "BBBBBB", phase: "LOBBY", host_id: "u2" });
    // Simulate a constraint error on the SECOND row's INSERT: monkey-patch
    // the exec so the second room_w5 INSERT throws. The migration runs in
    // ONE transaction, so the whole thing (including the user_version stamp
    // + the DROP/rename) rolls back.
    let callCount = 0;
    // The INSERT INTO room_w5 is the 29-column statement (the 15-bound-?
    // one). Count calls that insert into room_w5; the 2nd throws:
    const origExecRef: (q: string, ...b: unknown[]) => import("../test-harness.js").SqlCursor<unknown> = (
      s as unknown as { exec: (q: string, ...b: unknown[]) => import("../test-harness.js").SqlCursor<unknown> }
    ).exec;
    (s as unknown as { exec: typeof origExecRef }).exec = function (q: string, ...b: unknown[]) {
      if (q.startsWith("INSERT INTO room_w5")) callCount++;
      if (q.startsWith("INSERT INTO room_w5") && callCount === 2) {
        throw new Error("simulated W4 fixture constraint error on row 2");
      }
      return origExecRef.call(s, q, ...b);
    };
    let threw = false;
    try {
      f.state.storage.transactionSync(() => {
        ensureSchema(s as unknown as SqlLike, f.state.storage as never);
      });
    } catch (e) {
      threw = true;
      expect((e as Error).message).toContain("simulated W4 fixture constraint error");
    }
    expect(threw).toBe(true);
    // The rollback: the W4 room table is still present with BOTH original rows,
    // user_version is still 0 (the PRAGMA user_version = 2 was inside the
    // rolled-back transaction and did not stick):
    expect(s.exec<{ c: number }>("SELECT count(*) AS c FROM room").one().c).toBe(2);
    expect(userVersion(f)).toBe(0);
    // room_w5 was rolled back (the DROP/RENAME never committed):
    expect(s.exec<{ c: number }>("SELECT count(*) AS c FROM sqlite_master WHERE type = 'table' AND name = 'room_w5'").one().c).toBe(0);
    f.sql.close();
  });

  it("(12) a W4 room in SYNC_START (a real active phase) with selected_pool_id + selected_content_hash + round_attempt_id → the migration populates a round_selections row with audioSource/beatmapSource both 'pool' + the pool keys (P1-1 R33: audioContentHash ≠ beatmapContentHash, resolved from the bundled manifest)", () => {
    const f = makeW4FixtureState();
    const s = f.sql;
    // The W4 fixture's pool manifest entry: the bundled pool's `file:w4-short`
    // slot. Its beatmapContentHash is the legacy `selected_content_hash`;
    // its audioContentHash is a DISTINCT value (P1-1 R34: the fixture's
    // manifest entry has two distinct hashes — the migration resolves both
    // from the manifest, never reusing the legacy hash for both fields).
    const entry = POOL.find((p) => p.songKey === "file:w4-short")!;
    expect(entry.audioContentHash).not.toBe(entry.beatmapContentHash);
    seedW4Room(f, {
      code: "DDDDDD", phase: "SYNC_START",
      selected_pool_id: "file:w4-short",
      selected_content_hash: entry.beatmapContentHash, // the legacy validation passes
      round_attempt_id: "round-x",
    });
    const txn = f.state.storage.transactionSync;
    txn(() => { ensureSchema(s as unknown as SqlLike, f.state.storage as never); });
    const sel = s.exec<{ selection_json: string; round_id: string }>(
      "SELECT selection_json, round_id FROM round_selections WHERE round_id = 'round-x'",
    ).one();
    expect(sel.round_id).toBe("round-x");
    const parsed = JSON.parse(sel.selection_json) as Record<string, unknown>;
    expect(parsed.audioSource).toBe("pool");
    expect(parsed.beatmapSource).toBe("pool");
    expect(parsed.poolAudioKey).toBe("file:w4-short");
    expect(parsed.poolBeatmapKey).toBe("file:w4-short");
    // P1-1 R33: audioContentHash = the manifest's audio hash (NOT the legacy
    // hash), beatmapContentHash = the manifest's beatmap hash (= the legacy
    // hash):
    expect(parsed.audioContentHash).toBe(entry.audioContentHash);
    expect(parsed.beatmapContentHash).toBe(entry.beatmapContentHash);
    expect(parsed.audioContentHash).not.toBe(parsed.beatmapContentHash);
    f.sql.close();
  });

  it("(13) a W4 room in LOBBY → NO round_selections row is written (no active round; getRoundSelection returning null is the correct W4-LOBBY outcome)", () => {
    const f = makeW4FixtureState();
    const s = f.sql;
    seedW4Room(f, { code: "EEEEEE", phase: "LOBBY" });
    f.state.storage.transactionSync(() => {
      ensureSchema(s as unknown as SqlLike, f.state.storage as never);
    });
    expect(s.exec<{ c: number }>("SELECT count(*) AS c FROM round_selections").one().c).toBe(0);
    f.sql.close();
  });

  it("(14) for each ACTIVE phase (SYNC_START, PLAYING, ROUND_RESULT): the migrated room's phase is preserved exactly + its round_selections row is present", () => {
    const entry = POOL.find((p) => p.songKey === "file:w4-short")!;
    for (const phase of ["SYNC_START", "PLAYING", "ROUND_RESULT"]) {
      const f = makeW4FixtureState();
      const s = f.sql;
      seedW4Room(f, {
        code: `A${phase}`, phase,
        selected_pool_id: "file:w4-short",
        selected_content_hash: entry.beatmapContentHash,
        round_attempt_id: `round-${phase}`,
      });
      f.state.storage.transactionSync(() => {
        ensureSchema(s as unknown as SqlLike, f.state.storage as never);
      });
      const row = s.exec<{ phase: string }>("SELECT phase FROM room WHERE code = ?", `A${phase}`).one();
      expect(row.phase).toBe(phase); // preserved exactly
      expect(s.exec<{ c: number }>("SELECT count(*) AS c FROM round_selections WHERE round_id = ?", `round-${phase}`).one().c).toBe(1);
      f.sql.close();
    }
  });

  it("P1-1 R33 fail-closed (a): selected_pool_id absent from the manifest → W5_MIGRATION_POOL_KEY_NOT_IN_MANIFEST + rollback + user_version still 0", () => {
    const f = makeW4FixtureState();
    const s = f.sql;
    seedW4Room(f, {
      code: "FFFFF", phase: "SYNC_START",
      selected_pool_id: "file:not-in-manifest", // not a bundled pool key
      selected_content_hash: "anything",
      round_attempt_id: "round-f",
    });
    let threw = false;
    try {
      f.state.storage.transactionSync(() => {
        ensureSchema(s as unknown as SqlLike, f.state.storage as never);
      });
    } catch (e) {
      threw = true;
      expect((e as Error).message).toContain("W5_MIGRATION_POOL_KEY_NOT_IN_MANIFEST");
    }
    expect(threw).toBe(true);
    // The rollback: the W4 room table + its row survive, user_version 0:
    expect(s.exec<{ c: number }>("SELECT count(*) AS c FROM room WHERE code = 'FFFFF'").one().c).toBe(1);
    expect(userVersion(f)).toBe(0);
    f.sql.close();
  });

  it("P1-1 R33 fail-closed (b): selected_content_hash ≠ entry.beatmapContentHash → W5_MIGRATION_LEGACY_HASH_MISMATCH + rollback + user_version still 0", () => {
    const entry = POOL.find((p) => p.songKey === "file:w4-short")!;
    const f = makeW4FixtureState();
    const s = f.sql;
    seedW4Room(f, {
      code: "GGGGG", phase: "SYNC_START",
      selected_pool_id: "file:w4-short",
      selected_content_hash: "a-wrong-hash", // disagrees with the manifest
      round_attempt_id: "round-g",
    });
    let threw = false;
    try {
      f.state.storage.transactionSync(() => {
        ensureSchema(s as unknown as SqlLike, f.state.storage as never);
      });
    } catch (e) {
      threw = true;
      expect((e as Error).message).toContain("W5_MIGRATION_LEGACY_HASH_MISMATCH");
    }
    expect(threw).toBe(true);
    expect(s.exec<{ c: number }>("SELECT count(*) AS c FROM room WHERE code = 'GGGGG'").one().c).toBe(1);
    expect(userVersion(f)).toBe(0);
    f.sql.close();
  });

  it("(15) a W4 room in ROUND_RESULT with next_alarm_kind='result_advance' + a FUTURE next_alarm_ms → after migration, a scheduled_events row with kind='state', payload.phase='ROUND_RESULT', due_ms = the persisted next_alarm_ms, status='pending'; nextDueMs returns that instant", () => {
    const f = makeW4FixtureState();
    const s = f.sql;
    const T0 = 1_000_000;
    seedW4Room(f, {
      code: "H1", phase: "ROUND_RESULT",
      next_alarm_ms: T0 + 4_000, next_alarm_kind: "result_advance",
    });
    f.state.storage.transactionSync(() => {
      ensureSchema(s as unknown as SqlLike, f.state.storage as never);
    });
    const ev = s.exec<{ kind: string; due_ms: number; payload_json: string; status: string }>(
      "SELECT kind, due_ms, payload_json, status FROM scheduled_events WHERE id = 'w4-migrated-H1-result_advance'",
    ).one();
    expect(ev.kind).toBe("state");
    expect(ev.status).toBe("pending");
    expect(ev.due_ms).toBe(T0 + 4_000);
    const payload = JSON.parse(ev.payload_json) as { phase: string; deadlineMs: number };
    expect(payload.phase).toBe("ROUND_RESULT");
    expect(payload.deadlineMs).toBe(T0 + 4_000);
    // nextDueMs (the physical-alarm input) returns that instant:
    expect(nextDueMs(s as unknown as SqlLike)).toBe(T0 + 4_000);
    f.sql.close();
  });

  it("(16) a W4 room in PLAYING with next_alarm_kind='chart_end' + an OVERDUE next_alarm_ms → after migration, the scheduled_events row exists with the same mapping; the boot-pass processDueEvents selects it", () => {
    const f = makeW4FixtureState();
    const s = f.sql;
    const T0 = 1_000_000;
    seedW4Room(f, {
      code: "H2", phase: "PLAYING",
      next_alarm_ms: T0 - 1_000, next_alarm_kind: "chart_end", // OVERDUE
    });
    f.state.storage.transactionSync(() => {
      ensureSchema(s as unknown as SqlLike, f.state.storage as never);
    });
    const ev = s.exec<{ due_ms: number; payload_json: string; status: string }>(
      "SELECT due_ms, payload_json, status FROM scheduled_events WHERE id = 'w4-migrated-H2-chart_end'",
    ).one();
    expect(ev.status).toBe("pending");
    expect(ev.due_ms).toBe(T0 - 1_000);
    const payload = JSON.parse(ev.payload_json) as { phase: string };
    expect(payload.phase).toBe("PLAYING");
    // The boot-pass processDueEvents (the reconcileOverdue's inner pass)
    // selects it as the FIRST due event (it is overdue):
    const due = f.state.storage.transactionSync(() =>
      processDueEvents(s as unknown as SqlLike, T0, (t, e) => ({ kind: "applied" })),
    );
    expect(due.processed).toContain("w4-migrated-H2-chart_end");
    f.sql.close();
  });

  it("(17) a W4 room in LOBBY with next_alarm_kind='idle' + a FUTURE next_alarm_ms → after migration, a scheduled_events row with kind='state', payload.phase='LOBBY', due_ms = the persisted value, status='pending' (P1-3 R34: the idle deadline is preserved as a persisted event, NOT dropped)", () => {
    const f = makeW4FixtureState();
    const s = f.sql;
    const T0 = 2_000_000;
    seedW4Room(f, {
      code: "H3", phase: "LOBBY",
      next_alarm_ms: T0 + 30_000, next_alarm_kind: "idle",
    });
    f.state.storage.transactionSync(() => {
      ensureSchema(s as unknown as SqlLike, f.state.storage as never);
    });
    const ev = s.exec<{ kind: string; due_ms: number; payload_json: string; status: string }>(
      "SELECT kind, due_ms, payload_json, status FROM scheduled_events WHERE id = 'w4-migrated-H3-idle'",
    ).one();
    expect(ev.kind).toBe("state");
    expect(ev.status).toBe("pending");
    expect(ev.due_ms).toBe(T0 + 30_000);
    const payload = JSON.parse(ev.payload_json) as { phase: string };
    expect(payload.phase).toBe("LOBBY");
    f.sql.close();
  });

  it("(18) a W4 room in LOBBY with next_alarm_kind='idle' + an OVERDUE next_alarm_ms → after migration, the scheduled_events row is immediately overdue; the boot-pass processDueEvents selects it", () => {
    const f = makeW4FixtureState();
    const s = f.sql;
    const T0 = 3_000_000;
    seedW4Room(f, {
      code: "H4", phase: "LOBBY",
      next_alarm_ms: T0 - 5_000, next_alarm_kind: "idle", // OVERDUE
    });
    f.state.storage.transactionSync(() => {
      ensureSchema(s as unknown as SqlLike, f.state.storage as never);
    });
    const ev = s.exec<{ due_ms: number; status: string }>(
      "SELECT due_ms, status FROM scheduled_events WHERE id = 'w4-migrated-H4-idle'",
    ).one();
    expect(ev.status).toBe("pending");
    expect(ev.due_ms).toBe(T0 - 5_000); // in the past
    // The boot-pass processDueEvents selects it:
    const due = f.state.storage.transactionSync(() =>
      processDueEvents(s as unknown as SqlLike, T0, (t, e) => ({ kind: "applied" })),
    );
    expect(due.processed).toContain("w4-migrated-H4-idle");
    f.sql.close();
  });
});

// ---------------------------------------------------------------------------
// W5 T6 — the audio_intents DDL (P1-2 R21 four-state contract + P1-4 R24/R25
// all-or-nothing verified_* CHECK + P1-1 R39 partial unique index).
// ---------------------------------------------------------------------------

describe("W5 T6 — audio_intents (the P1-2 R21 four-state lifecycle)", () => {
  const MATCH = "00".repeat(16);
  const SHA_OK = "ab".repeat(32);
  const FULL = {
    sha256: SHA_OK,
    durationMs: 120_000,
    codec: "mp3",
    sampleRate: 44100,
    channels: 2,
  };

  function insIntent(h: ReturnType<typeof makeState>, o: {
    uploadId: string;
    status: string;
    roundId?: string;
    sha256?: string | null;
    durationMs?: number | null;
    codec?: string | null;
    sampleRate?: number | null;
    channels?: number | null;
  }): void {
    h.sql.exec(
      `INSERT INTO audio_intents
         (upload_id, room_id, match_id, round_id, player_id, object_key, status, created_ms, expires_ms,
          verified_sha256, verified_duration_ms, verified_codec, verified_sample_rate, verified_channels)
       VALUES (?, 'AB12CD', ?, ?, 'p1', 'k', ?, 0, 86_400_000, ?, ?, ?, ?, ?)`,
      o.uploadId,
      MATCH,
      o.roundId ?? "r1",
      o.status,
      o.sha256 ?? null,
      o.durationMs ?? null,
      o.codec ?? null,
      o.sampleRate ?? null,
      o.channels ?? null,
    );
  }

  it("an 'open' row MUST have all five verified_* NULL; 'verified'/'committed' MUST have all five populated (P1-4 R25 all-or-nothing CHECK)", () => {
    const h = makeState();
    insIntent(h, { uploadId: "u-open", status: "open" });
    // open + any populated verified column → REJECTED:
    expect(() =>
      insIntent(h, { uploadId: "u-open-partial", status: "open", ...FULL }),
    ).toThrow(/CHECK|constraint/i);
    // verified + all five populated → accepted:
    insIntent(h, { uploadId: "u-verified", status: "verified", ...FULL });
    // verified + partial metadata → REJECTED:
    expect(() =>
      insIntent(h, { uploadId: "u-verified-partial", status: "verified", sha256: SHA_OK, durationMs: 120_000 }),
    ).toThrow(/CHECK|constraint/i);
    // committed + all five populated → accepted:
    insIntent(h, { uploadId: "u-committed", status: "committed", ...FULL });
    // orphaned + all NULL → accepted; orphaned + all populated → accepted:
    insIntent(h, { uploadId: "u-orphan-none", status: "orphaned" });
    insIntent(h, { uploadId: "u-orphan-full", status: "orphaned", ...FULL });
    h.sql.close();
  });

  it("the verified_* value CHECKs (P2-6 R28): 64-char lowercase hex sha256; duration in (0, 360000]; codec in {mp3,ogg,webm-audio}; sampleRate in {44100,48000,96000}; channels in {1,2,6}", () => {
    const h = makeState();
    // Valid 64-char hex accepted:
    insIntent(h, { uploadId: "v-ok", status: "verified", ...FULL });
    const insFull = (id: string, o: { sha256?: string; durationMs?: number; codec?: string; sampleRate?: number; channels?: number }) =>
      h.sql.exec(
        `INSERT INTO audio_intents
           (upload_id, room_id, match_id, round_id, player_id, object_key, status, created_ms, expires_ms,
            verified_sha256, verified_duration_ms, verified_codec, verified_sample_rate, verified_channels)
         VALUES (?, 'AB12CD', ?, 'r1', 'p1', 'k', 'verified', 0, 86_400_000, ?, ?, ?, ?, ?)`,
        id, MATCH,
        o.sha256 ?? SHA_OK,
        o.durationMs ?? 120_000,
        o.codec ?? "mp3",
        o.sampleRate ?? 44100,
        o.channels ?? 2,
      );
    // 64 lowercase 'g' rejected (not hex):
    expect(() => insFull("v-g", { sha256: "g".repeat(64) })).toThrow(/CHECK|constraint/i);
    // Uppercase hex rejected:
    expect(() => insFull("v-upper", { sha256: "AB".repeat(32) })).toThrow(/CHECK|constraint/i);
    // 63/65 chars rejected:
    for (const len of [63, 65]) {
      expect(() => insFull(`v-len-${len}`, { sha256: "ab".repeat(len) })).toThrow(/CHECK|constraint/i);
    }
    // duration out of range rejected:
    for (const dur of [0, 360_001]) {
      expect(() => insFull(`v-dur-${dur}`, { durationMs: dur })).toThrow(/CHECK|constraint/i);
    }
    // codec / sampleRate / channels out-of-set rejected:
    expect(() => insFull("v-codec", { codec: "wav" })).toThrow(/CHECK|constraint/i);
    expect(() => insFull("v-sr", { sampleRate: 22050 })).toThrow(/CHECK|constraint/i);
    expect(() => insFull("v-ch", { channels: 4 })).toThrow(/CHECK|constraint/i);
    h.sql.close();
  });

  it("the status CHECK is the P1-2 R21 four-value set: a fifth state ('uploaded') is rejected", () => {
    const h = makeState();
    for (const s of ["open", "orphaned"]) {
      insIntent(h, { uploadId: `s-${s}`, status: s });
    }
    for (const s of ["verified", "committed"]) {
      insIntent(h, { uploadId: `s-${s}`, status: s, ...FULL });
    }
    // The error message for an out-of-set status names the status CHECK
    // itself (the all-or-nothing table CHECK only fires for VALID status
    // values; an unknown status tripped the column-level CHECK first):
    // The insert with status='uploaded' + all verified_* NULL:
    //   - column CHECK (status IN four-value set) → fails
    //   - all-or-nothing table CHECK → all three branches evaluate false
    // SQLite reports the failing constraint; a bare `.toThrow()` proves
    // the insert is REFUSED (the P1-2 R21 four-state contract — a fifth
    // state is not representable). The loop below is the regression
    // guard: all four valid states still parse.
    expect(() =>
      h.sql.exec(
        `INSERT INTO audio_intents
           (upload_id, room_id, match_id, round_id, player_id, object_key, status, created_ms, expires_ms)
         VALUES ('s-uploaded', 'AB12CD', ?, 'r1', 'p1', 'k', 'uploaded', 0, 86_400_000)`,
        MATCH,
      ),
    ).toThrow();
    h.sql.close();
  });

  it("P1-1 R39 — the PARTIAL unique index: at most one open intent per (room, match, player); verified/committed/orphaned rows coexist freely", () => {
    const h = makeState();
    insIntent(h, { uploadId: "p-open-1", status: "open" });
    // A SECOND open row for the same (room, match, player) → REJECTED:
    expect(() => insIntent(h, { uploadId: "p-open-2", status: "open" })).toThrow(/UNIQUE/i);
    // Verified/committed/orphaned rows coexist with the open row:
    insIntent(h, { uploadId: "p-verified", status: "verified", ...FULL });
    insIntent(h, { uploadId: "p-committed", status: "committed", ...FULL });
    insIntent(h, { uploadId: "p-orphaned", status: "orphaned" });
    // A different round's verified row does NOT occupy the open slot:
    h.sql.exec(
      `INSERT INTO audio_intents
         (upload_id, room_id, match_id, round_id, player_id, object_key, status, created_ms, expires_ms,
          verified_sha256, verified_duration_ms, verified_codec, verified_sample_rate, verified_channels)
       VALUES ('p-verified-r2', 'AB12CD', ?, 'r2', 'p1', 'k', 'verified', 0, 86_400_000, ?, 120000, 'mp3', 44100, 2)`,
      MATCH,
      SHA_OK,
    );
    h.sql.close();
  });

  it("audio_intents_one_open_per_player + audio_intents_round indexes are present on the created schema", () => {
    const h = makeState();
    const idx = h.sql
      .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('audio_intents_one_open_per_player', 'audio_intents_round')")
      .toArray()
      .map((r) => r.name)
      .sort();
    expect(idx).toEqual(["audio_intents_one_open_per_player", "audio_intents_round"]);
    h.sql.close();
  });
});
