// protocol — W4 + W5 T5 schema contracts on a REAL zod instance.
//
// W5 T5 — the nine-phase Phase set, the new client->server + server->client
// messages, and the snapshot/state_self field extensions. Every assertion
// runs against the live schema values (schema.safeParse / .parse), not text.

import { describe, expect, it } from "vitest";
import {
  ERROR_CODES,
  KNOWN_TYPES,
  serverMessageSchema,
  clientMessageSchema,
  roundResultSchema,
  stateSelfSchema,
  snapshotSchema,
} from "./protocol.js";

// ---------------------------------------------------------------------------
// W5 — the nine-phase Phase set
// ---------------------------------------------------------------------------

const W5_PHASES = [
  "LOBBY",
  "PICKING",
  "PICKING_FINAL",
  "PREPARING",
  "SYNC_START",
  "PLAYING",
  "ROUND_RESULT",
  "MATCH_RESULT",
  "EXPIRED",
] as const;

/** A minimal W5 snapshot; only `phase` varies. */
function roomForPhase(phase: string) {
  return snapshotSchema.safeParse({
    revision: 1,
    room: {
      code: "234567",
      phase,
      hostId: "host",
      matchSeed: "00".repeat(16),
      selectedPoolId: "",
      selectedContentHash: "",
      selectionId: null,
      format: "BO3",
      matchId: "00".repeat(16),
      player1Wins: 0,
      player2Wins: 0,
      matchEndReason: null,
      clientReadyCount: 0,
      matchResultJson: null,
      pickerSlot: null,
      pickDeadlineMs: null,
      selection: null,
    },
    round: null,
    startAt: null,
    deadlineKind: "idle",
    players: [],
    deadlineMs: null,
  });
}

