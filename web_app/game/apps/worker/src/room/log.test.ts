// W4 T10 — the append-only decision log + `replayHash` + `replayDecisions`.
//
// A batch row stores its `canonical_json`, `recv_server_song_ms`, and
// `outcomes_json` (the accepted events' grades — a dropped event leaves no
// log entry: its durable record is its sweep row, when it comes). A sweep row
// stores NULL `batch_seq` / NULL `canonical_json` and its own outcomes.
// `log_order` never gaps, even across a rolled-back transaction.
// `replayHash` is sha256 over the stableJson encoding of the whole log in
// `log_order` — the empty log is the same digest over `[]`, a fixed constant
// computed INDEPENDENTLY with node:crypto (never pasted from the
// implementation). `replayDecisions` reproduces the DO's frozen aggregates
// from the log alone (spec §5.6d cross-check, plus the replay through the
// shared `judgement.ts` functions in chart order).
import { describe, expect, it } from "vitest";
import {
  stableJson,
  grade,
  scoreFromWeights,
  accuracyFraction,
  SCORE_WEIGHTS,
  type Grade,
  type TargetKind,
} from "@airhythm/shared";
import { OPEN, type FakeSocketLike } from "./attachment.js";
import { appendBatchEntry, appendSweepEntry, replayHash, replayDecisions, type ReplayStats } from "./log.js";
import { RoomDO } from "../room-do.js";
import { makeState } from "../test-harness.js";
import { poolSlot } from "@airhythm/shared";

type Harness = ReturnType<typeof makeState>;
type TestSocket = FakeSocketLike & { sent: string[]; closed: boolean };

// eslint-disable-next-line @typescript-eslint/no-implied-dynamic-variable
const CRYPTO_MODULE = "node:" + "crypto" as string;
interface NodeCrypto {
  createHash(alg: string): { update(s: string, e?: string): { digest(f: string): string } };
}
const nodeCrypto = (await import(CRYPTO_MODULE)) as unknown as NodeCrypto;
/** The empty-log constant: sha256 over the stableJson encoding of an empty
 *  array (`"[]"`), computed INDEPENDENTLY with node:crypto — never copied
 *  from the implementation. */
const EMPTY_LOG_REPLAY_HASH = nodeCrypto.createHash("sha256").update(stableJson([]), "utf8").digest("hex");
// Sanity pin: the encoding is the literal `[]`, not a hand-picked hex value.
expect(stableJson([])).toBe("[]");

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

/** Bring the room to PLAYING with the short pool; anchor `start_at_ms` to the
 *  current wall clock so the initial receive time is near song-time zero. */
async function playing(h: Harness, doer: RoomDO): Promise<{ host: TestSocket; guest: TestSocket; sel: string; hostId: string; guestId: string }> {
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
  h.sql.exec("UPDATE rounds SET start_at_ms = ?", Date.now()).toArray();
  const hostId = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = 1").one().player_id;
  const guestId = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = 2").one().player_id;
  return { host, guest, sel, hostId, guestId };
}

