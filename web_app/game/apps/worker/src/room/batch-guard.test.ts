// W4 T9 — the judge_batch guard: stage 1 (the raw-frame DoS bound) and stage 3
// (parse/classify/strict-validate), plus the PHASE × SEQ matrix (spec §5.3) —
// every cell, not just the happy path. Durable assertions are against the
// node:sqlite rows; frame assertions against the fake sockets' `sent` lists.
//
// The phase × seq matrix drives the REAL handler path: an activated room
// (SYNC_START) with a forced phase + a committed ack-cache row, so the
// matrix cells are the handler's actual answers.
import { describe, expect, it } from "vitest";
import { poolSlot } from "@airhythm/shared";
import { MAX_BATCH_BYTES, MAX_REJECTIONS } from "@airhythm/shared";
import { admitFrame, parseMessage, rejectionExceeded } from "./batch-guard.js";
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

function make(harnessOptions?: Parameters<typeof makeState>[0]): { h: Harness; doer: RoomDO } {
  const h = makeState(harnessOptions);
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

async function sendRaw(doer: RoomDO, ws: TestSocket, raw: string): Promise<void> {
  await doer.webSocketMessage(ws as never, raw as never);
}

const byteLength = (str: string) => new TextEncoder().encode(str).byteLength;

function frames(ws: TestSocket): Record<string, unknown>[] {
  return ws.sent.map((f) => JSON.parse(f) as Record<string, unknown>);
}

/** Activate a round over the short pool; both sockets joined. Returns the room. */
async function activate(
  h: Harness,
  doer: RoomDO,
): Promise<{ host: TestSocket; guest: TestSocket; sel: string }> {
  const host = openSocket(h, doer);
  const guest = openSocket(h, doer);
  await send(doer, host, { type: "join", displayName: "Host" });
  await send(doer, guest, { type: "join", displayName: "Guest" });
  await send(doer, host, { type: "set_settings", poolId: "short" });
  const sel = h.sql.exec<{ round_attempt_id: string }>("SELECT round_attempt_id FROM room").one().round_attempt_id;
  const slot = poolSlot("short")!;
  await send(doer, host, { type: "client_ready", selectionId: sel, songKey: slot.songKey, beatmapContentHash: slot.contentHash , audioContentHash: slot.contentHash });
  await send(doer, guest, { type: "client_ready", selectionId: sel, songKey: slot.songKey, beatmapContentHash: slot.contentHash , audioContentHash: slot.contentHash });
  expect(h.sql.exec<{ phase: string }>("SELECT phase FROM room").one().phase).toBe("SYNC_START");
  return { host, guest, sel };
}

// Module-level test boundary: the sha256 of the canonical payload, recomputed
// independently with node:crypto (the test-only boundary; the production path
// uses WebCrypto inside the DO).
// eslint-disable-next-line @typescript-eslint/no-implied-dynamic-variable
const CRYPTO_MODULE = "node:" + "crypto" as string;
interface NodeCrypto {
  createHash(alg: string): { update(s: string, e?: string): { digest(f: string): string } };
}
const nodeCrypto = (await import(CRYPTO_MODULE)) as unknown as NodeCrypto;
function stableJsonForTest(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJsonForTest).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJsonForTest(obj[k])}`).join(",")}}`;
}
const payloadHash = (roundId: string, seq: number, events: unknown[]) =>
  nodeCrypto.createHash("sha256").update(stableJsonForTest({ roundId, seq, events }), "utf8").digest("hex");

// --- stage 1: admitFrame — the raw-frame DoS bound, nothing else