describe("W5 phaseSchema", () => {
  it("accepts all nine W5 phases and rejects a W4-only or unknown value", () => {
    for (const phase of W5_PHASES) {
      expect(roomForPhase(phase).success, `phase ${phase}`).toBe(true);
    }
    // A made-up phase must not parse:
    expect(roomForPhase("ROUND_CLOSING").success).toBe(false);
    expect(roomForPhase("W4_LOBBY").success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// W5 — the new client->server messages
// ---------------------------------------------------------------------------

describe("server error and transient progress contracts", () => {
  it("accepts the complete set of currently emitted RoomDO error frames", () => {
    for (const code of ["not_owner", "wrong_phase"] as const) {
      expect(serverMessageSchema.safeParse({ type: "error", code, message: "request refused" }).success).toBe(true);
    }
    expect(serverMessageSchema.safeParse({ type: "error", code: "bad_batch" }).success).toBe(true);
    expect(serverMessageSchema.safeParse({ type: "error", code: "bad_batch", roundId: null }).success).toBe(false);
  });

  it("accepts bounded opponent progress with the sender slot", () => {
    expect(serverMessageSchema.safeParse({
      type: "opponent_progress", slot: "p1", stage: "upload", pct: 42,
    }).success).toBe(true);
    expect(serverMessageSchema.safeParse({
      type: "opponent_progress", slot: "p3", stage: "upload", pct: 42,
    }).success).toBe(false);
    expect(serverMessageSchema.safeParse({
      type: "opponent_progress", slot: "p1", stage: "upload", pct: 101,
    }).success).toBe(false);
  });
});

describe("W5 client->server additions", () => {
  it("KNOWN_TYPES derives the new client messages without a hand-listed set", () => {
    for (const t of [
      "pick",
      "progress",
      "visibility",
      "forfeit_match",
      "leave_room",
      "request_rematch",
      "audio_acked",
      "request_upload_intent",
      "request_download_url",
      "set_match_settings",
      "set_presentation_settings",
    ]) {
      expect(KNOWN_TYPES.has(t)).toBe(true);
    }
  });

  it("a pick with an extra top-level field is rejected (strictObject)", () => {
    const r = clientMessageSchema.safeParse({
      type: "pick",
      selection: {
        audioSource: "pool",
        poolAudioKey: "file:w4-short",
        beatmapSource: "pool",
        poolBeatmapKey: "file:w4-short",
      },
      selectionId: "forged",
    });
    expect(r.success).toBe(false);
  });

  it("a pick selection carrying a client-supplied selectionId/hash/objectKey is rejected", () => {
    const base = {
      type: "pick",
      selection: {
        audioSource: "pool",
        poolAudioKey: "file:w4-short",
        beatmapSource: "pool",
        poolBeatmapKey: "file:w4-short",
      },
    };
    // Each rejected field is a strictObject violation on the nested selection:
    for (const field of [
      "selectionId",
      "audioContentHash",
      "beatmapContentHash",
      "audioObjectKey",
      "audioMetadata",
      "beatmapMetadata",
    ]) {
      const r = clientMessageSchema.safeParse({
        ...base,
        selection: { ...base.selection, [field]: "x" },
      });
      expect(r.success, `${field} must be rejected`).toBe(false);
    }
  });

  it("client_ready still accepts the W4 payload shape PLUS audioContentHash", () => {
    const ok = clientMessageSchema.safeParse({
      type: "client_ready",
      selectionId: "sel-1",
      songKey: "file:w4-short",
      beatmapContentHash: "00".repeat(32),
      audioContentHash: "00".repeat(32),
    });
    expect(ok.success).toBe(true);
    // The new hash is REQUIRED (not optional) on the W5 frame:
    const missing = clientMessageSchema.safeParse({
      type: "client_ready",
      selectionId: "sel-1",
      songKey: "file:w4-short",
      beatmapContentHash: "00".repeat(32),
    });
    expect(missing.success).toBe(false);
  });

  it("progress carries a stage enum + a bounded pct", () => {
    for (const stage of ["upload", "download", "decode"]) {
      expect(clientMessageSchema.safeParse({ type: "progress", stage, pct: 42 }).success).toBe(true);
    }
    expect(clientMessageSchema.safeParse({ type: "progress", stage: "bogus", pct: 42 }).success).toBe(false);
    expect(clientMessageSchema.safeParse({ type: "progress", stage: "upload", pct: 101 }).success).toBe(false);
    expect(clientMessageSchema.safeParse({ type: "progress", stage: "upload", pct: -1 }).success).toBe(false);
  });

  it("visibility names an episode + round + hidden flag", () => {
    const r = clientMessageSchema.safeParse({
      type: "visibility",
      episodeId: "ep-1",
      roundId: "rnd-1",
      hidden: true,
    });
    expect(r.success).toBe(true);
    expect(clientMessageSchema.safeParse({ type: "visibility", episodeId: "e", roundId: "r" }).success).toBe(false);
  });

  it("audio_acked carries a nested strict metadata object (an unknown inner key is rejected)", () => {
    const ok = clientMessageSchema.safeParse({
      type: "audio_acked",
      uploadId: "u1",
      claimedSha256: "00".repeat(32),
      metadata: { durationMs: 20000, codec: "vorbis", sampleRate: 44100, channels: 2 },
    });
    expect(ok.success).toBe(true);
    const badInner = clientMessageSchema.safeParse({
      type: "audio_acked",
      uploadId: "u1",
      claimedSha256: "00".repeat(32),
      metadata: { durationMs: 20000, codec: "vorbis", sampleRate: 44100, channels: 2, bitDepth: 16 },
    });
    expect(badInner.success).toBe(false);
  });

  it("set_match_settings is optional-pool/format and format is the BO3/BO5 enum", () => {
    expect(clientMessageSchema.safeParse({ type: "set_match_settings" }).success).toBe(true);
    expect(clientMessageSchema.safeParse({ type: "set_match_settings", poolId: "short", format: "BO5" }).success).toBe(true);
    expect(clientMessageSchema.safeParse({ type: "set_match_settings", format: "BO7" }).success).toBe(false);
    expect(clientMessageSchema.safeParse({ type: "set_match_settings", format: 3 }).success).toBe(false);
  });

  it("set_presentation_settings accepts the two nested strict objects independently", () => {
    expect(
      clientMessageSchema.safeParse({
        type: "set_presentation_settings",
        backgroundRule: { style: "grid", dim: 50, motion: false },
      }).success,
    ).toBe(true);
    expect(
      clientMessageSchema.safeParse({
        type: "set_presentation_settings",
        presentation: { graphicsTier: "low", effectsLevel: "reduced" },
      }).success,
    ).toBe(true);
    // an unknown field inside backgroundRule is rejected (P2-7 R24):
    expect(
      clientMessageSchema.safeParse({
        type: "set_presentation_settings",
        backgroundRule: { style: "grid", dim: 50, motion: false, zoom: 1.5 },
      }).success,
    ).toBe(false);
    // dim is bounded 0..100:
    expect(
      clientMessageSchema.safeParse({
        type: "set_presentation_settings",
        backgroundRule: { style: "grid", dim: 101, motion: true },
      }).success,
    ).toBe(false);
  });

  it("the upload/download URL request frames correlate by requestId", () => {
    expect(
      clientMessageSchema.safeParse({
        type: "request_upload_intent",
        requestId: "rq-1",
        ext: "webm",
      }).success,
    ).toBe(true);
    expect(
      clientMessageSchema.safeParse({
        type: "request_download_url",
        requestId: "rq-2",
        selectionId: "sel-1",
      }).success,
    ).toBe(true);
    expect(clientMessageSchema.safeParse({ type: "request_upload_intent", requestId: "r", ext: "wav" }).success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// W5 — the new server->client messages
// ---------------------------------------------------------------------------

describe("W5 server->client additions", () => {
  it("upload_intent / download_url / audio_url_error / audio_verify_error parse", () => {
    expect(
      serverMessageSchema.safeParse({
        type: "upload_intent",
        requestId: "rq-1",
        uploadId: "u1",
        signedUrl: "https://example.com/upload?sig=abc",
        objectKey: "temp-audio/u1",
        expiresAtMs: 1_800_000_000_000,
      }).success,
    ).toBe(true);
    expect(
      serverMessageSchema.safeParse({
        type: "download_url",
        requestId: "rq-2",
        selectionId: "sel-1",
        signedUrl: "https://example.com/download?sig=abc",
        expiresAtMs: 1_800_000_000_000,
      }).success,
    ).toBe(true);
    // Upload-intent is a strict discriminated two-branch contract, while the
    // old pre-probe frame remains accepted for an in-flight compatibility window.
    const commonIntent = {
      type: "upload_intent",
      requestId: "rq-upload",
      uploadId: "u1",
      objectKey: "temp-audio/ROOM/m/r/u1/audio.mp3",
      expiresAtMs: 1_800_000_000_000,
    };
    expect(serverMessageSchema.safeParse({
      ...commonIntent,
      signedUrl: "https://example.com/upload?sig=abc",
    }).success).toBe(true); // legacy fresh-upload frame
    expect(serverMessageSchema.safeParse({
      ...commonIntent,
      signedUrl: "https://example.com/upload?sig=abc",
      exists: false,
      uploadUrlKind: "upload",
    }).success).toBe(true); // current fresh-upload frame
    expect(serverMessageSchema.safeParse({
      ...commonIntent,
      exists: true,
      uploadUrlKind: "reuse",
    }).success).toBe(true); // current reuse frame: no signed URL capability
    expect(serverMessageSchema.safeParse({
      ...commonIntent,
      signedUrl: "https://example.com/download?sig=abc",
      exists: true,
      uploadUrlKind: "reuse",
    }).success).toBe(false); // contradictory reuse frame must be rejected
    expect(serverMessageSchema.safeParse({
      ...commonIntent,
      exists: true,
      uploadUrlKind: "upload",
    }).success).toBe(false); // flags must describe the same branch
    for (const code of ["not_owner", "stale_selection", "expired", "server_error", "pool_audio_no_upload", "wrong_phase"]) {
      expect(
        serverMessageSchema.safeParse({ type: "audio_url_error", requestId: "rq-2", code, message: "m" }).success,
        `audio_url_error ${code}`,
      ).toBe(true);
    }
    // P2-5 R35 — a pre-R35 4-value enum would reject the 5th:
    expect(
      serverMessageSchema.safeParse({
        type: "audio_url_error",
        requestId: "rq-2",
        code: "timeout",
        message: "client-local outcome, NOT a DO frame (P2-2 R25)",
      }).success,
    ).toBe(false);
    expect(
      serverMessageSchema.safeParse({
        type: "audio_verify_error",
        uploadId: "u1",
        code: "server_error",
        message: "verify failed",
      }).success,
    ).toBe(true);
    // audio_verify_error is code-fixed to the literal "server_error":
    expect(
      serverMessageSchema.safeParse({
        type: "audio_verify_error",
        uploadId: "u1",
        code: "not_owner",
        message: "wrong code",
      }).success,
    ).toBe(false);
  });

  it("match_result accepts winner: null and endReason 'no_winner'", () => {
    const base = {
      type: "match_result" as const,
      matchId: "00".repeat(16),
      format: "BO3" as const,
      winner: null,
      endReason: "no_winner" as const,
      player1Wins: 1,
      player2Wins: 1,
      rounds: [],
    };
    expect(serverMessageSchema.safeParse(base).success).toBe(true);
  });

  it("match_result accepts endReason 'forfeit_double' (P0-6-B: the wire JSON value for a simultaneous double forfeit)", () => {
    const base = {
      type: "match_result" as const,
      matchId: "00".repeat(16),
      format: "BO3" as const,
      winner: null,
      endReason: "forfeit_double" as const,
      player1Wins: 0,
      player2Wins: 0,
      rounds: [
        {
          roundId: "r1",
          songKey: "file:w4-short",
          winner: "draw",
          forfeitedSlots: ["p1", "p2"],
          players: [],
        },
      ],
    };
    const r = serverMessageSchema.safeParse(base);
    expect(r.success).toBe(true);
    // P1-2 R30 — 'rounds_exhausted' is REMOVED: a bare rounds_exhausted frame fails:
    expect(
      serverMessageSchema.safeParse({ ...base, endReason: "rounds_exhausted" }).success,
    ).toBe(false);
  });

  it("match_result's round entries carry a forfeitedSlots array (P0-6-B)", () => {
    const rounds = [
      {
        roundId: "r1",
        songKey: "file:w4-short",
        winner: "p1",
        forfeitedSlots: ["p2"],
        players: [
          {
            playerId: "u1",
            score: 100,
            accuracy: 0.9,
            maxCombo: 12,
            judgements: { perfect: 10, great: 5, good: 1, miss: 0 },
          },
        ],
      },
    ];
    const r = serverMessageSchema.safeParse({
      type: "match_result",
      matchId: "00".repeat(16),
      format: "BO3",
      winner: "p1",
      endReason: "forfeit",
      player1Wins: 1,
      player2Wins: 0,
      rounds,
    });
    expect(r.success).toBe(true);
    // a made-up endReason fails the 5-value enum:
    const bad = serverMessageSchema.safeParse({
      type: "match_result",
      matchId: "00".repeat(16),
      format: "BO3",
      winner: null,
      endReason: "rounds_exhausted",
      player1Wins: 0,
      player2Wins: 0,
      rounds: [],
    });
    expect(bad.success).toBe(false);
  });

  // T59 fix round 2 — fx_start must carry songTimestampMs for fade/speed effects.
  it("fx_start carries songTimestampMs (T59) and strictObject rejects unknown fields", () => {
    // DO-shaped fx_start with songTimestampMs (what the Room DO emits):
    const doFxStart = {
      type: "fx_start" as const,
      loadoutSlot: "p2" as const,
      seq: 1,
      skillId: "fade",
      playerId: "opp",
      songTimestampMs: 12345,
    };
    const ok = serverMessageSchema.safeParse(doFxStart);
    expect(ok.success, "DO fx_start with songTimestampMs must validate").toBe(true);
    if (ok.success) {
      const d = ok.data as { type: string; songTimestampMs?: number };
      expect(d.type).toBe("fx_start");
      expect(d.songTimestampMs).toBe(12345);
    }

    // A frame without songTimestampMs MUST fail (strictObject):
    const missing = { ...doFxStart };
    delete (missing as any).songTimestampMs;
    expect(serverMessageSchema.safeParse(missing).success).toBe(false);

    // An extra unknown field MUST fail:
    const extra = { ...doFxStart, forged: "x" };
    expect(serverMessageSchema.safeParse(extra).success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// W5 — state_self + snapshot extensions
// ---------------------------------------------------------------------------

describe("W5 state_self + snapshot extensions", () => {
  it("state_self carries nullable audioContentHash/beatmapContentHash", () => {
    const ok = stateSelfSchema.safeParse({
      type: "state_self",
      playerId: "p1",
      resumeToken: "tok",
      expectedSeq: 1,
      audioContentHash: "00".repeat(32),
      beatmapContentHash: "00".repeat(32),
    });
    expect(ok.success).toBe(true);
    // The fields are nullable (a non-ready player has no hashes yet):
    expect(
      stateSelfSchema.safeParse({
        type: "state_self",
        playerId: "p1",
        resumeToken: "tok",
        expectedSeq: 1,
        audioContentHash: null,
        beatmapContentHash: null,
      }).success,
    ).toBe(true);
    // …and are REQUIRED on the W5 frame (the W4 3-field frame no longer parses):
    expect(
      stateSelfSchema.safeParse({
        type: "state_self",
        playerId: "p1",
        resumeToken: "tok",
        expectedSeq: 1,
      }).success,
    ).toBe(false);
  });

  it("snapshot.room carries the W5 match fields + clientReadyCount (0|1|2)", () => {
    for (const n of [0, 1, 2]) {
      expect(
        snapshotSchema.safeParse({
          revision: 1,
          room: {
            code: "234567",
            phase: "MATCH_RESULT",
            hostId: "h",
            matchSeed: "00".repeat(16),
            selectedPoolId: "",
            selectedContentHash: "",
            selectionId: null,
            format: "BO5",
            matchId: "00".repeat(16),
            player1Wins: 3,
            player2Wins: 2,
            matchEndReason: "clinch",
            clientReadyCount: n,
            matchResultJson: JSON.stringify({ type: "match_result" }),
            pickerSlot: 1,
            pickDeadlineMs: 1_800_000_000_000,
            selection: null,
          },
          round: null,
          startAt: null,
          deadlineKind: "idle",
          players: [],
          deadlineMs: null,
        }).success,
        `clientReadyCount ${n}`,
      ).toBe(true);
    }
    // A third ready count is NOT representable (two players):
    expect(
      snapshotSchema.safeParse({
        revision: 1,
        room: {
          code: "234567",
          phase: "LOBBY",
          hostId: "h",
          matchSeed: "00".repeat(16),
          selectedPoolId: "",
          selectedContentHash: "",
          selectionId: null,
          format: "BO3",
          matchId: "00".repeat(16),
          player1Wins: 0,
          player2Wins: 0,
          matchEndReason: null,
          clientReadyCount: 3,
          matchResultJson: null,
          pickerSlot: null,
          pickDeadlineMs: null,
          selection: null,
        },
        round: null,
        startAt: null,
        deadlineKind: "idle",
        players: [],
        deadlineMs: null,
      }).success,
    ).toBe(false);
  });

  it("snapshot.room.selection accepts a canonical pool/pool Selection", () => {
    const r = snapshotSchema.safeParse({
      revision: 1,
      room: {
        code: "234567",
        phase: "PREPARING",
        hostId: "h",
        matchSeed: "00".repeat(16),
        selectedPoolId: "file:w4-short",
        selectedContentHash: "00".repeat(32),
        selectionId: "sel-1",
        format: "BO3",
        matchId: "00".repeat(16),
        player1Wins: 0,
        player2Wins: 0,
        matchEndReason: null,
        clientReadyCount: 0,
        matchResultJson: null,
        pickerSlot: 1,
        pickDeadlineMs: null,
        selection: {
          selectionId: "sel-1",
          audioSource: "pool",
          poolAudioKey: "file:w4-short",
          audioContentHash: "00".repeat(32),
          beatmapSource: "pool",
          poolBeatmapKey: "file:w4-short",
          beatmapContentHash: "00".repeat(32),
        },
      },
      round: null,
      startAt: null,
      deadlineKind: "idle",
      players: [],
      deadlineMs: null,
    });
    expect(r.success).toBe(true);
    // an unknown field inside the canonical Selection is rejected (P1-4 R29):
    const bad = snapshotSchema.safeParse({
      revision: 1,
      room: {
        code: "234567",
        phase: "PREPARING",
        hostId: "h",
        matchSeed: "00".repeat(16),
        selectedPoolId: "file:w4-short",
        selectedContentHash: "00".repeat(32),
        selectionId: "sel-1",
        format: "BO3",
        matchId: "00".repeat(16),
        player1Wins: 0,
        player2Wins: 0,
        matchEndReason: null,
        clientReadyCount: 0,
        matchResultJson: null,
        pickerSlot: 1,
        pickDeadlineMs: null,
        selection: {
          selectionId: "sel-1",
          audioSource: "pool",
          poolAudioKey: "file:w4-short",
          audioContentHash: "00".repeat(32),
          beatmapSource: "pool",
          poolBeatmapKey: "file:w4-short",
          beatmapContentHash: "00".repeat(32),
          beatmapMetadata: { forged: true },
        },
      },
      round: null,
      startAt: null,
      deadlineKind: "idle",
      players: [],
      deadlineMs: null,
    });
    expect(bad.success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// W4 regression — the pre-T5 surface still parses
// ---------------------------------------------------------------------------

describe("W4 surface regression", () => {
  it("the W4 client frames still parse", () => {
    expect(
      clientMessageSchema.safeParse({
        type: "join",
        displayName: "host",
      }).success,
    ).toBe(true);
    expect(
      clientMessageSchema.safeParse({
        type: "set_settings",
        poolId: "short",
      }).success,
    ).toBe(true);
    expect(
      clientMessageSchema.safeParse({
        type: "judge_batch",
        roundId: "r1",
        seq: 1,
        events: [{ noteId: 0, kind: "tap", dt: 0 }],
      }).success,
    ).toBe(true);
    expect(clientMessageSchema.safeParse({ type: "ping", t: 1 }).success).toBe(true);
  });

  it("the W4 server frames still parse", () => {
    expect(
      serverMessageSchema.safeParse({
        type: "start_at",
        serverTimeMs: 1_000,
        roundId: "r1",
      }).success,
    ).toBe(true);
    expect(
      serverMessageSchema.safeParse({
        type: "judge_ack",
        roundId: "r1",
        seq: 1,
        accepted: 1,
        results: [{ noteId: 0, kind: "tap", grade: "perfect" }],
        score: 100,
        combo: 1,
      }).success,
    ).toBe(true);
    expect(serverMessageSchema.safeParse({ type: "pong", t: 1, serverTimeMs: 2 }).success).toBe(true);
    for (const code of ERROR_CODES) {
      expect(
        serverMessageSchema.safeParse({ type: "error", code }).success,
        `error ${code}`,
      ).toBe(true);
    }
  });

  it("round_result still carries a forfeitBy single slot or null", () => {
    expect(
      roundResultSchema.safeParse({
        type: "round_result",
        roundId: "r1",
        winner: "p1",
        forfeitBy: "p2",
        players: [],
        replayHash: "h",
      }).success,
    ).toBe(true);
  });
});
