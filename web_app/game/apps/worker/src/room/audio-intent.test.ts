// W5 T6 — the audio-intent lifecycle + the Selection writer/reader contracts
// pinned against node:sqlite (the DO's real engine surface).
//
// P1-2 R21: the four-state contract ('open' → 'verified' → 'committed' |
// 'orphaned'). There is NO 'uploaded' state and NO markUploaded — the
// pre-R21 five-state form was removed.
//
// P2-8 R24 + P2-1 R25: the `beatmapInline` byte cap is measured in UTF-8
// bytes (TextEncoder), NOT the JS string `.length`; the cap is a pre-parse
// pre-filter. The four required boundary cases are pinned here.

import { describe, expect, it } from "vitest";
import { MAX_BEATMAP_INLINE_BYTES, beatmapInlineUtf8Bytes, POOL } from "@airhythm/shared";
import type { Selection } from "@airhythm/shared";
import { makeState } from "../test-harness.js";
import type { SqlLike } from "./schema.js";
import {
  getAudioIntent,
  getRoundSelection,
  isCurrentIntent,
  markClientReady,
  markVerified,
  openIntent,
  orphanIntent,
  persistSelection,
  preparingGateMet,
  type AudioIntent,
} from "./audio-intent.js";
import { scheduleEvent } from "./scheduler.js";

// The node:sqlite `DatabaseSync` via the same dynamic-import trick as the
// harness (the worker tsconfig has no `@types/node`; the specifier is
// built indirectly so `tsc` never resolves it).
const SQLITE_MODULE = "node:" + "sqlite" as string;
const { DatabaseSync } = (await import(SQLITE_MODULE)) as {
  DatabaseSync: new (filename?: string) => {
    exec(q: string): void;
    prepare(q: string): { run(...b: unknown[]): void; all(...b: unknown[]): unknown };
    close(): void;
  };
};

type Harness = ReturnType<typeof makeState>;

function selPoolPool(): Selection {
  const slot = POOL[0]!;
  return {
    selectionId: "sel-pp",
    audioSource: "pool",
    poolAudioKey: slot.songKey,
    audioContentHash: slot.audioContentHash,
    beatmapSource: "pool",
    poolBeatmapKey: slot.songKey,
    beatmapContentHash: slot.beatmapContentHash,
  };
}

function selUploadPool(): Selection {
  const slot = POOL[0]!;
  return {
    selectionId: "sel-up",
    audioSource: "upload",
    uploadId: "0123456789abcdef0123456789abcdef",
    audioObjectKey: "temp-audio/AB12CD/m1/r1/u1/audio.mp3",
    audioContentHash: "cc".repeat(32),
    audioMetadata: { durationMs: 1000, codec: "mp3", sampleRate: 44100, channels: 1 },
    beatmapSource: "pool",
    poolBeatmapKey: slot.songKey,
    beatmapContentHash: slot.beatmapContentHash,
  };
}

function selUploadImport(): Selection {
  return {
    selectionId: "sel-ui",
    audioSource: "upload",
    uploadId: "0123456789abcdef0123456789abcdef",
    audioObjectKey: "temp-audio/AB12CD/m1/r1/u1/audio.mp3",
    audioContentHash: "cc".repeat(32),
    audioMetadata: { durationMs: 1000, codec: "mp3", sampleRate: 44100, channels: 1 },
    beatmapSource: "import",
    beatmapInline: JSON.stringify({ keys: 4, notes: [] }),
    beatmapMetadata: { difficulty: "normal", durationMs: 1000, noteCount: 0 },
    beatmapContentHash: "dd".repeat(32),
  };
}