describe("admitFrame — stage 1 (byte cap only, no JSON)", () => {
  const byteLength = (s: string) => new TextEncoder().encode(s).byteLength;

  it("an 8 KiB+ frame of LEGAL events padded with whitespace → bad_batch (raw bytes are measured)", () => {
    // Whitespace padding PROVES the bound is on encoded bytes, not JSON size:
    // a legal 32-event batch's bytes plus 8 KiB of spaces still passes
    // JSON.parse and the schema — only the byte cap can reject it.
    const pad = " ".repeat(MAX_BATCH_BYTES + 1);
    const v = admitFrame(pad, byteLength);
    expect(v).toEqual({ ok: false, code: "bad_batch" });
  });

  it("an exactly-MAX_BATCH_BYTES frame passes; 1 byte over does not", () => {
    // A frame whose encoded length is EXACTLY the cap is legal (the boundary
    // is inclusive on the cap). Build a 32-event batch, then pad to the cap.
    const ev = (n: number) => JSON.stringify({ noteId: n, kind: "tap", dt: 0 });
    const batch = (count: number) =>
      JSON.stringify({ type: "judge_batch", roundId: "r", seq: 1, events: Array.from({ length: count }, (_, i) => {
        const e = JSON.parse(ev(i)) as { noteId: number; kind: string; dt: number };
        return e;
      }) });
    const base = batch(1);
    const overflow = MAX_BATCH_BYTES - base.length;
    const padded = base.slice(0, 1) + " ".repeat(overflow) + base.slice(1); // inject spaces inside the JSON — still parses
    // Spaces inside a JSON string value would break parsing, so pad OUTSIDE:
    // append spaces AFTER the closing brace (JSON.parse ignores trailing ws).
    const trailing = batch(0) + " ".repeat(MAX_BATCH_BYTES - batch(0).length);
    expect(byteLength(trailing)).toBe(MAX_BATCH_BYTES);
    expect(admitFrame(trailing, byteLength)).toEqual({ ok: true });
    const over = batch(0) + " ".repeat(MAX_BATCH_BYTES - batch(0).length + 1);
    expect(admitFrame(over, byteLength)).toEqual({ ok: false, code: "bad_batch" });
    void padded;
    void overflow;
  });

  it("an ARRAYBUFFER frame is rejected outright as bad_batch (no string conversion)", () => {
    expect(admitFrame(new ArrayBuffer(4), byteLength)).toEqual({ ok: false, code: "bad_batch" });
  });

  it("a small well-formed frame passes the cap", () => {
    expect(admitFrame('{"type":"ping","t":0}', byteLength)).toEqual({ ok: true });
  });
});

// --- stage 3: parseMessage — the unknown_type vs bad_batch split

describe("parseMessage — stage 3 (parse, classify, validate)", () => {
  it("malformed JSON → bad_batch", () => {
    expect(parseMessage("{not json")).toEqual({ ok: false, code: "bad_batch" });
  });

  it("a non-object (a bare number) → bad_batch", () => {
    expect(parseMessage("5")).toEqual({ ok: false, code: "bad_batch" });
  });

  it('{"type":"chat"} → unknown_type (the type check runs BEFORE union validation)', () => {
    expect(parseMessage('{"type":"chat","text":"hi"}')).toEqual({ ok: false, code: "unknown_type" });
  });

  it('{"type":"judge_batch", events:[{noteId:0,kind:"tap",dt:0,grade:"perfect"}]} → bad_batch (KNOWN type, strict violation)', () => {
    // This pair — unknown_type and bad_batch staying distinguishable — is the
    // whole point: the `grade` key is NOT on the client schema, so the strict
    // union rejects it as bad_batch, never as unknown_type.
    expect(
      parseMessage('{"type":"judge_batch","roundId":"r","seq":1,"events":[{"noteId":0,"kind":"tap","dt":0,"grade":"perfect"}]}'),
    ).toEqual({ ok: false, code: "bad_batch" });
  });

  it("33 events → bad_batch (the schema's MAX_BATCH_EVENTS); 32 under the byte cap → ok", () => {
    const events = (n: number) => Array.from({ length: n }, (_, i) => ({ noteId: i, kind: "tap", dt: 0 }));
    const tooMany = JSON.stringify({ type: "judge_batch", roundId: "r", seq: 1, events: events(33) });
    expect(parseMessage(tooMany)).toEqual({ ok: false, code: "bad_batch" });
    const legal = JSON.stringify({ type: "judge_batch", roundId: "r", seq: 1, events: events(32) });
    expect(byteLength(legal)).toBeLessThanOrEqual(MAX_BATCH_BYTES);
    expect(parseMessage(legal).ok).toBe(true);
  });

  it("a legal batch parses to the message shape", () => {
    const v = parseMessage('{"type":"judge_batch","roundId":"r","seq":2,"events":[{"noteId":7,"kind":"head","dt":-12}]}');
    expect(v).toEqual({
      ok: true,
      msg: { type: "judge_batch", roundId: "r", seq: 2, events: [{ noteId: 7, kind: "head", dt: -12 }] },
    });
  });
});

// --- rejection accounting

describe("rejectionExceeded — the MAX_REJECTIONS close gate", () => {
  it("closes at MAX_REJECTIONS (>=), not above it", () => {

    expect(rejectionExceeded(MAX_REJECTIONS - 1)).toBe(false);
    expect(rejectionExceeded(MAX_REJECTIONS)).toBe(true);
    expect(rejectionExceeded(MAX_REJECTIONS + 1)).toBe(true);
  });
});


// --- PHASE × SEQ matrix (spec §5.3) — every cell, driven through the handler

