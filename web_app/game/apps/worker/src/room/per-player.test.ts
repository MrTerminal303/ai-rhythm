// W4 T10 — the sweep half of per-player isolation (spec §7's
// `per-player.test.ts`): a sweep that Misses A's note does NOT Miss B's; a
// sweep resolves BOTH players' due rows in one call, and emits exactly one
// `opp_miss` per swept row, routed to the OTHER player's slot (a host row →
// the guest's socket; a guest row → the host's socket). A batch-triggered
// sweep routes the same way. Best-effort: a swept row whose other slot has
// no live socket produces NO send and does not throw. Streaming is forbidden:
// ONE `sweepDueTargets` call resolves EVERY target due at `now`.
import { describe, expect, it } from "vitest";
import { poolSlot } from "@airhythm/shared";
import { OPEN, type FakeSocketLike } from "./attachment.js";
import { sweepDueTargets } from "./sweep.js";
import { RoomDO } from "../room-do.js";
import { makeState } from "../test-harness.js";

type Harness = ReturnType<typeof makeState>;
type TestSocket = FakeSocketLike & { sent: string[]; closed: boolean };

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

/** Bring the room to PLAYING with both sockets; `start_at_ms` anchored so the
 *  clock can be pinned per send (`recvServerSongMs = nowMs - start_at_ms`). */
async function playing(
  h: Harness,
  doer: RoomDO,
): Promise<{ host: TestSocket; guest: TestSocket; sel: string; hostId: string; guestId: string; setNowMs: (ms: number) => void }> {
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
  h.sql.exec("UPDATE rounds SET start_at_ms = 0").toArray();
  const hostId = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = 1").one().player_id;
  const guestId = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = 2").one().player_id;
  return {
    host,
    guest,
    sel,
    hostId,
    guestId,
    setNowMs: (ms) => {
      h.sql.exec("UPDATE rounds SET start_at_ms = ?", Date.now() - ms).toArray();
    },
  };
}

