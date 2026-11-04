// W4 T7 — socket attachment: two-stage identity + THE liveness predicate.
// One attachment schema, one shape guard, one routing helper, one eligibility
// test. Provisional sockets ({ roomGen, joined: false }) own no slot; the full
// attachment lands only after the join transaction commits (spec §5.4, two-stage).
// `isEligible` is the single liveness definition shared by `recipients`
// (broadcast.ts), presence repair (T11), and the close handler.

/**
 * WebSocket readyState values — the platform's own symbolic set. A `CLOSING`
 * handle is NEVER live: `ctx.getWebSockets()` keeps returning it after
 * `close()` (spec §5.3). Tests import these instead of bare numbers.
 */
export const OPEN = 1;
export const CLOSING = 2;
export const CLOSED = 3;

/** The one attachment schema — `socketGen` (replaced-socket rule) and
 *  `roomGen` (expiry contract §5.9a) are both required, full stop. */
export type Attachment =
  | { roomGen: string; joined: false }
  | { roomGen: string; joined: true; playerId: string; slot: 1 | 2; socketGen: number };

/**
 * The socket shape the predicate needs — everything the platform's
 * `WebSocket` (or the harness's fake) exposes that `isEligible` reads.
 * Kept structural so the broadcast filter and the close handler type-check
 * against both. Test fakes may carry extra capture fields (`sent`,
 * `closed`) via intersection types.
 */
export interface FakeSocketLike {
  id: string;
  readyState: number;
  getAttachment(): unknown;
  serializeAttachment(a: unknown): string;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

/**
 * Read a socket's attachment from EITHER platform shape. The real workerd
 * `WebSocket` exposes `deserializeAttachment()` (and `serializeAttachment`);
 * the node:sqlite harness's fake exposes `getAttachment()`. The DO's socket
 * surface is the union, so every attachment read goes through this helper —
 * calling `getAttachment()` straight on a platform socket throws
 * `TypeError: socket.getAttachment is not a function` and kills
 * `webSocketMessage` (T15: that error is what kept `state_self` from ever
 * reaching the lobby).
 */
export function attachmentOf(ws: unknown): unknown {
  const s = ws as {
    deserializeAttachment?: () => unknown;
    getAttachment?: () => unknown;
  };
  if (typeof s.deserializeAttachment === "function") return s.deserializeAttachment();
  if (typeof s.getAttachment === "function") return s.getAttachment();
  return null;
}

/**
 * `null` on ANY malformed shape — missing `roomGen`, `joined`, or
 * (when `joined`) `playerId`/`slot`/`socketGen`. Handlers reject rather than
 * guess (spec §5.4, the one attachment schema).
 */
export function parseAttachment(raw: unknown): Attachment | null {
  // The platform's `serializeAttachment` stores a JSON string; `getAttachment`
  // returns it as-is. Both string and already-parsed object forms parse.
  let v: unknown = raw;
  if (typeof raw === "string") {
    try {
      v = JSON.parse(raw);
    } catch {
      return null; // malformed serialized attachment: reject, don't guess
    }
  }
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.roomGen !== "string" || typeof o.joined !== "boolean") return null;
  if (o.joined === false) return { roomGen: o.roomGen, joined: false };
  if (typeof o.playerId !== "string" || (o.slot !== 1 && o.slot !== 2) || typeof o.socketGen !== "number") {
    return null;
  }
  return { roomGen: o.roomGen, joined: true, playerId: o.playerId, slot: o.slot, socketGen: o.socketGen };
}

/**
 * THE liveness predicate. A socket is ELIGIBLE for `slot` iff its attachment
 * parses, is `joined`, its `roomGen` equals the room's current generation,
 * its `socketGen` equals the slot's CURRENT value, and `isOpen(ws)`.
 * Generation + socketGen alone prove BELONGING, never that the socket is
 * still usable — the state clause is load-bearing: `ctx.getWebSockets()`
 * keeps returning a CLOSING handle after `close()`, so an OPEN test is the
 * only socket-STATE check in the plan.
 */
export function isEligible(
  ws: FakeSocketLike,
  slot: 1 | 2,
  room: { generation: string },
  slotSocketGen: (slot: 1 | 2) => number | null,
): boolean {
  const a = parseAttachment(attachmentOf(ws));
  if (a === null || a.joined === false) return false;
  if (a.roomGen !== room.generation) return false;
  if (a.slot !== slot) return false;
  if (a.socketGen !== slotSocketGen(slot)) return false;
  return ws.readyState === OPEN;
}

/**
 * Inbound routing helper. `"join-only"` (provisional socket: ONLY `join`
 * passes; anything else is rejected, no mutation); `"allow"` (joined +
 * current + live: process normally); `"none"` (refuse: stale generation,
 * replaced socket, closed handle, or unparseable attachment).
 */
export type AdmitDecision = "join-only" | "allow" | "none";

/**
 * `admits` is the inbound message-routing helper: it answers "may this
 * socket's attachment talk to the room at all, and in which mode?" It does
 * NOT read socket STATE — the OPEN/CLOSING clause lives in `isEligible`,
 * the liveness predicate used by `recipients` and the close handler. A
 * joined attachment whose generations still match admits `"allow"` even if
 * the handle is mid-close; the caller (message handler) re-checks
 * eligibility when it needs to ACT on the socket.
 *
 *  - `null` attachment → `"none"` (malformed, refuse).
 *  - provisional (`joined: false`) → `"join-only"` when roomGen matches the
 *    room, `"none"` when stale. ONLY `join` may pass through; anything else
 *    is rejected with no mutation (spec §5.4, two-stage attachment).
 *  - joined + current generation + current socketGen → `"allow"`.
 *  - joined but stale roomGen, replaced (older) socketGen, or a slot with
 *    no player (null) → `"none"` (the replaced-socket rule).
 */
export function admits(
  a: Attachment | null,
  roomGen: string,
  slotSocketGen: (slot: 1 | 2) => number | null,
): AdmitDecision {
  if (a === null) return "none";
  if (a.joined === false) return a.roomGen === roomGen ? "join-only" : "none";
  if (a.roomGen !== roomGen) return "none";
  const current = slotSocketGen(a.slot);
  if (current === null || a.socketGen !== current) return "none";
  return "allow";
}