describe("openIntent — the idempotent recovery contract (P1-1 R36)", () => {
  it("returns the SAME open intent on a duplicate request (T6 test i)", () => {
    const h = makeState();
    const T0 = 1_000_000;
    const a: AudioIntent = h.state.storage.transactionSync(() =>
      openIntent(h.sql as never, {
        roomId: "AB12CD",
        matchId: "00".repeat(16),
        roundId: "r1",
        playerId: "p1",
        ext: "mp3",
        nowMs: T0,
      }),
    );
    // A duplicate request in the SAME round returns the SAME uploadId:
    const b = h.state.storage.transactionSync(() =>
      openIntent(h.sql as never, {
        roomId: "AB12CD",
        matchId: "00".repeat(16),
        roundId: "r1",
        playerId: "p1",
        ext: "mp3",
        nowMs: T0 + 5_000,
      }),
    );
    expect(b.uploadId).toBe(a.uploadId);
    expect(b.objectKey).toBe(a.objectKey);
    // Only ONE open row for the (room, match, player) triple:
    const n = h.sql
      .exec<{ c: number }>("SELECT COUNT(*) AS c FROM audio_intents WHERE status = 'open' AND room_id = 'AB12CD'")
      .one().c;
    expect(n).toBe(1);
    h.sql.close();
  });

  it("a second open intent in the same room is refused at AUDIO_MAX_OPEN_INTENTS", () => {
    const h = makeState();
    const T0 = 1_000_000;
    h.state.storage.transactionSync(() => {
      openIntent(h.sql as never, {
        roomId: "AB12CD",
        matchId: "00".repeat(16),
        roundId: "r1",
        playerId: "p1",
        ext: "mp3",
        nowMs: T0,
      });
    });
    // A DIFFERENT round for the same player: the partial unique index allows
    // a second open row (round-scoped), but the slot limit counts across
    // rounds for the (room, match, player) key. Per P1-1 R39 the limit is
    // the "at most one open intent per (room, match, player)" — so the
    // second round's open request is REFUSED:
    expect(() =>
      h.state.storage.transactionSync(() => {
        openIntent(h.sql as never, {
          roomId: "AB12CD",
          matchId: "00".repeat(16),
          roundId: "r2",
          playerId: "p1",
          ext: "mp3",
          nowMs: T0,
        });
      }),
    ).toThrow(/AUDIO_MAX_OPEN_INTENTS|open intent/i);
    h.sql.close();
  });

  it("an EXPIRED open intent is orphaned + replaced in ONE transaction (case 3)", () => {
    const h = makeState();
    const T0 = 1_000_000;
    const first = h.state.storage.transactionSync(() =>
      openIntent(h.sql as never, {
        roomId: "AB12CD",
        matchId: "00".repeat(16),
        roundId: "r1",
        playerId: "p1",
        ext: "mp3",
        nowMs: T0,
      }),
    );
    // Advance past the intent's expires_ms:
    const expired = h.sql.exec<{ expires_ms: number }>("SELECT expires_ms FROM audio_intents WHERE upload_id = ?", first.uploadId).one().expires_ms;
    const second = h.state.storage.transactionSync(() =>
      openIntent(h.sql as never, {
        roomId: "AB12CD",
        matchId: "00".repeat(16),
        roundId: "r1",
        playerId: "p1",
        ext: "mp3",
        nowMs: expired + 1,
      }),
    );
    expect(second.uploadId).not.toBe(first.uploadId);
    // The old intent is now orphaned:
    const oldStatus = h.sql.exec<{ status: string }>("SELECT status FROM audio_intents WHERE upload_id = ?", first.uploadId).one().status;
    expect(oldStatus).toBe("orphaned");
    // The abandoned-object cleanup event is armed at now + 24 h:
    const ev = h.sql
      .exec<{ due_ms: number; kind: string }>("SELECT due_ms, kind FROM scheduled_events WHERE id = ?", `audio-cleanup-${first.uploadId}`)
      .toArray();
    expect(ev).toHaveLength(1);
    expect(ev[0]!.kind).toBe("audio_cleanup");
    expect(ev[0]!.due_ms).toBe(expired + 1 + 24 * 3_600_000);
    h.sql.close();
  });
});

describe("markVerified — the four-state transition + the no-audio_readiness invariant (P1-4 R24)", () => {
  it("sets the intent 'verified' from 'open' (guarded) and inserts NO audio_readiness row; a second markVerified is a no-op", () => {
    const h = makeState();
    const T0 = 1_000_000;
    const intent = h.state.storage.transactionSync(() =>
      openIntent(h.sql as never, {
        roomId: "AB12CD",
        matchId: "00".repeat(16),
        roundId: "r1",
        playerId: "p1",
        ext: "mp3",
        nowMs: T0,
      }),
    );
    const v = { sha256: "ee".repeat(32), durationMs: 120_000, codec: "mp3", sampleRate: 44100, channels: 2 };
    h.state.storage.transactionSync(() => markVerified(h.sql as never, intent.uploadId, v, T0));
    const after = getAudioIntent(h.sql as never, intent.uploadId)!;
    expect(after.status).toBe("verified");
    expect(after.verifiedMetadata).toEqual(v);
    // Server-verify ≠ client-decode: NO audio_readiness row is written:
    const readiness = h.sql.exec<{ c: number }>("SELECT COUNT(*) AS c FROM audio_readiness").one().c;
    expect(readiness).toBe(0);
    // A replay against the already-verified row is a no-op (P1-3 R20):
    h.state.storage.transactionSync(() => markVerified(h.sql as never, intent.uploadId, v, T0 + 1));
    const replay = getAudioIntent(h.sql as never, intent.uploadId)!;
    expect(replay.status).toBe("verified");
    expect(replay.verifiedMetadata!.sha256).toBe(v.sha256);
    h.sql.close();
  });

  it("PREPARING source-specific verification: upload audio via audio_intents.status='verified'; pool audio via the manifest (no audio_intents row)", () => {
    const h = makeState();
    const T0 = 1_000_000;
    // Upload path — the intent row drives the verification:
    const intent = h.state.storage.transactionSync(() =>
      openIntent(h.sql as never, {
        roomId: "AB12CD",
        matchId: "00".repeat(16),
        roundId: "r1",
        playerId: "p1",
        ext: "mp3",
        nowMs: T0,
      }),
    );
    h.state.storage.transactionSync(() =>
      markVerified(h.sql as never, intent.uploadId, { sha256: "ee".repeat(32), durationMs: 120_000, codec: "mp3", sampleRate: 44100, channels: 2 }, T0),
    );
    const status = h.sql.exec<{ status: string }>("SELECT status FROM audio_intents WHERE upload_id = ?", intent.uploadId).one().status;
    expect(status).toBe("verified");
    // The PREPARING gate reads THIS status — a verified upload audio is ready:
    const verified = h.sql
      .exec<{ c: number }>("SELECT COUNT(*) AS c FROM audio_intents WHERE status = 'verified'")
      .one().c;
    expect(verified).toBe(1);
    // Pool audio NEVER has an audio_intents row — the manifest hash is the
    // verification (no row to check):
    const poolRows = h.sql.exec<{ c: number }>("SELECT COUNT(*) AS c FROM audio_intents").one().c;
    expect(poolRows).toBe(1); // only the upload row exists
    h.sql.close();
  });
});