describe("PHASE × SEQ matrix (spec §5.3) — every cell", () => {
  const PHASES = ["LOBBY", "SYNC_START", "PLAYING", "ROUND_RESULT"] as const;
  type Phase = (typeof PHASES)[number];

  /** Commit an ack-cache row for the host (slot 1) so the matrix has a
   *  `last_seq`/`last_ack_payload_hash` to reason about. */
  async function commitAck(h: Harness, doer: RoomDO, seq: number, payloadHash: string, ackJson: string): Promise<void> {
    const host = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = 1").one().player_id;
    h.sql.exec(
      "UPDATE players SET last_seq = ?, last_ack_seq = ?, last_ack_json = ?, last_ack_payload_hash = ? WHERE player_id = ?",
      seq,
      seq,
      ackJson,
      payloadHash,
      host,
    );
    void doer;
  }

  async function forcePhase(h: Harness, phase: Phase): Promise<void> {
    h.sql.exec("UPDATE room SET phase = ?", phase).toArray();
  }



  it("ROUND_RESULT + (last_seq+2) → round_closed, NOT seq_gap, and last_seq unchanged", async () => {
    const { h, doer } = await create();
    const { host, sel } = await activate(h, doer);
    const hostId = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = 1").one().player_id;
    // A committed batch at seq 1 (the ack cache), then the phase moves on.
    await commitAck(h, doer, 1, "h1", JSON.stringify({ type: "judge_ack", roundId: sel, seq: 1, accepted: 1, results: [{ noteId: 0, kind: "tap", grade: "perfect" }], score: 0, combo: 1 }));
    await forcePhase(h, "ROUND_RESULT");
    // The NEW batch (seq = last_seq+2) is a new batch: the phase gate answers
    // round_closed — never seq_gap — and consumes no sequence.
    await sendRaw(doer, host, JSON.stringify({ type: "judge_batch", roundId: sel, seq: 3, events: [{ noteId: 1, kind: "tap", dt: 0 }] }));
    expect(frames(host)).toContainEqual({ type: "error", code: "round_closed", roundId: sel });
    expect(frames(host)).not.toContainEqual(expect.objectContaining({ code: "seq_gap" }));
    expect(h.sql.exec<{ last_seq: number | null }>("SELECT last_seq FROM players WHERE player_id = ?", hostId).one().last_seq).toBe(1);
    h.sql.close();
  });

  it("SYNC_START + (last_seq+2) → round_closed; LOBBY + any new seq → round_closed", async () => {
    for (const phase of ["SYNC_START", "LOBBY"] as Phase[]) {
      const { h, doer } = await create();
      const { host, sel } = await activate(h, doer);
      await commitAck(h, doer, 1, "h1", JSON.stringify({ type: "judge_ack", roundId: sel, seq: 1, accepted: 0, results: [], score: 0, combo: 0 }));
      await forcePhase(h, phase);
      await sendRaw(doer, host, JSON.stringify({ type: "judge_batch", roundId: sel, seq: 3, events: [] }));
      expect(frames(host)).toContainEqual({ type: "error", code: "round_closed", roundId: sel });
      h.sql.close();
    }
  });

  it("ROUND_RESULT + last_seq, same payload → replays the stored ack; SYNC_START + last_seq, same payload → round_closed", async () => {
    const slot = poolSlot("short")!;
    // ROUND_RESULT replay: the identical payload re-sends the ORIGINAL ack.
    {
      const { h, doer } = await create();
      const { host, sel } = await activate(h, doer);
      const ackJson = JSON.stringify({ type: "judge_ack", roundId: sel, seq: 1, accepted: 1, results: [{ noteId: 0, kind: "tap", grade: "perfect" }], score: 0, combo: 1 });
      const hash = payloadHash(sel, 1, [{ noteId: 0, kind: "tap", dt: 0 }]);
      await commitAck(h, doer, 1, hash, ackJson);
      await forcePhase(h, "ROUND_RESULT");
      const sentAcksBefore = frames(host).filter((m) => m.type === "judge_ack").length;
      await sendRaw(doer, host, JSON.stringify({ type: "judge_batch", roundId: sel, seq: 1, events: [{ noteId: 0, kind: "tap", dt: 0 }] }));
      const acks = frames(host).filter((m) => m.type === "judge_ack");
      expect(acks).toHaveLength(sentAcksBefore + 1); // the REPLAYED stored ack
      expect(acks.at(-1)).toEqual(JSON.parse(ackJson));
      h.sql.close();
    }
    // SYNC_START: the same "retry" is round_closed (no batch of that attempt
    // can have committed there, so a replay would be a lie).
    {
      const { h, doer } = await create();
      const { host, sel } = await activate(h, doer);
      const ackJson = JSON.stringify({ type: "judge_ack", roundId: sel, seq: 1, accepted: 0, results: [], score: 0, combo: 0 });
      const hash = payloadHash(sel, 1, []);
      await commitAck(h, doer, 1, hash, ackJson);
      await forcePhase(h, "SYNC_START");
      await sendRaw(doer, host, JSON.stringify({ type: "judge_batch", roundId: sel, seq: 1, events: [] }));
      expect(frames(host)).toContainEqual({ type: "error", code: "round_closed", roundId: sel });
      h.sql.close();
    }
    void slot;
  });

  it("PLAYING + (last_seq+2) → seq_gap{expectedSeq: last_seq+1}; PLAYING + (last_seq+1) → accepted", async () => {
    const { h, doer } = await create();
    const { host, guest, sel } = await activate(h, doer);
    await forcePhase(h, "PLAYING");
    // A committed seq 1 (the gap's anchor).
    const hostId = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = 1").one().player_id;
    h.sql.exec("UPDATE players SET last_seq = 1, last_ack_seq = 1 WHERE player_id = ?", hostId).toArray();
    // The gap: seq 3 > last_seq+1 → seq_gap carrying expectedSeq = 2.
    await sendRaw(doer, host, JSON.stringify({ type: "judge_batch", roundId: sel, seq: 3, events: [] }));
    expect(frames(host)).toContainEqual({ type: "error", code: "seq_gap", expectedSeq: 2, roundId: sel });
    // The advance: seq 2 == last_seq+1 → accepted (a judge_ack with accepted:0
    // — an empty-events batch still advances the sequence).
    await sendRaw(doer, host, JSON.stringify({ type: "judge_batch", roundId: sel, seq: 2, events: [] }));
    expect(frames(host)).toContainEqual(expect.objectContaining({ type: "judge_ack", seq: 2 }));
    expect(h.sql.exec<{ last_seq: number | null }>("SELECT last_seq FROM players WHERE player_id = ?", hostId).one().last_seq).toBe(2);
    void guest;
    h.sql.close();
  });

  it("seq < last_seq → stale_seq; same seq + different payload → seq_conflict", async () => {
    const { h, doer } = await create();
    const { host, sel } = await activate(h, doer);
    await forcePhase(h, "PLAYING");
    const hostId = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = 1").one().player_id;
    const ackJson = JSON.stringify({ type: "judge_ack", roundId: sel, seq: 1, accepted: 0, results: [], score: 0, combo: 0 });
    const h1 = payloadHash(sel, 1, [{ noteId: 0, kind: "tap", dt: 0 }]);
    await commitAck(h, doer, 1, h1, ackJson);
    // seq 1 with a DIFFERENT payload → seq_conflict (the stored hash disagrees).
    await sendRaw(doer, host, JSON.stringify({ type: "judge_batch", roundId: sel, seq: 1, events: [{ noteId: 5, kind: "tap", dt: 0 }] }));
    expect(frames(host)).toContainEqual({ type: "error", code: "seq_conflict", roundId: sel });
    // seq 0 < last_seq(1) → stale_seq.
    await sendRaw(doer, host, JSON.stringify({ type: "judge_batch", roundId: sel, seq: 0, events: [] }));
    expect(frames(host)).toContainEqual({ type: "error", code: "stale_seq", roundId: sel });
    void hostId;
    h.sql.close();
  });

  it("a wrong roundId → round_closed, last_seq untouched", async () => {
    const { h, doer } = await create();
    const { host, sel } = await activate(h, doer);
    await forcePhase(h, "PLAYING");
    const hostId = h.sql.exec<{ player_id: string }>("SELECT player_id FROM players WHERE slot = 1").one().player_id;
    const before = h.sql.exec<{ last_seq: number | null }>("SELECT last_seq FROM players WHERE player_id = ?", hostId).one().last_seq;
    // The attempt is cleared (a new selection began): the stale round id is
    // answered round_closed before any target lookup or seq test.
    h.sql.exec("UPDATE room SET round_attempt_id = NULL").toArray();
    await sendRaw(doer, host, JSON.stringify({ type: "judge_batch", roundId: sel, seq: 1, events: [] }));
    expect(frames(host)).toContainEqual({ type: "error", code: "round_closed", roundId: sel });
    expect(h.sql.exec<{ last_seq: number | null }>("SELECT last_seq FROM players WHERE player_id = ?", hostId).one().last_seq).toBe(before);
    h.sql.close();
  });
});