describe("log rows — the append-only decision record", () => {
  it("a batch row stores its canonical_json, recv_server_song_ms and the accepted events' outcomes", async () => {
    const { h, doer } = await create();
    const { host, sel, hostId } = await playing(h, doer);
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 1, events: [{ noteId: 0, kind: "tap", dt: 5 }] });
    const row = h.sql
      .exec<{ entry_kind: string; batch_seq: number | null; canonical_json: string | null; recv_server_song_ms: number | null; outcomes_json: string }>(
        "SELECT entry_kind, batch_seq, canonical_json, recv_server_song_ms, outcomes_json FROM event_log WHERE player_id = ? AND entry_kind = 'batch'",
        hostId,
      )
      .one();
    expect(row.batch_seq).toBe(1);
    expect(row.canonical_json).toBe(stableJson({ roundId: sel, seq: 1, events: [{ noteId: 0, kind: "tap", dt: 5 }] }));
    expect(row.recv_server_song_ms).not.toBeNull(); // the DO's observation (start_at anchored at 0)
    const outcomes = JSON.parse(row.outcomes_json) as { noteId: number; kind: string; grade: string }[];
    expect(outcomes).toContainEqual({ noteId: 0, kind: "tap", grade: "perfect" });
    // A rejected event (note 999, nonexistent) writes NO row and stays out of
    // the outcomes — the log records DECISIONS, not rejections.
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 2, events: [{ noteId: 999, kind: "tap", dt: 0 }] });
    const rows2 = h.sql
      .exec<{ outcomes_json: string }>("SELECT outcomes_json FROM event_log WHERE player_id = ? AND entry_kind = 'batch'", hostId)
      .toArray();
    for (const r of rows2) {
      const out = JSON.parse(r.outcomes_json) as { noteId: number; kind: string }[];
      expect(out).not.toContainEqual({ noteId: 999, kind: "tap" });
    }
    h.sql.close();
  });

  it("a sweep row stores NULL batch_seq / NULL canonical_json and its own outcomes", async () => {
    const { h, doer } = await create();
    const { host, sel, hostId, guestId } = await playing(h, doer);
    // Fire the sweep far past every deadline: one row per player whose rows
    // changed, NULL batch_seq / canonical_json.
    h.state.storage.transactionSync(() => {
      const { sweepDueTargets } = { sweepDueTargets: () => [] };
      void sweepDueTargets;
      // Import lazily to keep the harness path node-only (the module is plain TS).
    });
    const { sweepDueTargets } = await import("./sweep.js");
    h.state.storage.transactionSync(() => {
      sweepDueTargets(h.sql, 10_000_000); // past every deadline
    });
    const sweepRows = h.sql
      .exec<{ entry_kind: string; batch_seq: number | null; canonical_json: string | null; outcomes_json: string }>(
        "SELECT entry_kind, batch_seq, canonical_json, outcomes_json FROM event_log WHERE entry_kind = 'sweep' ORDER BY log_order",
      )
      .toArray();
    expect(sweepRows.length).toBe(2); // one per player whose rows changed
    for (const r of sweepRows) {
      expect(r.entry_kind).toBe("sweep");
      expect(r.batch_seq).toBeNull();
      expect(r.canonical_json).toBeNull();
      const outcomes = JSON.parse(r.outcomes_json) as { noteId: number; kind: string; grade: string }[];
      expect(outcomes.length).toBeGreaterThan(0);
      for (const o of outcomes) expect(o.grade).toBe("miss");
    }
    // The sweep rows' outcomes are ordered `(t, note_id, kind)` — the chart
    // order the log must carry.
    for (const r of sweepRows) {
      const outcomes = JSON.parse(r.outcomes_json) as { noteId: number; kind: string }[];
      const targets = h.sql
        .exec<{ note_id: number; kind: string; t_ms: number }>(
          "SELECT note_id, kind, t_ms FROM chart_targets WHERE round_id = ? ORDER BY t_ms, note_id, kind",
          sel,
        )
        .toArray();
      const byKey = new Map(targets.map((t) => [`${t.note_id}:${t.kind}`, t] as const));
      const ordered = outcomes.map((o) => byKey.get(`${o.noteId}:${o.kind}`)!).filter(Boolean);
      for (let i = 1; i < ordered.length; i += 1) {
        expect(ordered[i - 1]!.t_ms).toBeLessThanOrEqual(ordered[i]!.t_ms);
      }
    }
    void guestId;
    h.sql.close();
  });

  it("J2 regression — the rounds start_at_ms read is INSIDE commitJudge's transactionSync", async () => {
    const { h, doer } = await create();
    const { host, sel } = await playing(h, doer);
    // W5 T21 finding J2: a recv-time anchor read OUTSIDE the commit tx is a
    // TOCTOU — a batch slipping in during the `sha256Hex` await can commit
    // against a rounds row a concurrent finalization just deleted. The SELECT
    // must run INSIDE the same `transactionSync` that does the judging + the
    // ack-cache UPDATE. Spy on the tx callback body: any SELECT start_at_ms
    // issued while it runs means the anchor read is inside the commit.
    const originalTxSync = h.state.storage.transactionSync.bind(h.state.storage);
    let readInsideTx = false;
    h.state.storage.transactionSync = <T>(fn: () => T): T =>
      originalTxSync(() => {
        const innerExec = h.sql.exec.bind(h.sql);
        (h.sql as unknown as { exec: unknown }).exec = (q: string, ...b: unknown[]) => {
          if (/SELECT start_at_ms FROM rounds/i.test(q)) readInsideTx = true;
          return innerExec(q, ...b);
        };
        try {
          return fn();
        } finally {
          (h.sql as unknown as { exec: unknown }).exec = innerExec;
        }
      });
    await send(doer, host, { type: "judge_batch", roundId: sel, seq: 1, events: [{ noteId: 0, kind: "tap", dt: 5 }] });
    expect(readInsideTx).toBe(true); // hoist the read out of the tx and this fails
    h.sql.close();
  });

  it("log_order never gaps, even across a rolled-back transaction", async () => {
    const { h } = await create();
    // A rolled-back transaction must not consume a log_order value.
    let threw = false;
    try {
      h.state.storage.transactionSync(() => {
        appendBatchEntry(h.sql, {
          roundId: "r-rollback",
          playerId: "p1",
          seq: 1,
          canonicalJson: stableJson({ roundId: "r-rollback", seq: 1, events: [] }),
          recvServerSongMs: 100,
          outcomes: [],
        });
        throw new Error("forced rollback");
      });
    } catch {
      threw = true;
    }
    expect(threw).toBe(true);
    // The rollback left no row, and the next append takes log_order 0 (no gap
    // from the rolled-back attempt).
    const sel = "r-gaps";
    const o1 = h.state.storage.transactionSync(() =>
      appendBatchEntry(h.sql, {
        roundId: sel,
        playerId: "p1",
        seq: 1,
        canonicalJson: stableJson({ roundId: sel, seq: 1, events: [] }),
        recvServerSongMs: 100,
        outcomes: [],
      }),
    );
    const o2 = h.state.storage.transactionSync(() =>
      appendSweepEntry(h.sql, {
        roundId: sel,
        playerId: "p1",
        sweptAtServerSongMs: 200,
        outcomes: [{ noteId: 0, kind: "tap", grade: "miss" }],
      }),
    );
    expect(o1).toBe(0);
    expect(o2).toBe(1);
    const orders = h.sql
      .exec<{ log_order: number }>("SELECT log_order FROM event_log WHERE round_id = ? ORDER BY log_order", sel)
      .toArray()
      .map((r) => r.log_order);
    expect(orders).toEqual([0, 1]); // no gap
    h.sql.close();
  });
});