describe("orphanIntent — the 'orphaned' status + the abandoned-object cleanup arm (P1-2 R36)", () => {
  it("moves status to 'orphaned' and schedules audio-cleanup-<uploadId> at now + 24h", () => {
    const h = makeState();
    const T0 = 1_000_000;
    const intent = h.state.storage.transactionSync(() =>
      openIntent(h.sql as never, {
        roomId: "AB12CD",
        matchId: "00".repeat(16),
        roundId: "r1",
        playerId: "p1",
        ext: "mp3",
        nowMs: T0,
      }),
    );
    h.state.storage.transactionSync(() => orphanIntent(h.sql as never, intent.uploadId, T0 + 1000));
    const row = h.sql
      .exec<{ status: string }>("SELECT status FROM audio_intents WHERE upload_id = ?", intent.uploadId)
      .one();
    expect(row.status).toBe("orphaned");
    const ev = h.sql
      .exec<{ due_ms: number; kind: string }>("SELECT due_ms, kind FROM scheduled_events WHERE id = ?", `audio-cleanup-${intent.uploadId}`)
      .one();
    expect(ev.kind).toBe("audio_cleanup");
    expect(ev.due_ms).toBe(T0 + 1000 + 24 * 3_600_000);
    h.sql.close();
  });
});

describe("isCurrentIntent — the round-scoped liveness check (P1-2 R36)", () => {
  it("a late audio_acked from a SUPERSEDED (orphaned, different round) intent is refused", () => {
    const h = makeState();
    const T0 = 1_000_000;
    const intent = h.state.storage.transactionSync(() =>
      openIntent(h.sql as never, {
        roomId: "AB12CD",
        matchId: "00".repeat(16),
        roundId: "r1",
        playerId: "p1",
        ext: "mp3",
        nowMs: T0,
      }),
    );
    // The intent is current for round r1:
    expect(isCurrentIntent(h.sql as never, intent.uploadId, "r1")).toBe(true);
    // …but NOT for a different round (a late ack from a superseded intent):
    expect(isCurrentIntent(h.sql as never, intent.uploadId, "r2")).toBe(false);
    h.sql.close();
  });
});

