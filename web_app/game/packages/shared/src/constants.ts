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

export const KEY_COUNT = 4; // lane count — single source for zod literal + renderer geometry

// W4 (multiplayer, server-authoritative): timing constants for room lifecycle and
// server batching. One source for DO + clients (W4 T2).
export const GRACE_MS = 1000;
export const PLAUSIBILITY_MARGIN_MS = 10;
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
