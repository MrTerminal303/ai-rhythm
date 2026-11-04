import { expect, it } from "vitest";
import { ERROR_CODES, FATAL_ERROR_CODES, KNOWN_TYPES, clientMessageSchema, serverMessageSchema } from "./protocol.js";
import { MAX_BATCH_EVENTS } from "./constants.js";

it("every error code round-trips and no code outside the set parses", () => {
  for (const code of ERROR_CODES) expect(serverMessageSchema.safeParse({ type: "error", code }).success).toBe(true);
  expect(serverMessageSchema.safeParse({ type: "error", code: "not_a_code" }).success).toBe(false);
  expect(new Set(FATAL_ERROR_CODES)).toEqual(new Set(["hash_mismatch", "room_full"]));
});

it("a rogue score field is a PARSE ERROR, not a strip (message AND event level)", () => {
  const ev = [{ noteId: 0, kind: "tap", dt: 5 }];
  expect(clientMessageSchema.safeParse({ type: "judge_batch", roundId: "r", seq: 1, score: 999, events: ev }).success).toBe(false);
  expect(clientMessageSchema.safeParse({ type: "judge_batch", roundId: "r", seq: 1, events: [{ ...ev[0], grade: "perfect" }] }).success).toBe(false);
});

it("events are capped at MAX_BATCH_EVENTS", () => {
  const ev = (i: number) => ({ noteId: i, kind: "tap", dt: 0 });
  const mk = (n: number) => ({ type: "judge_batch", roundId: "r", seq: 1, events: Array.from({ length: n }, (_, i) => ev(i)) });
  expect(clientMessageSchema.safeParse(mk(MAX_BATCH_EVENTS)).success).toBe(true);
  expect(clientMessageSchema.safeParse(mk(MAX_BATCH_EVENTS + 1)).success).toBe(false);
});

// every error code round-trips and no code outside the set parses
// KNOWN_TYPES is derived from the union's own options (never hand-listed), so it cannot drift
it("unknown type is rejected by the schema", () => {
  expect(clientMessageSchema.safeParse({ type: "chat", text: "hi" }).success).toBe(false);
});
it("KNOWN_TYPES is exactly the union's options", () => {
  expect(KNOWN_TYPES).toEqual(new Set(clientMessageSchema.options.map((o) => o.shape.type.value)));
});