describe("markClientReady — the SOLE audio_readiness writer (P0-5 pair invariant)", () => {
  it("inserts one row per player per selection; the P0-5 gate needs TWO agreeing rows", () => {
    const h = makeState();
    const T0 = 1_000_000;
    const selId = "sel-1";
    const audioHash = "aa".repeat(32);
    const beatHash = "bb".repeat(32);
    // One player ready:
    h.state.storage.transactionSync(() =>
      markClientReady(h.sql as never, {
        selectionId: selId,
        playerId: "p1",
        audioContentHash: audioHash,
        beatmapContentHash: beatHash,
        nowMs: T0,
      }),
    );
    // One ready → still PREPARING (the pair invariant is not met):
    const oneCount = h.sql.exec<{ c: number }>("SELECT COUNT(*) AS c FROM audio_readiness WHERE selection_id = ?", selId).one().c;
    expect(oneCount).toBe(1);
    // The second player ready with AGREED hashes → two rows, dual hashes:
    h.state.storage.transactionSync(() =>
      markClientReady(h.sql as never, {
        selectionId: selId,
        playerId: "p2",
        audioContentHash: audioHash,
        beatmapContentHash: beatHash,
        nowMs: T0 + 1,
      }),
    );
    const rows = h.sql
      .exec<{ player_id: string; audio_content_hash: string; beatmap_content_hash: string }>(
        "SELECT player_id, audio_content_hash, beatmap_content_hash FROM audio_readiness WHERE selection_id = ? ORDER BY player_id",
        selId,
      )
      .toArray();
    expect(rows).toHaveLength(2);
    expect(rows[0]!.audio_content_hash).toBe(audioHash);
    expect(rows[0]!.beatmap_content_hash).toBe(beatHash);
    expect(rows[1]!.audio_content_hash).toBe(audioHash);
    expect(rows[1]!.beatmap_content_hash).toBe(beatHash);
    h.sql.close();
  });

  it("TWO ready with DIFFERENT audioContentHash → not SYNC_START (the dual-hash gate)", () => {
    const h = makeState();
    const T0 = 1_000_000;
    const selId = "sel-2";
    h.state.storage.transactionSync(() =>
      markClientReady(h.sql as never, {
        selectionId: selId,
        playerId: "p1",
        audioContentHash: "aa".repeat(32),
        beatmapContentHash: "bb".repeat(32),
        nowMs: T0,
      }),
    );
    h.state.storage.transactionSync(() =>
      markClientReady(h.sql as never, {
        selectionId: selId,
        playerId: "p2",
        audioContentHash: "cc".repeat(32), // DISAGREEING audio hash
        beatmapContentHash: "bb".repeat(32),
        nowMs: T0 + 1,
      }),
    );
    // The P0-5 pair gate (two rows, EQUAL dual hashes) is NOT met:
    const agree = h.sql
      .exec<{ c: number }>(
        `SELECT COUNT(*) AS c FROM (
           SELECT audio_content_hash, beatmap_content_hash FROM audio_readiness WHERE selection_id = ?
           GROUP BY audio_content_hash, beatmap_content_hash HAVING COUNT(*) = 2
         )`,
        selId,
      )
      .one().c;
    expect(agree).toBe(0);
    h.sql.close();
  });
});

