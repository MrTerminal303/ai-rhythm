// W4 T7 — broadcast recipient filter. `recipients` keeps only sockets where
// `isEligible` (attachment.ts — THE liveness predicate, shared with presence
// repair in T11) holds, and never closes a socket: a broadcast must have no
// side effects; expiry teardown owns closing.

import { type FakeSocketLike, CLOSING, isEligible, OPEN } from "./attachment.js";

export { CLOSING, OPEN };

/**
 * The single liveness filter. A replaced socket (same generation, older
 * socketGen) and a CLOSING handle both pass the generation check — only the
 * full `isEligible` (parse + joined + roomGen + slot + socketGen + OPEN)
 * keeps them out. Sockets failing any clause are SKIPPED, not closed.
 */
export function recipients(
  sockets: FakeSocketLike[],
  roomGen: string,
  slotSocketGen: (slot: 1 | 2) => number | null,
): FakeSocketLike[] {
  const room = { generation: roomGen };
  const out: FakeSocketLike[] = [];
  for (const ws of sockets) {
    // `isEligible` is per-slot: a socket qualifies iff it is live for the
    // slot it claims. An unparseable attachment fails both calls.
    if (isEligible(ws, 1, room, slotSocketGen) || isEligible(ws, 2, room, slotSocketGen)) {
      out.push(ws);
    }
  }
  return out;
}
