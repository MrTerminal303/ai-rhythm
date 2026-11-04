// W4 T8 — host-auth: host authority never changes. A host departure does NOT
// promote the opponent: `host_id` is fixed for the room's lifetime (first
// joiner, spec §5.4) and the room idles toward expiry (D38a: successive
// single-round matches, no implicit re-hosting).
import { describe, expect, it } from "vitest";
import { poolSlot } from "@airhythm/shared";
import { OPEN, type FakeSocketLike } from "./attachment.js";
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

function openSocket(h: Harness, doer: RoomDO): TestSocket {
  const ws = makeSocket();
  doer.acceptSocket(ws as never);
  return ws;
}

async function send(doer: RoomDO, ws: TestSocket, msg: unknown): Promise<void> {
  await doer.webSocketMessage(ws as never, JSON.stringify(msg) as never);
}

function frames(ws: TestSocket): Record<string, unknown>[] {
  return ws.sent.map((f) => JSON.parse(f) as Record<string, unknown>);
}

describe("host authority — set_settings by a non-host, always", () => {
  it("an opponent's set_settings is refused with not_host and mutates nothing — even after the host leaves", async () => {
    const { h, doer } = await create();
    const host = openSocket(h, doer);
    const guest = openSocket(h, doer);
    await send(doer, host, { type: "join", displayName: "Host" });
    await send(doer, guest, { type: "join", displayName: "Guest" });
    const hostId = h.sql.exec<{ host_id: string }>("SELECT host_id FROM room").one().host_id;
    const guestId = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = 2").one().player_id;
    expect(hostId).not.toBe(guestId);

    // The host's set_settings works (host authority is real).
    await send(doer, host, { type: "set_settings", poolId: "short" });
    expect(h.sql.exec<{ selected_pool_id: string }>("SELECT selected_pool_id FROM room").one().selected_pool_id).toBe("short");

    // The host departs.
    doer.webSocketClose(host as never);
    await new Promise((r) => setTimeout(r, 0));

    // NO promotion: the host_id is unchanged…
    expect(h.sql.exec<{ host_id: string }>("SELECT host_id FROM room").one().host_id).toBe(hostId);
    // …and the opponent's set_settings is STILL refused — the room idles
    // toward expiry instead of being re-hosted (the W4 host-auth rule).
    const revBefore = h.sql.exec<{ revision: number }>("SELECT revision FROM room").one().revision;
    await send(doer, guest, { type: "set_settings", poolId: "short" });
    const after = h.sql.exec<{ selected_pool_id: string | null; revision: number; next_alarm_kind: string }>(
      "SELECT selected_pool_id, revision, next_alarm_kind FROM room",
    ).one();
    expect(after.selected_pool_id).toBe("short"); // the original selection stands
    expect(after.revision).toBe(revBefore); // no committed mutation from the refused call
    expect(after.next_alarm_kind).toBe("idle"); // still idling toward expiry
    expect(frames(guest)).toContainEqual({ type: "error", code: "not_host" });
    h.sql.close();
  });
});