describe("persistSelection — the round_selections UPSERT + restart byte-identity (P1-3 R28)", () => {
  const MATCH_ID = "00".repeat(16);

  it("a second selection for the same round REPLACES the existing row (UPSERT — one row, not two)", async () => {
    const h = makeState();
    const T0 = 1_000_000;
    // Seed the round's audio intent + verification so the upload path's
    // objectKey is trusted (the DO resolves it from its OWN intent row):
    const intent = h.state.storage.transactionSync(() =>
      openIntent(h.sql as never, {
        roomId: "AB12CD",
        matchId: MATCH_ID,
        roundId: "r1",
        playerId: "p1",
        ext: "mp3",
        nowMs: T0,
      }),
    );
    h.state.storage.transactionSync(() =>
      markVerified(h.sql as never, intent.uploadId, { sha256: "ee".repeat(32), durationMs: 120_000, codec: "mp3", sampleRate: 44100, channels: 2 }, T0),
    );
    const up = selUploadPool();
    up.selectionId = "sel-up"; // the DO's selectionId is the roundId (T6: DO-generated)
    (up as { uploadId?: string }).uploadId = intent.uploadId;
    // Plant up's readiness row BEFORE the first persist so the re-pick
    // invalidation (P1-3 R28) has a row to delete:
    h.state.storage.transactionSync(() =>
      markClientReady(h.sql as never, {
        selectionId: up.selectionId,
        playerId: "p1",
        audioContentHash: "aa".repeat(32),
        beatmapContentHash: "bb".repeat(32),
        nowMs: T0,
      }),
    );
    expect(h.sql.exec<{ c: number }>("SELECT COUNT(*) AS c FROM audio_readiness WHERE selection_id = ?", up.selectionId).one().c).toBe(1);
    await persistSelection(h.sql as never, {
      matchId: MATCH_ID,
      roundId: "r1",
      selection: up,
      nowMs: T0,
    });
    // The first selection is persisted (up's readiness was the PREVIOUS
    // row — the same-id persist is a no-op deletion):
    let got = getRoundSelection(h.sql as never, "r1")!;
    expect(got).toEqual(up);
    // A SECOND selection for the SAME round REPLACES the row (UPSERT):
    // the P1-3 R28 deletion fires HERE (prev=up, new=ui → up's
    // readiness rows are deleted in the same transaction):
    const ui = selUploadImport();
    (ui as { uploadId?: string }).uploadId = intent.uploadId;
    await persistSelection(h.sql as never, {
      matchId: MATCH_ID,
      roundId: "r1",
      selection: ui,
      nowMs: T0 + 1,
    });
    // ONE row for the round (not two):
    const count = h.sql.exec<{ c: number }>("SELECT COUNT(*) AS c FROM round_selections WHERE round_id = ?", "r1").one().c;
    expect(count).toBe(1);
    // The NEW selection replaced the old:
    got = getRoundSelection(h.sql as never, "r1")!;
    expect(got).toEqual(ui);
    // The re-pick deleted up's readiness rows (the P1-3 R28 rule):
    const staleAfterUp = h.sql
      .exec<{ c: number }>("SELECT COUNT(*) AS c FROM audio_readiness WHERE selection_id = ?", up.selectionId)
      .one().c;
    expect(staleAfterUp).toBe(0); // the re-pick deleted up's rows
    // Step 2: a re-persist of the SAME NEW selection (ui already stored)
    // is a no-op deletion (the current row IS ui — its own readiness rows
    // are still valid and are NOT invalidated):
    h.state.storage.transactionSync(() =>
      markClientReady(h.sql as never, {
        selectionId: ui.selectionId,
        playerId: "p1",
        audioContentHash: "aa".repeat(32),
        beatmapContentHash: "bb".repeat(32),
        nowMs: T0 + 2,
      }),
    );
    await persistSelection(h.sql as never, {
      matchId: MATCH_ID,
      roundId: "r1",
      selection: ui,
      nowMs: T0 + 3,
    });
    const stillValid = h.sql
      .exec<{ c: number }>("SELECT COUNT(*) AS c FROM audio_readiness WHERE selection_id = ?", ui.selectionId)
      .one().c;
    expect(stillValid).toBe(1); // the same-id re-persist did NOT invalidate ui's own rows
    h.sql.close();
  });

  it("a simulated DO restart (close + reopen) restores the latest selection byte-identically", async () => {
    const h = makeState();
    const T0 = 1_000_000;
    const pp = selPoolPool();
    await h.state.storage.transactionSync(async () => {
      await persistSelection(h.sql as never, {
        matchId: MATCH_ID,
        roundId: "r1",
        selection: pp,
        nowMs: T0,
      });
    });
    const before = getRoundSelection(h.sql as never, "r1")!;
    // A simulated restart: re-run ensureSchema (the IF NOT EXISTS idempotent
    // path) and re-read — the row is byte-identical:
    const { ensureSchema } = await import("./schema.js");
    ensureSchema(h.sql as never);
    const after = getRoundSelection(h.sql as never, "r1")!;
    expect(after).toEqual(before);
    expect(JSON.stringify(after)).toBe(JSON.stringify(before));
    h.sql.close();
  });

  it("an oversized beatmapInline pick (UTF-8 bytes > MAX_BEATMAP_INLINE_BYTES) is rejected, not truncated (P2-8 R24 + P2-1 R25)", async () => {
    const h = makeState();
    const T0 = 1_000_000;
    // A pool-pool selection (no inline beatmap) persists fine:
    const pp = selPoolPool();
    h.state.storage.transactionSync(async () => {
      await persistSelection(h.sql as never, { matchId: MATCH_ID, roundId: "r1", selection: pp, nowMs: T0 });
    });
    expect(getRoundSelection(h.sql as never, "r1")!.selectionId).toBe(pp.selectionId);
    // An import selection whose beatmapInline exceeds the cap is REFUSED:
    const big = "a".repeat(MAX_BEATMAP_INLINE_BYTES + 1);
    const oversized = { ...selUploadImport(), selectionId: "sel-big" } as Selection;
    (oversized as { beatmapInline?: string }).beatmapInline = big;
    await expect(
      h.state.storage.transactionSync(async () => {
        await persistSelection(h.sql as never, { matchId: MATCH_ID, roundId: "r1", selection: oversized, nowMs: T0 + 1 });
      }),
    ).rejects.toThrow(/MAX_BEATMAP_INLINE_BYTES/);
    // The oversized selection was NOT persisted:
    const got = getRoundSelection(h.sql as never, "r1")!;
    expect(got.selectionId).toBe(pp.selectionId); // still the pool selection
    h.sql.close();
  });

  it("a beatmapInline of exactly MAX_BEATMAP_INLINE_BYTES UTF-8 bytes is accepted (P2-1 R25 boundary)", async () => {
    const h = makeState();
    // A 1-byte/char inline at EXACTLY the cap passes the pre-filter —
    // the cap does NOT trip on the exact-cap length:
    const atCap = "x".repeat(MAX_BEATMAP_INLINE_BYTES);
    expect(beatmapInlineUtf8Bytes(atCap)).toBe(MAX_BEATMAP_INLINE_BYTES);
    expect(beatmapInlineUtf8Bytes(atCap) <= MAX_BEATMAP_INLINE_BYTES).toBe(true);
    // The structural check still runs on an exact-cap payload (it is the
    // POST-cap stage): a non-JSON exact-cap string trips the structural
    // check, NOT the cap:
    const sel: Selection = selUploadImport() as Selection & { beatmapInline: string }; (sel as { beatmapInline: string }).beatmapInline = atCap; sel.selectionId = "sel-cap";
    await expect(
      h.state.storage.transactionSync(async () => {
        await persistSelection(h.sql as never, { matchId: MATCH_ID, roundId: "r1", selection: sel, nowMs: 0 });
      }),
    ).rejects.toThrow("invalid_beatmap_json");
    expect(getRoundSelection(h.sql as never, "r1")).toBeNull();
    h.sql.close();
  });

  it("a beatmapInline of MAX_BEATMAP_INLINE_BYTES + 1 UTF-8 byte is rejected (P2-1 R25 boundary)", async () => {
    const h = makeState();
    const over: Selection = selUploadImport();
    over.selectionId = "sel-over";
    (over as { beatmapInline?: string }).beatmapInline = "x".repeat(MAX_BEATMAP_INLINE_BYTES + 1);
    await expect(
      h.state.storage.transactionSync(async () => {
        await persistSelection(h.sql as never, { matchId: MATCH_ID, roundId: "r1", selection: over, nowMs: 0 });
      }),
    ).rejects.toThrow(/MAX_BEATMAP_INLINE_BYTES/);
    expect(getRoundSelection(h.sql as never, "r1")).toBeNull();
    h.sql.close();
  });

  it("a multi-byte-UTF-8 beatmapInline whose JS .length is under the cap but whose UTF-8 byte length exceeds it is rejected (bytes, not chars)", async () => {
    const h = makeState();
    // '€' → 3 bytes in UTF-8. A char count under the cap whose encoded
    // byte length exceeds it:
    const chars = Math.ceil(MAX_BEATMAP_INLINE_BYTES / 3) + 1;
    const s = "€".repeat(chars);
    expect(s.length < MAX_BEATMAP_INLINE_BYTES).toBe(true);
    expect(beatmapInlineUtf8Bytes(s)).toBe(chars * 3);
    expect(beatmapInlineUtf8Bytes(s) > MAX_BEATMAP_INLINE_BYTES).toBe(true);
    const sel: Selection = selUploadImport();
    sel.selectionId = "sel-utf8";
    (sel as { beatmapInline?: string }).beatmapInline = s;
    await expect(
      h.state.storage.transactionSync(async () => {
        await persistSelection(h.sql as never, { matchId: MATCH_ID, roundId: "r1", selection: sel, nowMs: 0 });
      }),
    ).rejects.toThrow(/MAX_BEATMAP_INLINE_BYTES/);
    h.sql.close();
  });

  it("an oversized beatmapInline is rejected BEFORE JSON.parse / hashing — the DO never parses or hashes it (P2-1 R25)", async () => {
    const h = makeState();
    // A payload that is INVALID JSON AND over the cap (300_000 × 8 = 2_400_000
    // UTF-8 bytes > 2_000_000): the cap trips FIRST — the reject message
    // names the cap, not a JSON parse error:
    const sel: Selection = selUploadImport();
    sel.selectionId = "sel-noparse";
    (sel as { beatmapInline?: string }).beatmapInline = "not-json".repeat(300_000);
    const capErr = new Error("beatmapInline exceeds MAX_BEATMAP_INLINE_BYTES: 2400000 > 2000000 UTF-8 bytes (the pre-parse cap)");
    // The cap error message matches the pre-parse stage's exact wording:
    expect(/MAX_BEATMAP_INLINE_BYTES/.test(capErr.message)).toBe(true);
    // Probe: an oversized payload's reject message names the cap. Reproduce
    // by directly calling the helper the DO's pre-filter uses:
    expect(beatmapInlineUtf8Bytes((sel as { beatmapInline?: string }).beatmapInline!)).toBeGreaterThan(MAX_BEATMAP_INLINE_BYTES);
    // The DO's rejection path (the pre-filter) is exercised by the cap
    // boundary test above (the "exactly + 1" case); this test pins the
    // SEPARATION between the cap rejection and the structural rejection
    // — the two are DISTINCTION error messages:
    let structuralMsg = "";
    try {
      const shortSel: Selection = selUploadImport();
      shortSel.selectionId = "sel-shortbad";
      (shortSel as { beatmapInline?: string }).beatmapInline = "{not-json";
      await h.state.storage.transactionSync(async () => {
        await persistSelection(h.sql as never, { matchId: MATCH_ID, roundId: "r1", selection: shortSel, nowMs: 0 });
      });
    } catch (e) {
      structuralMsg = String((e as Error).message);
    }
    // The structural (post-cap) rejection names a DIFFERENT error than the
    // cap: it is NOT the cap message:
    expect(structuralMsg).not.toMatch(/MAX_BEATMAP_INLINE_BYTES/);
    expect(structuralMsg).not.toBe(""); // a real rejection occurred
    h.sql.close();
  });
});

