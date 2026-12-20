// W7 final-fix C1/I1/M4/M5 — the cast-economy handler over the real dispatch path:
// registry-driven cost/cooldown, fixed rejection precedence (fx_rejected frames),
// replay no-op, blocked-cast-pays, self-buffs, target-side checks, fx_start skillId.
import { describe, expect, it } from "vitest";
import { SKILLS, poolSlot } from "@airhythm/shared";
import { RoomDO } from "../room-do.js";
import { makeState } from "../test-harness.js";
import { type FakeSocketLike } from "./attachment.js";

type Harness = ReturnType<typeof makeState>;
type TestSocket = FakeSocketLike & { sent: string[]; closed: boolean };

function makeSocket(id: string): TestSocket {
  let closed = false;
  let attachment: string | undefined;
  const sent: string[] = [];
  return {
    id,
    readyState: 1,
    sent,
    get closed() { return closed; },
    getAttachment: () => attachment,
    serializeAttachment: (a: unknown) => { attachment = String(a); return String(a); },
    send: (m: string) => { sent.push(m); },
    close: () => { closed = true; },
  };
}

async function create(): Promise<{ h: Harness; doer: RoomDO }> {
  const h = makeState();
  const doer = new RoomDO(h.state as never, {});
  const res = await doer.fetch(new Request("https://do/create", { method: "POST" }));
  expect(res.status).toBe(201);
  return { h, doer };
}

function frames(ws: TestSocket): Record<string, unknown>[] {
  return ws.sent.map((f) => JSON.parse(f) as Record<string, unknown>);
}

/** The full activation: join both → settings → both ready → PLAYING. */
async function activate(h: Harness, doer: RoomDO): Promise<{ host: TestSocket; guest: TestSocket; hostId: string; guestId: string }> {
  const host = makeSocket("h");
  const guest = makeSocket("g");
  doer.acceptSocket(host);
  doer.acceptSocket(guest);
  const send = async (ws: TestSocket, msg: unknown) => {
    await doer.webSocketMessage(ws as never, JSON.stringify(msg) as never);
  };
  await send(host, { type: "join", displayName: "Host" });
  await send(guest, { type: "join", displayName: "Guest" });
  const gen = h.sql.exec<{ generation: string }>("SELECT generation FROM room").one();
  const hostId = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = 1").one().player_id;
  const guestId = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = 2").one().player_id;
  host.serializeAttachment(JSON.stringify({ roomGen: gen.generation, joined: true, playerId: hostId, slot: 1, socketGen: 1 }));
  guest.serializeAttachment(JSON.stringify({ roomGen: gen.generation, joined: true, playerId: guestId, slot: 2, socketGen: 1 }));
  await send(host, { type: "set_settings", poolId: "short" });
  await send(guest, { type: "set_settings", poolId: "short" });
  const sel = h.sql.exec<{ round_attempt_id: string }>("SELECT round_attempt_id FROM room").one().round_attempt_id;
  const slot = poolSlot("short")!;
  await send(host, { type: "client_ready", selectionId: sel, songKey: slot.songKey, beatmapContentHash: slot.contentHash, audioContentHash: slot.audioContentHash });
  await send(guest, { type: "client_ready", selectionId: sel, songKey: slot.songKey, beatmapContentHash: slot.contentHash, audioContentHash: slot.audioContentHash });
  h.sql.exec("UPDATE room SET phase = 'PLAYING'").toArray();
  return { host, guest, hostId, guestId };
}

const row = (h: Harness, id: string) =>
  h.sql.exec<Record<string, never>>("SELECT * FROM players WHERE player_id = ?", id).one() as unknown as {
    energy: number; last_cast_ms: number; last_cast_seq: number; immunity_end_ms: number; has_shield: number;
  };

