// W4 T9 — the judge_batch guard: two explicit operations that run in DIFFERENT
// handler stages, because the DoS bound must land before ANY parsing and the
// strict schema must run against the reconciled round.
//
// Stage 1 (before reconciliation, before parsing): `admitFrame` — the raw-frame
// byte cap. A 10 MB frame is refused by the O(1) `raw.length` pre-check alone
// (UTF-16 units ≤ bytes, so the pre-check can only over-admit, never reject a
// legal frame); the exact `utf8Bytes` bound the work that IS ever encoded.
//
// Stage 3 (after reconciliation): `parseMessage` — JSON parse, type
// classification, strict schema. The `unknown_type` vs `bad_batch` split is
// decided HERE, against the reconciled round.
import {
  MAX_BATCH_BYTES,
  MAX_REJECTIONS,
  KNOWN_TYPES,
  clientMessageSchema,
  type ClientMessage,
  type ErrorCode,
} from "@airhythm/shared";

export type AdmitVerdict = { ok: true } | { ok: false; code: ErrorCode };

/** STAGE 1 (before reconciliation, before parsing): the raw-frame DoS bound. Nothing else. */
export function admitFrame(raw: string | ArrayBuffer, utf8Bytes: (s: string) => number): AdmitVerdict {
  // An ArrayBuffer frame is rejected OUTRIGHT as bad_batch — W4 has no binary
  // protocol; interpreting bytes as text would bypass the size semantics.
  if (typeof raw !== "string") return { ok: false, code: "bad_batch" };
  // The cheap pre-check: UTF-16 units ≤ bytes, so it only over-admits.
  if (raw.length > MAX_BATCH_BYTES) return { ok: false, code: "bad_batch" };
  // The exact bound on what the encoder actually touches.
  if (utf8Bytes(raw) > MAX_BATCH_BYTES) return { ok: false, code: "bad_batch" };
  return { ok: true };
}

export type ParseVerdict = { ok: true; msg: ClientMessage } | { ok: false; code: ErrorCode };

/** STAGE 3 (after reconciliation): parse, classify, validate. Returns the PARSED message. */
export function parseMessage(raw: string): ParseVerdict {
  // 1. JSON.parse failure → bad_batch.
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return { ok: false, code: "bad_batch" };
  }
  // 2. Not an object, or `type` is not a string → bad_batch.
  if (typeof v !== "object" || v === null || Array.isArray(v)) return { ok: false, code: "bad_batch" };
  const type = (v as Record<string, unknown>).type;
  if (typeof type !== "string") return { ok: false, code: "bad_batch" };
  // 3. Unknown type — decided BEFORE schema validation: a discriminated union
  //    rejects an unknown type AS a schema error, which would make
  //    `unknown_type` unreachable for the only input it describes.
  if (!KNOWN_TYPES.has(type)) return { ok: false, code: "unknown_type" };
  // 4. Known type but the message (or any nested object) fails its strict
  //    schema → bad_batch.
  const parsed = clientMessageSchema.safeParse(v);
  if (!parsed.success) return { ok: false, code: "bad_batch" };
  return { ok: true, msg: parsed.data };
}

/** Rejection accounting, shared by both stages: the caller increments, closes at MAX_REJECTIONS. */
export function rejectionExceeded(rejections: number): boolean {
  return rejections >= MAX_REJECTIONS;
}