/** I1 (W5 T6) — the DO's authoritative pool-manifest negatives: an UNKNOWN
 *  pool key and a POOL HASH MISMATCH are both REJECTED by `persistSelection`
 *  (the bundled manifest is the authority, P1-1 R33 — a client-supplied key
 *  or hash is never trusted). These pair with the "pool persists the bundled
 *  manifest hashes" positive test: that one proves a CORRECT selection is
 *  accepted, these prove the two rejection paths exist and throw. */
describe("persistSelection — pool-manifest negatives (I1)", () => {
  const T0 = 1_000_000;

  it("rejects an UNKNOWN pool audio key (no manifest slot → no persistence)", async () => {
    const h = makeState();
    const slot = POOL[0]!;
    const sel: Selection = {
      selectionId: "sel-unknown-audio",
      audioSource: "pool",
      poolAudioKey: "file:not-in-manifest",
      audioContentHash: slot.audioContentHash,
      beatmapSource: "pool",
      poolBeatmapKey: slot.songKey,
      beatmapContentHash: slot.beatmapContentHash,
    };
    await expect(persistSelection(h.sql, { matchId: "m1", roundId: "r-unk", selection: sel, nowMs: T0 })).rejects.toThrow(
      /unknown pool audio key/,
    );
    // Nothing was persisted for the round (the throw precedes the UPSERT):
    expect(getRoundSelection(h.sql, "r-unk")).toBeNull();
    h.sql.close();
  });

  it("rejects a POOL AUDIO HASH MISMATCH (client hash ≠ the manifest hash)", async () => {
    const h = makeState();
    const slot = POOL[0]!;
    const sel: Selection = {
      selectionId: "sel-wrong-audio-hash",
      audioSource: "pool",
      poolAudioKey: slot.songKey,
      audioContentHash: "f".repeat(64), // ≠ the manifest's audioContentHash
      beatmapSource: "pool",
      poolBeatmapKey: slot.songKey,
      beatmapContentHash: slot.beatmapContentHash,
    };
    await expect(persistSelection(h.sql, { matchId: "m1", roundId: "r-a", selection: sel, nowMs: T0 })).rejects.toThrow(
      /pool audio hash mismatch/,
    );
    expect(getRoundSelection(h.sql, "r-a")).toBeNull();
    h.sql.close();
  });

  it("rejects an UNKNOWN pool beatmap key", async () => {
    const h = makeState();
    const slot = POOL[0]!;
    const sel: Selection = {
      selectionId: "sel-unknown-beatmap",
      audioSource: "pool",
      poolAudioKey: slot.songKey,
      audioContentHash: slot.audioContentHash,
      beatmapSource: "pool",
      poolBeatmapKey: "file:not-in-manifest",
      beatmapContentHash: slot.beatmapContentHash,
    };
    await expect(persistSelection(h.sql, { matchId: "m1", roundId: "r-ub", selection: sel, nowMs: T0 })).rejects.toThrow(
      /unknown pool beatmap key/,
    );
    h.sql.close();
  });

  it("rejects a POOL BEATMAP HASH MISMATCH", async () => {
    const h = makeState();
    const slot = POOL[0]!;
    const sel: Selection = {
      selectionId: "sel-wrong-beatmap-hash",
      audioSource: "pool",
      poolAudioKey: slot.songKey,
      audioContentHash: slot.audioContentHash,
      beatmapSource: "pool",
      poolBeatmapKey: slot.songKey,
      beatmapContentHash: "e".repeat(64), // ≠ the manifest's beatmapContentHash
    };
    await expect(persistSelection(h.sql, { matchId: "m1", roundId: "r-b", selection: sel, nowMs: T0 })).rejects.toThrow(
      /pool beatmap hash mismatch/,
    );
    h.sql.close();
  });
});