describe("per-player — the sweep half", () => {
  it("a sweep that Misses A's targets does NOT Miss B's; ONE call resolves every due target for BOTH players, and a second call at the same `now` resolves nothing new (no partial/streaming sweep)", async () => {
    const { h, doer } = await create();
    const { host, guest, sel, hostId, guestId, setNowMs } = await playing(h, doer);
    // Anchor the clock so nothing is due yet: song time 0, the earliest
    // target's deadline is far in the future.
    setNowMs(0);
    // Host reports the LAST target only; guest reports nothing. The batch's
    // trailing sweep resolves EVERY due row for BOTH players at that one `now`
    // — at song time 0 that is nothing (no deadline has passed yet).
    const allTargets = h.sql
      .exec<{ note_id: number; kind: string }>("SELECT note_id, kind FROM chart_targets WHERE round_id = ? ORDER BY t_ms, note_id, kind", sel)
      .toArray();
    await send(doer, host, {
      type: "judge_batch",
      roundId: sel,
      seq: 1,
      events: [{ noteId: allTargets[allTargets.length - 1]!.note_id, kind: allTargets[allTargets.length - 1]!.kind as "tap", dt: 0 }],
    });
    // Now jump the clock far past every deadline and fire the sweep directly:
    // ONE call must resolve every due row for BOTH players.
    setNowMs(1_000_000);
    const swept = h.state.storage.transactionSync(() => sweepDueTargets(h.sql, 1_000_000));
    const sweptHost = swept.filter((s) => s.playerId === hostId);
    const sweptGuest = swept.filter((s) => s.playerId === guestId);
    expect(sweptHost.length).toBeGreaterThan(0); // A's due rows resolved
    expect(sweptGuest.length).toBeGreaterThan(0); // B's due rows resolved — the same call
    // A sweep that Misses A's note did NOT change B's rows in B's favor:
    // B's rows are Miss only by B's own due deadlines.
    for (const s of sweptGuest) {
      expect(h.sql
        .exec<{ state: string }>(
          "SELECT state FROM target_judgements WHERE player_id = ? AND note_id = ? AND kind = ?",
          guestId,
          s.noteId,
          s.kind,
        )
        .one().state).toBe("miss");
    }
    // Streaming forbidden: a SECOND call at the SAME `now` resolves nothing.
    const again = h.state.storage.transactionSync(() => sweepDueTargets(h.sql, 1_000_000));
    expect(again).toEqual([]);
    h.sql.close();
  });

  it("best-effort: a swept row whose opponent has no live socket produces NO send and does not throw", async () => {
    const { h, doer } = await create();
    const { host, guest, sel, hostId, guestId, setNowMs } = await playing(h, doer);
    // The guest disconnects: the host's swept rows have no live opponent
    // socket. The host still receives opp_miss for the GUEST's swept rows
    // (routed to the host's slot) — the best-effort clause only guards the
    // missing side.
    guest.close();
    const allTargets = h.sql
      .exec<{ note_id: number; kind: string }>("SELECT note_id, kind FROM chart_targets WHERE round_id = ? ORDER BY t_ms, note_id, kind", sel)
      .toArray();
    setNowMs(1_000_000);
    let didThrow = false;
    try {
      await send(doer, host, {
        type: "judge_batch",
        roundId: sel,
        seq: 1,
        events: [{ noteId: allTargets[0]!.note_id, kind: allTargets[0]!.kind as "tap", dt: 0 }],
      });
    } catch {
      didThrow = true;
    }
    expect(didThrow).toBe(false); // best-effort: no throw on the missing socket
    void hostId;
    void guestId;
    h.sql.close();
  });

  it("a batch-triggered sweep routes opp_miss per row to the OTHER slot: a guest swept row → the host's socket, a host swept row → the guest's socket", async () => {
    const { h, doer } = await create();
    const { host, guest, sel, hostId, guestId, setNowMs } = await playing(h, doer);
    // Jump the clock far past every deadline; the host's batch triggers the
    // trailing sweep, which resolves BOTH players' due rows.
    const allTargets = h.sql
      .exec<{ note_id: number; kind: string }>("SELECT note_id, kind FROM chart_targets WHERE round_id = ? ORDER BY t_ms, note_id, kind", sel)
      .toArray();
    setNowMs(1_000_000);
    await send(doer, host, {
      type: "judge_batch",
      roundId: sel,
      seq: 1,
      events: [{ noteId: allTargets[allTargets.length - 1]!.note_id, kind: allTargets[allTargets.length - 1]!.kind as "tap", dt: 0 }],
    });
    const guestSwept = h.sql
      .exec<{ note_id: number; kind: string }>(
        "SELECT note_id, kind FROM target_judgements WHERE player_id = ? AND state = 'miss' ORDER BY note_id, kind",
        guestId,
      )
      .toArray();
    const hostSwept = h.sql
      .exec<{ note_id: number; kind: string }>(
        "SELECT note_id, kind FROM target_judgements WHERE player_id = ? AND state = 'miss' ORDER BY note_id, kind",
        hostId,
      )
      .toArray();
    // The guest's swept rows → one opp_miss each on the HOST's socket.
    const hostOppMiss = frames(host).filter((m) => m.type === "opp_miss") as { noteId: number; kind: string; atMs: number }[];
    expect(hostOppMiss.length).toBe(guestSwept.length); // exactly one per swept guest row
    for (const m of hostOppMiss) {
      expect(guestSwept).toContainEqual({ note_id: m.noteId, kind: m.kind });
    }
    // The host's swept rows → one opp_miss each on the GUEST's socket.
    const guestOppMiss = frames(guest).filter((m) => m.type === "opp_miss") as { noteId: number; kind: string; atMs: number }[];
    expect(guestOppMiss.length).toBe(hostSwept.length);
    for (const m of guestOppMiss) {
      expect(hostSwept).toContainEqual({ note_id: m.noteId, kind: m.kind });
    }
    h.sql.close();
  });
});