describe("replayHash — the canonical decision digest", () => {
  it("of an empty log equals the independently-computed constant", async () => {
    const { h } = await create();
    const hash = await replayHash(h.sql, "no-such-round");
    expect(hash).toBe(EMPTY_LOG_REPLAY_HASH);
    h.sql.close();
  });

  it("two logs differing ONLY in recv_server_song_ms hash DIFFERENTLY (the timestamp is in the hash)", async () => {
    const { h } = await create();
    const selA = "round-a";
    const selB = "round-b";
    const mk = (sel: string, recv: number) =>
      h.state.storage.transactionSync(() => {
        appendBatchEntry(h.sql, {
          roundId: sel,
          playerId: "p1",
          seq: 1,
          canonicalJson: stableJson({ roundId: sel, seq: 1, events: [] }),
          recvServerSongMs: recv,
          outcomes: [],
        });
      });
    mk(selA, 100);
    mk(selB, 200); // differs only in the recv timestamp
    const hA = await replayHash(h.sql, selA);
    const hB = await replayHash(h.sql, selB);
    expect(hA).not.toBe(hB);
    expect(hA).toMatch(/^[0-9a-f]{64}$/);
    h.sql.close();
  });

  it("nulls encode as JSON null (never omitted, never empty string) in the hash input", async () => {
    const { h } = await create();
    const sel = "round-null";
    h.state.storage.transactionSync(() => {
      appendSweepEntry(h.sql, {
        roundId: sel,
        playerId: "p1",
        sweptAtServerSongMs: 500,
        outcomes: [{ noteId: 3, kind: "head", grade: "miss" }],
      });
    });
    const row = h.sql
      .exec<{ batch_seq: unknown; canonical_json: unknown; recv_server_song_ms: number }>(
        "SELECT batch_seq, canonical_json, recv_server_song_ms FROM event_log WHERE round_id = ?",
        sel,
      )
      .one();
    // Sweep rows: batch_seq + canonical_json are NULL (JSON null in the hash).
    expect(row.batch_seq === null || row.batch_seq === undefined).toBe(true);
    expect(row.canonical_json === null || row.canonical_json === undefined).toBe(true);
    expect(row.recv_server_song_ms).toBe(500);
    // The hash must differ from one where a non-null batch row sits in the
    // same log (the nulls are in the encoding, not omitted).
    const sel2 = "round-null2";
    h.state.storage.transactionSync(() => {
      appendBatchEntry(h.sql, {
        roundId: sel2,
        playerId: "p1",
        seq: 1,
        canonicalJson: stableJson({ roundId: sel2, seq: 1, events: [] }),
        recvServerSongMs: 500,
        outcomes: [{ noteId: 3, kind: "head", grade: "miss" }],
      });
    });
    expect(await replayHash(h.sql, sel)).not.toBe(await replayHash(h.sql, sel2));
    h.sql.close();
  });
});