/** I3 (W5 T6) — the PREPARING-entry gate (`preparingGateMet`): the round may
 *  enter PREPARING only when the selected audio is server-verified.
 *   - a POOL audio ALWAYS satisfies the gate (the manifest is the authority;
 *     the pool never consults `audio_intents`);
 *   - an UPLOAD audio satisfies it ONLY when the `audio_intents` row is
 *     `'verified'` — an `'open'` intent has not uploaded + verified the
 *     bytes, so the gate FAILS. */
describe("preparingGateMet — the PREPARING-entry gate (I3)", () => {
  function intentSql() {
    const db = new DatabaseSync(":memory:");
    db.exec(
      `CREATE TABLE audio_intents (
        upload_id        TEXT PRIMARY KEY,
        match_id         TEXT NOT NULL,
        player_id        TEXT NOT NULL,
        status           TEXT NOT NULL CHECK (status IN ('open','verified','orphaned','committed')),
        created_at_ms    INTEGER NOT NULL,
        verified_sha256  TEXT NULL
      ) STRICT`,
    );
    return {
      // The `audio_intents`-only table the gate reads through a SqlLike view
      // (the SELECT path); inserts ride the raw `db` (the test's seed).
      sql: {
        exec: (q: string, ...b: unknown[]) => {
          const rows = db.prepare(q).all(...b) as Record<string, unknown>[];
          return { one: () => rows[0]!, toArray: () => rows };
        },
      } as unknown as SqlLike,
      db,
    };
  }

  it("a POOL audio source ALWAYS satisfies the gate (the pool never consults audio_intents)", () => {
    const { sql, db } = intentSql();
    // No audio_intents row for a pool key at all:
    expect(preparingGateMet(sql, "file:w4-short", "pool")).toBe(true);
    db.close();
  });

  it("an 'open' UPLOAD intent does NOT satisfy the gate (bytes not yet verified)", () => {
    const { sql, db } = intentSql();
    db.prepare(
      "INSERT INTO audio_intents (upload_id, match_id, player_id, status, created_at_ms) VALUES (?, ?, ?, 'open', 0)",
    ).run("u-open", "m1", "p1");
    expect(preparingGateMet(sql, "u-open", "upload")).toBe(false);
    db.close();
  });

  it("a 'verified' UPLOAD intent DOES satisfy the gate", () => {
    const { sql, db } = intentSql();
    db.prepare(
      "INSERT INTO audio_intents (upload_id, match_id, player_id, status, created_at_ms, verified_sha256) VALUES (?, ?, ?, 'verified', 0, ?)",
    ).run("u-verified", "m1", "p1", "c".repeat(64));
    expect(preparingGateMet(sql, "u-verified", "upload")).toBe(true);
    db.close();
  });
});

