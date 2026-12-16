// W6 T15 / W7 final-fix I6 — the J4 reconnect race: player disconnects + reconnects
// during a skill cast, and retains correct state (deducted energy, cooldown anchor,
// replay guard). The cast economy exercised here is the REAL handler path: a real
// `cast` frame from player 1, energy asserted to drop by exactly the registry cost,
// then disconnect + reconnect and the deducted state persists.
import { describe, expect, it } from "vitest";
import { poolSlot, SKILLS, type SkillId } from "@airhythm/shared";
import { RoomDO } from "../room-do.js";
import { makeState } from "../test-harness.js";
import { type FakeSocketLike } from "./attachment.js";

type Harness = ReturnType<typeof makeState>;
// Same socket-fake convention as the sibling suites: the full platform socket
// surface + capture fields. (The old inline alias lacked id/serializeAttachment/
// getAttachment that makeSocket() always built, so the object literal rejected.)
type TestSocket = FakeSocketLike & { sent: string[]; closed: boolean };

function makeSocket(): TestSocket {
  let closed = false;
  let attachment: string | undefined;
  const sent: string[] = [];
  return {
    id: "s",
    readyState: 1 /* OPEN */,
    sent,
    get closed() {
      return closed;
    },
    getAttachment: () => attachment,
    serializeAttachment: (a: unknown) => {
      attachment = String(a);
      return String(a);
    },
    send: (m: string) => {
      sent.push(m);
    },
    close: (code?: number, reason?: string) => {
      closed = true;
      void code;
      void reason;
    },
  };
}

