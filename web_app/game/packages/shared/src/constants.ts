export type Grade = "perfect" | "great" | "good" | "miss";

export const JUDGE_WINDOWS = {
  perfect: 35, // |dt| <= 35
  great: 70, // 35 < |dt| <= 70
  good: 110, // 70 < |dt| <= 110
  miss: Infinity, // |dt| > 110 (or auto-miss at chartTime > note.t + 110)
} as const;

export const SCORE_WEIGHTS: Record<Grade, number> = {
  perfect: 1,
  great: 0.75,
  good: 0.4, // PLAN §7.3 (D16 supersedes W1 spec's 0.5; resolves D2)
  miss: 0,
};

export const PULSE_DURATION_MS = 80;

// D64 energy values under D70 economy governance (single source of truth:
// D64 supplies numerical values; D70 governs the economy implementation)
// Energy range 0–100
export const ENERGY = {
  // Perfect +0.3, Great +0.2, Good +0.1 (energy gain)
  gain: {
    perfect: 0.3,
    great: 0.2,
    good: 0.1,
  },
  // Miss +4, received-attack +6 (energy damage)
  damage: {
    miss: 4,
    receivedAttack: 6,
  },
  // Rolling damage cap ≤20 per rolling 10 seconds
  rollingDamageCap: 20,
  // Per-round damage cap ≤80
  perRoundDamageCap: 80,
  // Energy range 0–100
  min: 0,
  max: 100,
} as const;

export const KEY_COUNT = 4; // lane count — single source for zod literal + renderer geometry // lane count — single source for zod literal + renderer geometry

// W4 (multiplayer, server-authoritative): timing constants for room lifecycle and
// server batching. One source for DO + clients (W4 T2).
export const GRACE_MS = 1000;
export const PLAUSIBILITY_MARGIN_MS = 10;
// A client-reported hit time may be slightly ahead of the Durable Object clock
// because the browser clock anchor is estimated from ping/pong samples. Keep
// that allowance small: it is a clock-estimation tolerance, not a gameplay
// grace period. The server still rejects hits farther in the future.
export const MAX_FUTURE_HIT_LEAD_MS = 50;

// The browser queues judgement batches on a 200 ms cadence. Bound how long a
// claimed hit may be held before reaching the RoomDO (200 ms batching plus a
// 300 ms network/jitter budget). This is a policy ceiling, not a measured p99;
// validate it against real multiplayer telemetry before a competitive release.
export const MAX_HIT_DELIVERY_LAG_MS = 500;
export const TAIL_WINDOW_MS = 150;
export const SYNC_START_MS = 3500;
export const PLAYING_TAIL_MS = 5000;
export const RESULT_ADVANCE_MS = 4000;
export const IDLE_EXPIRY_MS = 1_800_000;
export const SWEEP_FALLBACK_MS = 1000;
export const MAX_BATCH_EVENTS = 32;
export const MAX_BATCH_BYTES = 8192;
export const MAX_REJECTIONS = 50;
export const ROOM_CODE_LENGTH = 6;

// W5 — pick + audio-transfer constants (W5 T5, single source for schema +
// DO + clients).
export const PICK_DEADLINE_MS = 90_000; // spec §2.2: each pick attempt gets 90 s
export const PREPARING_DEADLINE_MS = 90_000; // entering PREPARING: 90 s
export const PREPARING_EXTENSION_MS = 30_000; // the single 30 s extension
export const FORFEIT_ARBITRATION_WINDOW_MS = 10_000; // G4: single-vs-double forfeit window
// W5 T13 — the visibility forfeit: the ABSOLUTE server-stamped deadline for a
// hidden tab. `server_received_at + VISIBILITY_FORFEIT_MS` (never computed
// client-side — background tabs throttle JS timers). Misses still accrue
// while hidden; this is the FORFEIT clock, not a pause.
export const VISIBILITY_FORFEIT_MS = 20_000;
// W5 T14 — the disconnect forfeit: a dropped socket during an active round
// owes an ABSOLUTE 30 s deadline; a rejoin inside the window cancels it.
// Independent from the 20 s visibility clock — the sooner wins.
export const DISCONNECT_FORFEIT_MS = 30_000;
export const MIN_POOL_SONGS = 6; // spec §2.2: the deterministic final pick needs a pool floor
export const MAX_BEATMAP_INLINE_BYTES = 2_000_000; // P2-1 R25: DO-side pre-parse cap

// W5 T10 — the audio-transfer budget + HMAC + retention constants (the single
// source for the Worker's /audio/* routes + the RoomDO's HMAC signing).
export const AUDIO_MAX_BYTES = 10 * 1024 * 1024; // 10 MB bucket-level cap
export const AUDIO_MAX_DURATION_MS = 360_000; // P1-4 R25 (matches the audio_intents DDL CHECK)
export const UPLOAD_URL_TTL_S = 2 * 60 * 60; // Supabase signed upload URL: 2 h (provider-defined)
export const DOWNLOAD_URL_TTL_S = 30 * 60; // 30 min signed-URL TTL
export const HMAC_WINDOW_MS = 30_000; // |now - ts| bound for the /audio/* HMAC envelope
export const HMAC_KEY_VERSION = 1; // P1-4 R21: rotation = a coordinated bump on both sides (DECISIONS-logged)
export const AUDIO_RETENTION_POST_ROUND_MS = 60_000; // 60 s post-round cleanup requeue window
export const AUDIO_RETENTION_ABANDONED_MS = 24 * 60 * 60 * 1000; // 24 h — the nightly sweep's abandoned-object cutoff
export const AUDIO_RATE_LIMIT_MAX_CALLS = 10; // per room / 60 s sliding window (NonceDO)
export const AUDIO_RATE_LIMIT_WINDOW_MS = 60_000;