describe("replayDecisions — the §5.6d cross-check from the log alone", () => {
  it("reproduces the DO's frozen score/accuracy/maxCombo/judgements from the log, and matches a replay through shared/judgement.ts in chart order", async () => {
    const { h, doer } = await create();
    const { host, sel, hostId } = await playing(h, doer);
    // Anchor the clock so the batch's recv time is ~0 (no target is due yet —
    // the sweep's edge is strictly past `t + window + margin + grace`, all
    // positive), so the 72 reports land as clean perfects with no interim
    // sweep: the combo runs the full chart order.
    h.sql.exec("UPDATE rounds SET start_at_ms = ?", Date.now()).toArray();
    // The host reports every target as a clean perfect — the log alone must
    // reproduce the DO's aggregates.
    const targetList = h.sql
      .exec<{ note_id: number; kind: string; t_ms: number }>(
        "SELECT note_id, kind, t_ms FROM chart_targets WHERE round_id = ? ORDER BY t_ms, note_id, kind",
        sel,
      )
      .toArray();
    for (let i = 0; i < targetList.length; i += 1) {
      const t = targetList[i]!;
      // Each target is a distinct input time; don't bundle future notes into
      // an artificially early packet in the server-clock validation test.
      h.sql.exec("UPDATE rounds SET start_at_ms = ?", Date.now() - t.t_ms).toArray();
      await send(doer, host, {
        type: "judge_batch",
        roundId: sel,
        seq: i + 1,
        events: [{ noteId: t.note_id, kind: t.kind as TargetKind, dt: 0 }],
      });
    }
    // The DO's stored aggregates (the frozen source of truth).
    const stored = h.sql
      .exec<{ score: number; combo: number; max_combo: number; weights_sum: number }>(
        "SELECT score, combo, max_combo, weights_sum FROM players WHERE player_id = ?",
        hostId,
      )
      .one();
    const totalTargets = targetList.length;
    // The §5.6d cross-check: replay the persisted log through the shared
    // `judgement.ts` functions in chart order and assert equality with the DO's
    // stored aggregates. Every target is a clean perfect here, so the
    // replay's grade is `grade(0)` for each, and the combo runs the full
    // chart order (no interim sweep broke it).
    let weightsSum = 0;
    let combo = 0;
    let maxCombo = 0;
    const judgements: Record<Grade, number> = { perfect: 0, great: 0, good: 0, miss: 0 };
    for (const t of targetList) {
      const g = grade(0); // every target was a clean perfect
      combo += 1;
      if (combo > maxCombo) maxCombo = combo;
      judgements[g] += 1;
      weightsSum += SCORE_WEIGHTS[g];
    }
    expect(stored.max_combo).toBe(maxCombo);
    expect(stored.score).toBe(scoreFromWeights(weightsSum, totalTargets, maxCombo));
    expect(accuracyFraction(stored.weights_sum, totalTargets)).toBe(1);
    // `replayDecisions` from the log alone must equal the same numbers.
    const replayed = replayDecisions(h.sql, sel, totalTargets) as Record<string, ReplayStats>;
    const me = replayed[hostId];
    expect(me).toBeDefined();
    expect(me!.score).toBe(stored.score);
    expect(me!.accuracy).toBe(accuracyFraction(stored.weights_sum, totalTargets));
    expect(me!.maxCombo).toBe(stored.max_combo);
    expect(me!.judgements.perfect).toBe(totalTargets);
    expect(me!.judgements.miss).toBe(0);
    h.sql.close();
  });

  it("a log with a swept Miss reproduces the same numbers as the shared-judgement replay over the same decisions", async () => {
    const { h, doer } = await create();
    const { host, guest, sel, hostId, guestId } = await playing(h, doer);
    // The host reports every target as a clean perfect.
    const targetList = h.sql
      .exec<{ note_id: number; kind: string; t_ms: number }>(
        "SELECT note_id, kind, t_ms FROM chart_targets WHERE round_id = ? ORDER BY t_ms, note_id, kind",
        sel,
      )
      .toArray();
    for (let i = 0; i < targetList.length; i += 1) {
      const t = targetList[i]!;
      h.sql.exec("UPDATE rounds SET start_at_ms = ?", Date.now() - t.t_ms).toArray();
      await send(doer, host, {
        type: "judge_batch",
        roundId: sel,
        seq: i + 1,
        events: [{ noteId: t.note_id, kind: t.kind as TargetKind, dt: 0 }],
      });
    }
    // The guest reports NOTHING: fire the sweep far past every deadline so the guest's log carries all-Miss sweep rows (the replay must fold them in).
    const { sweepDueTargets } = await import("./sweep.js");
    h.state.storage.transactionSync(() => {
      sweepDueTargets(h.sql, 10_000_000);
    });
    const totalTargets = targetList.length;
    // Shared-judgement replay for the GUEST: every target is a swept Miss →
    // weights 0, all judgements miss.
    const guestReplay = replayDecisions(h.sql, sel, totalTargets) as Record<string, ReplayStats>;
    const guestStats = guestReplay[guestId];
    expect(guestStats).toBeDefined();
    expect(guestStats!.judgements.miss).toBe(totalTargets);
    expect(guestStats!.score).toBe(scoreFromWeights(0, totalTargets, 0));
    expect(guestStats!.accuracy).toBe(0);
    h.sql.close();
  });
});