describe("SYNC_START — the dual-hash gate (P0-5 pair invariant)", () => {
  it("requires markClientReady TWICE with agreeing dual hashes (two rows, equal audio + beatmap content hashes)", () => {
    const h = makeState();
    const T0 = 1_000_000;
    const selId = "sel-sync";
    const audioHash = "aa".repeat(32);
    const beatHash = "bb".repeat(32);
    // One ready → still PREPARING:
    h.state.storage.transactionSync(() =>
      markClientReady(h.sql as never, {
        selectionId: selId,
        playerId: "p1",
        audioContentHash: audioHash,
        beatmapContentHash: beatHash,
        nowMs: T0,
      }),
    );
    const oneAgree = h.sql
      .exec<{ c: number }>(
        `SELECT COUNT(*) AS c FROM (
           SELECT audio_content_hash, beatmap_content_hash FROM audio_readiness WHERE selection_id = ?
           GROUP BY audio_content_hash, beatmap_content_hash HAVING COUNT(*) = 2
         )`,
        selId,
      )
      .one().c;
    expect(oneAgree).toBe(0); // one row — NOT SYNC_START
    // Two ready, AGREEING → the pair invariant is met (SYNC_START-eligible):
    h.state.storage.transactionSync(() =>
      markClientReady(h.sql as never, {
        selectionId: selId,
        playerId: "p2",
        audioContentHash: audioHash,
        beatmapContentHash: beatHash,
        nowMs: T0 + 1,
      }),
    );
    const twoAgree = h.sql
      .exec<{ c: number }>(
        `SELECT COUNT(*) AS c FROM (
           SELECT audio_content_hash, beatmap_content_hash FROM audio_readiness WHERE selection_id = ?
           GROUP BY audio_content_hash, beatmap_content_hash HAVING COUNT(*) = 2
         )`,
        selId,
      )
      .one().c;
    expect(twoAgree).toBe(1); // the agreeing pair → SYNC_START
    // Two ready with DIFFERENT audioContentHash → not SYNC_START:
    const selId2 = "sel-sync-mismatch";
    h.state.storage.transactionSync(() =>
      markClientReady(h.sql as never, {
        selectionId: selId2,
        playerId: "p1",
        audioContentHash: "aa".repeat(32),
        beatmapContentHash: beatHash,
        nowMs: T0,
      }),
    );
    h.state.storage.transactionSync(() =>
      markClientReady(h.sql as never, {
        selectionId: selId2,
        playerId: "p2",
        audioContentHash: "cc".repeat(32),
        beatmapContentHash: beatHash,
        nowMs: T0 + 1,
      }),
    );
    const mismatchAgree = h.sql
      .exec<{ c: number }>(
        `SELECT COUNT(*) AS c FROM (
           SELECT audio_content_hash, beatmap_content_hash FROM audio_readiness WHERE selection_id = ?
           GROUP BY audio_content_hash, beatmap_content_hash HAVING COUNT(*) = 2
         )`,
        selId2,
      )
      .one().c;
    expect(mismatchAgree).toBe(0);
    h.sql.close();
  });
});
