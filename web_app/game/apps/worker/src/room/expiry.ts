// W4 T11 — the expiry teardown (spec §5.9a's decide → close → delete, ONE
// reconcile pass, room row DELETED — no tombstone, no extra stage).
//
// **Step 0 BEFORE the durable marker** (the arm-first order, normative):
// `syncPhysicalAlarm(storage, now + SWEEP_FALLBACK_MS)` arms the PHYSICAL
// alarm before the `EXPIRED` marker commits. A crash between the two windows
// is the difference between "an unwakeable marker" (unsafe) and "an
// overdue-LOBBY alarm that re-runs the whole teardown" (safe). Arming a
// wakeup is neither a decision nor a destruction, so it may precede the
// commit.
//
// **Step 1** — the marker commit: `UPDATE room SET phase='EXPIRED',
// next_alarm_ms = now + SWEEP_FALLBACK_MS, next_alarm_kind = 'sweep' WHERE
// code = ? AND phase != 'EXPIRED'` in its OWN `transactionSync` — the phase
// IS the recovery marker (the only one).
//
// **Step 2** — the close boundary: request `close(4000, "room expired")` on
// every socket `getWebSockets()` returns, INLINE here. This is the ONE
// expiry-only exception to the "caller delivers effects after commit" rule:
// the close must sit BETWEEN the marker commit and the delete — a
// post-commit effect would run after the rows (and the room) are gone.
// The boundary is "a close was REQUESTED for every extant socket", NEVER
// "the list is empty": `getWebSockets()` can keep returning a CLOSING
// handle indefinitely (Review Focus #1), and the generation guard — not the
// close — is what makes a lingering socket harmless.
//
// **Step 3** — the delete: ALL durable rows in ONE `transactionSync`,
// children first, the `room` row LAST (the room row is the recovery key and
// the code-reuse guard). The transaction is atomic, so a failure ROLLS BACK
// COMPLETELY — the room row and every child survive, still `EXPIRED`, with
// the fallback alarm armed, and the next pass retries the whole delete.
// Child-before-room is kept because it is the only order that would stay
// correct if the transaction were ever split; the transaction itself is what
// provides the crash safety.
//
// Re-entrancy: a second pass finds `phase = 'EXPIRED'` (or, after the
// delete, no room row) and is a NO-OP. `teardown` returns nothing — it owns
// its three steps start to finish.

import { SWEEP_FALLBACK_MS, type Phase } from "@airhythm/shared";
import { syncPhysicalAlarm, type StorageLike } from "./alarm.js";
import type { SqlLike } from "./schema.js";

/** The socket surface the close requests run on (the `FakeSocketLike`
 *  shape — `close` is the only member used). */
export interface SocketLike {
  close(code?: number, reason?: string): void;
}

/** The storage slice `teardown` needs: the alarm pair + the `transactionSync`
 *  boundary. The live-socket registry is NOT here — it rides the DO STATE
 *  (`ctx.getWebSockets()`), so the caller injects the `sockets()` reader
 *  rather than reading it off storage. */
export interface TeardownStorage extends StorageLike {
  transactionSync<T>(fn: () => T): T;
}

/**
 * The §5.9a teardown: decide → close → delete, in the given order, `now`
 * the caller's clock (teardown never reads `Date.now()`). Idempotent on a
 * second pass (the marker UPDATE's `phase != 'EXPIRED'` guard 0-rows it).
 */
export function teardown(
  s: SqlLike,
  storage: TeardownStorage,
  sockets: () => SocketLike[],
  now: number,
  code: string,
): void {
  // Step 0 — arm the PHYSICAL fallback wakeup BEFORE the durable marker.
  // An armed alarm with no marker (a crash right after this call) finds an
  // overdue LOBBY and re-runs the whole sequence — the arm-first order
  // leaves no unwakeable window.
  syncPhysicalAlarm(storage, now + SWEEP_FALLBACK_MS);
  // Step 1 — the durable marker (the phase IS the recovery key).
  storage.transactionSync(() => {
    s.exec(
      "UPDATE room SET phase = 'EXPIRED', next_alarm_ms = ?, next_alarm_kind = 'sweep' WHERE code = ? AND phase != 'EXPIRED'",
      now + SWEEP_FALLBACK_MS,
      code,
    );
  });
  // Step 2 — the close boundary: request the close on every extant socket,
  // inline. The boundary is "requested", not "the list is empty".
  for (const sock of sockets() as unknown as SocketLike[]) {
    sock.close(4000, "room expired");
  }
  // Step 3 — the atomic delete: children first, the room row LAST. One
  // transaction: a failure rolls back COMPLETELY (no partial progress).
  storage.transactionSync(() => {
    s.exec("DELETE FROM event_log");
    s.exec("DELETE FROM target_judgements");
    s.exec("DELETE FROM chart_targets");
    s.exec("DELETE FROM rounds");
    s.exec("DELETE FROM players");
    s.exec("DELETE FROM room WHERE code = ?", code);
  });
}

// The `Phase` import keeps the module honest about the marker's value.
export type { Phase };