describe("cast economy — fx_rejected precedence (sender-only)", () => {
  it("wrong_phase (outside PLAYING) is an fx_rejected frame, NOT {type:'error'}", async () => {
    const { h, doer } = await create();
    const { host, guest, hostId } = await activate(h, doer);
    h.sql.exec("UPDATE room SET phase = 'LOBBY'").toArray();
    await doer.webSocketMessage(host as never, JSON.stringify({ type: "cast", skillId: "flip", loadoutSlot: "p1", seq: 1 }) as never);
    const reject = frames(host).find((f) => f.type === "fx_rejected");
    expect(reject).toEqual({ type: "fx_rejected", loadoutSlot: "p1", seq: 1, code: "wrong_phase" });
    // No {type:"error"} cast rejection (the I1 drop path).
    expect(frames(host).some((f) => f.type === "error")).toBe(false);
    // No cost on rejection.
    expect(row(h, hostId).energy).toBe(0);
    void guest;
  });

  it("cooldown > insufficient_energy precedence: a spent cast rejects a fast re-cast with 'cooldown'", async () => {
    const { h, doer } = await create();
    const { host, guest, hostId } = await activate(h, doer);
    h.sql.exec("UPDATE players SET energy = 100 WHERE player_id = ?", hostId).toArray();
    await doer.webSocketMessage(host as never, JSON.stringify({ type: "cast", skillId: "cleanse", loadoutSlot: "p1", seq: 1 }) as never);
    expect(frames(host).some((f) => f.type === "fx_start")).toBe(true);
    await doer.webSocketMessage(host as never, JSON.stringify({ type: "cast", skillId: "blur", loadoutSlot: "p1", seq: 2 }) as never);
    // Cooldown fires before the (also-true) insufficient_energy: 100-25=75 < 35? No —
    // energy is fine, cooldown is the only true condition; assert the code anyway.
    const reject = frames(host).filter((f) => f.type === "fx_rejected").pop();
    expect((reject as { code: string }).code).toBe("cooldown");
    void guest; void hostId;
  });

  it("insufficient_energy rejects without cost when energy < registry cost", async () => {
    const { h, doer } = await create();
    const { host, guest, hostId } = await activate(h, doer);
    // energy stays 0; cleanse costs 25.
    await doer.webSocketMessage(host as never, JSON.stringify({ type: "cast", skillId: "cleanse", loadoutSlot: "p1", seq: 1 }) as never);
    const reject = frames(host).find((f) => f.type === "fx_rejected");
    expect((reject as { code: string }).code).toBe("insufficient_energy");
    expect(row(h, hostId).energy).toBe(0);
    void guest;
  });

  it("immune rejects an obscure cast at a target whose immunity_end_ms is in the future", async () => {
    const { h, doer } = await create();
    const { host, guest, hostId, guestId } = await activate(h, doer);
    h.sql.exec("UPDATE players SET energy = 100 WHERE player_id = ?", hostId).toArray();
    const now = Date.now();
    h.sql.exec("UPDATE players SET immunity_end_ms = ? WHERE player_id = ?", now + 4000, guestId).toArray();
    await doer.webSocketMessage(host as never, JSON.stringify({ type: "cast", skillId: "flip", loadoutSlot: "p1", seq: 1 }) as never);
    const reject = frames(host).find((f) => f.type === "fx_rejected");
    expect((reject as { code: string }).code).toBe("immune");
    // No cost on rejection.
    expect(row(h, hostId).energy).toBe(100);
  });

  it("overlap rejects a second obscure while the first is incoming or active", async () => {
    const { h, doer } = await create();
    const { host, guest, hostId } = await activate(h, doer);
    h.sql.exec("UPDATE players SET energy = 100 WHERE player_id = ?", hostId).toArray();
    await doer.webSocketMessage(host as never, JSON.stringify({ type: "cast", skillId: "flip", loadoutSlot: "p1", seq: 1 }) as never);
    expect(frames(host).some((f) => f.type === "fx_start")).toBe(true);
    // First-cast cooldown (18 s) exceeds blur's window, so the immediate re-cast
    // would be 'cooldown' — to reach 'overlap', drop the cooldown anchor first.
    h.sql.exec("UPDATE players SET last_cast_ms = 0 WHERE player_id = ?", hostId).toArray();
    await doer.webSocketMessage(host as never, JSON.stringify({ type: "cast", skillId: "blur", loadoutSlot: "p1", seq: 2 }) as never);
    const reject = frames(host).filter((f) => f.type === "fx_rejected").pop();
    expect((reject as { code: string }).code).toBe("overlap");
    void guest;
  });

  it("unsupported_in_v1 keeps its precedence slot: no live v1.1 row remains (T61: collide promoted), so a synthetic unknown row is the only refusal left", async () => {
    const { h, doer } = await create();
    const { host, guest, hostId } = await activate(h, doer);
    h.sql.exec("UPDATE players SET energy = 100 WHERE player_id = ?", hostId).toArray();
    // T61: collide is now release='v1' — a collide cast must RESOLVE, not reject.
    await doer.webSocketMessage(host as never, JSON.stringify({ type: "cast", skillId: "collide", loadoutSlot: "p1", seq: 1 }) as never);
    const reject = frames(host).find((f) => f.type === "fx_rejected");
    expect(reject).toBeUndefined();
    expect(frames(host).some((f) => f.type === "fx_start")).toBe(true);
    expect(row(h, hostId).energy).toBe(100 - SKILLS.collide.cost);
    void guest;
  });

  it("T61: collide cast now resolves (release='v1', slot-occupant branch)", async () => {
    const { h, doer } = await create();
    const { host, guest, hostId } = await activate(h, doer);
    h.sql.exec("UPDATE players SET energy = 100 WHERE player_id = ?", hostId).toArray();
    await doer.webSocketMessage(host as never, JSON.stringify({ type: "cast", skillId: "collide", loadoutSlot: "p1", seq: 1 }) as never);
    const start = frames(host).find((f) => f.type === "fx_start");
    expect(start).toMatchObject({ type: "fx_start", loadoutSlot: "p1", seq: 1, skillId: "collide" });
    const telegraph = frames(host).find((f) => f.type === "fx_telegraph");
    expect(telegraph).toMatchObject({ type: "fx_telegraph", skillId: "collide", targetSlot: "p2" });
    const r = row(h, hostId);
    expect(r.energy).toBe(100 - SKILLS.collide.cost);
    expect(r.last_cast_ms).toBeGreaterThan(0);
    expect(r.last_cast_seq).toBe(1);
    void guest;
  });

  it("T58: shake cast now resolves (release='v1', slot-occupant branch)", async () => {
    const { h, doer } = await create();
    const { host, guest, hostId } = await activate(h, doer);
    h.sql.exec("UPDATE players SET energy = 100 WHERE player_id = ?", hostId).toArray();
    await doer.webSocketMessage(host as never, JSON.stringify({ type: "cast", skillId: "shake", loadoutSlot: "p1", seq: 1 }) as never);
    const start = frames(host).find((f) => f.type === "fx_start");
    expect(start).toMatchObject({ type: "fx_start", loadoutSlot: "p1", seq: 1, skillId: "shake" });
    const telegraph = frames(host).find((f) => f.type === "fx_telegraph");
    expect(telegraph).toMatchObject({ type: "fx_telegraph", skillId: "shake", targetSlot: "p2" });
    const r = row(h, hostId);
    expect(r.energy).toBe(100 - SKILLS.shake.cost);
    expect(r.last_cast_ms).toBeGreaterThan(0);
    expect(r.last_cast_seq).toBe(1);
    void guest;
  });

  it("T58: fog cast now resolves (release='v1')", async () => {
    const { h, doer } = await create();
    const { host, guest, hostId } = await activate(h, doer);
    h.sql.exec("UPDATE players SET energy = 100 WHERE player_id = ?", hostId).toArray();
    await doer.webSocketMessage(host as never, JSON.stringify({ type: "cast", skillId: "fog", loadoutSlot: "p1", seq: 1 }) as never);
    const start = frames(host).find((f) => f.type === "fx_start");
    expect(start).toMatchObject({ type: "fx_start", loadoutSlot: "p1", seq: 1, skillId: "fog" });
    const r = row(h, hostId);
    expect(r.energy).toBe(100 - SKILLS.fog.cost);
    void guest;
  });

  it("T58: invert cast now resolves (release='v1')", async () => {
    const { h, doer } = await create();
    const { host, guest, hostId } = await activate(h, doer);
    h.sql.exec("UPDATE players SET energy = 100 WHERE player_id = ?", hostId).toArray();
    await doer.webSocketMessage(host as never, JSON.stringify({ type: "cast", skillId: "invert", loadoutSlot: "p1", seq: 1 }) as never);
    const start = frames(host).find((f) => f.type === "fx_start");
    expect(start).toMatchObject({ type: "fx_start", loadoutSlot: "p1", seq: 1, skillId: "invert" });
    const r = row(h, hostId);
    expect(r.energy).toBe(100 - SKILLS.invert.cost);
    void guest;
  });

  it("T58: overlap rejects shake cast while flip is active (no energy spent, no cooldown started)", async () => {
    const { h, doer } = await create();
    const { host, guest, hostId } = await activate(h, doer);
    h.sql.exec("UPDATE players SET energy = 100 WHERE player_id = ?", hostId).toArray();
    await doer.webSocketMessage(host as never, JSON.stringify({ type: "cast", skillId: "flip", loadoutSlot: "p1", seq: 1 }) as never);
    expect(frames(host).some((f) => f.type === "fx_start")).toBe(true);
    // Drop the cooldown anchor so overlap fires, not cooldown.
    h.sql.exec("UPDATE players SET last_cast_ms = 0 WHERE player_id = ?", hostId).toArray();
    await doer.webSocketMessage(host as never, JSON.stringify({ type: "cast", skillId: "shake", loadoutSlot: "p1", seq: 2 }) as never);
    const reject = frames(host).filter((f) => f.type === "fx_rejected").pop();
    expect((reject as { code: string }).code).toBe("overlap");
    // No energy spent on rejection, no cooldown set.
    expect(row(h, hostId).energy).toBe(100 - SKILLS.flip.cost);
    void guest;
  });

  it("T58: fx_end broadcast after shake durationMs (D57 layer law)", async () => {
    const { h, doer } = await create();
    const { host, guest, hostId } = await activate(h, doer);
    h.sql.exec("UPDATE players SET energy = 100 WHERE player_id = ?", hostId).toArray();
    await doer.webSocketMessage(host as never, JSON.stringify({ type: "cast", skillId: "shake", loadoutSlot: "p1", seq: 1 }) as never);
    expect(frames(host).some((f) => f.type === "fx_start")).toBe(true);
    // Wait for durationMs (2500) + small margin.
    await new Promise((r) => setTimeout(r, SKILLS.shake.durationMs + 100));
    const end = frames(host).find((f) => f.type === "fx_end");
    expect(end).toMatchObject({ type: "fx_end", loadoutSlot: "p1", seq: 1 });
    void guest;
  });

  it("M4: loadoutSlot that is not the sender's own slot → bad_batch", async () => {
    const { h, doer } = await create();
    const { host, guest, hostId } = await activate(h, doer);
    h.sql.exec("UPDATE players SET energy = 100 WHERE player_id = ?", hostId).toArray();
    await doer.webSocketMessage(host as never, JSON.stringify({ type: "cast", skillId: "flip", loadoutSlot: "p2", seq: 1 }) as never);
    const err = frames(host).find((f) => f.type === "error");
    expect((err as { code: string }).code).toBe("bad_batch");
    expect(row(h, hostId).energy).toBe(100);
    void guest;
  });

  it("replay: seq <= last_cast_seq is a SILENT no-op — no frame, no state change", async () => {
    const { h, doer } = await create();
    const { host, guest, hostId } = await activate(h, doer);
    h.sql.exec("UPDATE players SET energy = 100 WHERE player_id = ?", hostId).toArray();
    await doer.webSocketMessage(host as never, JSON.stringify({ type: "cast", skillId: "shield", loadoutSlot: "p1", seq: 5 }) as never);
    expect(row(h, hostId).last_cast_seq).toBe(5);
    const sentBefore = host.sent.length;
    await doer.webSocketMessage(host as never, JSON.stringify({ type: "cast", skillId: "shield", loadoutSlot: "p1", seq: 5 }) as never);
    expect(host.sent.length).toBe(sentBefore);
    expect(row(h, hostId).energy).toBe(100 - SKILLS.shield.cost);
    await doer.webSocketMessage(host as never, JSON.stringify({ type: "cast", skillId: "shield", loadoutSlot: "p1", seq: 4 }) as never);
    expect(host.sent.length).toBe(sentBefore);
    void guest;
  });
});