async function create(): Promise<{ h: Harness; doer: RoomDO }> {
  const h = makeState();
  const doer = new RoomDO(h.state as never, {});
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

function selfFrame(ws: TestSocket): Record<string, unknown> {
  const f = frames(ws).find((m) => m.type === "state_self");
  expect(f).toBeDefined();
  return f!;
}

interface CastRound {
  host: TestSocket;
  guest: TestSocket;
  sel: string;
  hostId: string;
  guestId: string;
}

/** Join both, activate the round in PLAYING, charge the host's energy above the
 *  cast cost — ready to send a REAL cast frame. No cast has been sent yet. */
async function setupCastRound(
  h: Harness,
  doer: RoomDO,
  skillId: SkillId,
): Promise<CastRound> {
  const host = openSocket(h, doer);
  const guest = openSocket(h, doer);
  await send(doer, host, { type: "join", displayName: "Host" });
  await send(doer, guest, { type: "join", displayName: "Guest" });

  const gen = h.sql.exec<{ generation: string }>("SELECT generation FROM room").one();
  const hostId = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = 1").one().player_id;
  const guestId = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = 2").one().player_id;
  host.serializeAttachment(
    JSON.stringify({ roomGen: gen.generation, joined: true, playerId: hostId, slot: 1, socketGen: 1 }),
  );
  guest.serializeAttachment(
    JSON.stringify({ roomGen: gen.generation, joined: true, playerId: guestId, slot: 2, socketGen: 1 }),
  );
  await send(doer, host, { type: "set_settings", poolId: "short" });
  await send(doer, guest, { type: "set_settings", poolId: "short" });

  const sel = h.sql.exec<{ round_attempt_id: string }>("SELECT round_attempt_id FROM room").one().round_attempt_id;
  const slot = poolSlot("short")!;

  // Both ready first (the second client_ready ACTIVATES the round — the same
  // order the judge suites use), THEN force PLAYING.
  await send(doer, host, {
    type: "client_ready",
    selectionId: sel,
    songKey: slot.songKey,
    beatmapContentHash: slot.contentHash,
    audioContentHash: slot.audioContentHash,
  });
  await send(doer, guest, {
    type: "client_ready",
    selectionId: sel,
    songKey: slot.songKey,
    beatmapContentHash: slot.contentHash,
    audioContentHash: slot.audioContentHash,
  });
  h.sql.exec("UPDATE room SET phase = 'PLAYING'").toArray();

  // Charge the host's energy above any registry cost (skills start at 0; a cast
  // needs SKILLS[skillId].cost of the 0–100 range).
  h.sql
    .exec("UPDATE players SET energy = ? WHERE player_id = ?", 100, hostId)
    .toArray();

  void skillId; // the caller reads SKILLS[skillId] itself for the cost assertion
  return { host, guest, sel, hostId, guestId };
}

function playerRow(h: Harness, playerId: string): {
  connected: number;
  energy: number;
  last_cast_ms: number;
  last_cast_seq: number;
  pending_forfeit: number;
} {
  return h.sql
    .exec<{
      connected: number;
      energy: number;
      last_cast_ms: number;
      last_cast_seq: number;
      pending_forfeit: number;
    }>(
      "SELECT connected, energy, last_cast_ms, last_cast_seq, pending_forfeit FROM players WHERE player_id = ?",
      playerId,
    )
    .one();
}

describe("reconnect — J4 reconnect race (skill cast state preservation)", () => {
  it("cast deducts exactly the registry cost; disconnect + reconnect preserves the deducted energy, cooldown anchor, and replay guard", async () => {
    const { h, doer } = await create();
    const s = await setupCastRound(h, doer, "flip");
    const cost = SKILLS.flip.cost; // 45

    // Real cast from the host (player 1, slot p1).
    await send(doer, s.host, { type: "cast", skillId: "flip", loadoutSlot: "p1", seq: 1 });

    const before = playerRow(h, s.hostId);
    expect(before.energy).toBe(100 - cost); // EXACTLY the registry cost, not flat 20
    expect(before.last_cast_ms).toBeGreaterThan(0); // cooldown anchor set
    expect(before.last_cast_seq).toBe(1); // replay guard advanced
    expect(before.connected).toBe(1);

    // Host disconnects mid-cast.
    doer.webSocketClose(s.host as never);
    await new Promise((r) => setTimeout(r, 0));

    // Reconnect with the same resume token.
    const token = (selfFrame(s.host) as { resumeToken: string }).resumeToken;
    const again = openSocket(h, doer);
    await send(doer, again, { type: "join", displayName: "Host", resumeToken: token });

    const after = playerRow(h, s.hostId);
    // Player reconnected.
    expect(after.connected).toBe(1);
    // The DEDUCTED energy survived (not refunded, not re-deducted).
    expect(after.energy).toBe(100 - cost);
    // Cooldown anchor + replay seq persisted.
    expect(after.last_cast_ms).toBe(before.last_cast_ms);
    expect(after.last_cast_seq).toBe(1);
    // pending_forfeit cleared (reconnect inside the 30 s window cancels it).
    expect(after.pending_forfeit).toBe(0);

    h.sql.close();
  });

  it("a re-sent cast seq after reconnect is a silent no-op (no double deduction, no frame)", async () => {
    const { h, doer } = await create();
    const s = await setupCastRound(h, doer, "blur");
    const cost = SKILLS.blur.cost; // 35

    await send(doer, s.host, { type: "cast", skillId: "blur", loadoutSlot: "p1", seq: 1 });
    const afterCast = playerRow(h, s.hostId);
    expect(afterCast.energy).toBe(100 - cost);

    // Disconnect + reconnect, then REPLAY the same cast frame.
    doer.webSocketClose(s.host as never);
    await new Promise((r) => setTimeout(r, 0));
    const token = (selfFrame(s.host) as { resumeToken: string }).resumeToken;
    const again = openSocket(h, doer);
    await send(doer, again, { type: "join", displayName: "Host", resumeToken: token });
    const sentBefore = again.sent.length;
    await send(doer, again, { type: "cast", skillId: "blur", loadoutSlot: "p1", seq: 1 });

    // Atomic no-op: no deduction, no reply frame at all.
    expect(playerRow(h, s.hostId).energy).toBe(100 - cost);
    expect(again.sent.length).toBe(sentBefore);

    h.sql.close();
  });
});