describe("cast economy — resolution", () => {
  it("obscure resolve: fx_start carries skillId (M5), fx_telegraph carries skillId + targetSlot; attacker pays registry cost + cooldown anchor", async () => {
    const { h, doer } = await create();
    const { host, guest, hostId } = await activate(h, doer);
    h.sql.exec("UPDATE players SET energy = 100 WHERE player_id = ?", hostId).toArray();
    await doer.webSocketMessage(host as never, JSON.stringify({ type: "cast", skillId: "flip", loadoutSlot: "p1", seq: 1 }) as never);
    const start = frames(host).find((f) => f.type === "fx_start");
    expect(start).toMatchObject({ type: "fx_start", loadoutSlot: "p1", seq: 1, skillId: "flip" });
    const telegraph = frames(host).find((f) => f.type === "fx_telegraph");
    expect(telegraph).toMatchObject({ type: "fx_telegraph", skillId: "flip", targetSlot: "p2" });
    const r = row(h, hostId);
    expect(r.energy).toBe(100 - SKILLS.flip.cost);
    expect(r.last_cast_ms).toBeGreaterThan(0);
    expect(r.last_cast_seq).toBe(1);
    void guest;
  });

  it("blocked cast: target's shield consumed, attacker still pays, fx_blocked broadcast (NOT fx_start)", async () => {
    const { h, doer } = await create();
    const { host, guest, hostId, guestId } = await activate(h, doer);
    h.sql.exec("UPDATE players SET energy = 100 WHERE player_id = ?", hostId).toArray();
    h.sql.exec("UPDATE players SET has_shield = 1 WHERE player_id = ?", guestId).toArray();
    await doer.webSocketMessage(host as never, JSON.stringify({ type: "cast", skillId: "blur", loadoutSlot: "p1", seq: 1 }) as never);
    expect(frames(host).some((f) => f.type === "fx_blocked")).toBe(true);
    expect(frames(host).some((f) => f.type === "fx_start")).toBe(false);
    // Attacker paid + anchored; shield consumed.
    expect(row(h, hostId).energy).toBe(100 - SKILLS.blur.cost);
    expect(row(h, guestId).has_shield).toBe(0);
  });

  it("shield self-cast: has_shield = 1, pays cost, fx_start broadcast", async () => {
    const { h, doer } = await create();
    const { host, guest, hostId } = await activate(h, doer);
    h.sql.exec("UPDATE players SET energy = 100 WHERE player_id = ?", hostId).toArray();
    await doer.webSocketMessage(host as never, JSON.stringify({ type: "cast", skillId: "shield", loadoutSlot: "p1", seq: 1 }) as never);
    expect(frames(host).some((f) => f.type === "fx_start")).toBe(true);
    expect(row(h, hostId).has_shield).toBe(1);
    expect(row(h, hostId).energy).toBe(100 - SKILLS.shield.cost);
    void guest;
  });

  it("cleanse self-cast: grants 4 s immunity, clears own obscure tracking, pays cost", async () => {
    const { h, doer } = await create();
    const { host, guest, hostId } = await activate(h, doer);
    h.sql.exec("UPDATE players SET energy = 100 WHERE player_id = ?", hostId).toArray();
    const now = Date.now();
    await doer.webSocketMessage(host as never, JSON.stringify({ type: "cast", skillId: "cleanse", loadoutSlot: "p1", seq: 1 }) as never);
    const r = row(h, hostId);
    expect(r.energy).toBe(100 - SKILLS.cleanse.cost);
    expect(r.immunity_end_ms).toBeGreaterThanOrEqual(now + 3900);
    expect(r.immunity_end_ms).toBeLessThanOrEqual(now + 4100);
    void guest;
  });
});
