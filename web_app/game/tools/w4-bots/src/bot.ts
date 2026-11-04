// W4 T16 §5.3 — headless two-player bot.
//
// Plays the `short` chart against the real local Worker/DO
// (`wrangler dev --port 8788`), driving the protocol wire directly with
// Node's built-in global WebSocket (undici) — zero external deps, zero rAF.
//
// Flow:
//   1. POST /room            → 201 {code}
//   2. WS  ws://host/room/<code>/ws  ×2 (A=p1, B=p2)
//   3. join + set_settings{short} (A only) → both client_ready
//   4. wait start_at frame → fire judge_batch head at startAtMs+3000,
//      tail at startAtMs+4000, both with dt=0
//   5. assert: A's judge_ack for note 7 carries head AND tail non-miss,
//      and B's socket received the matching opp_judge frames (FNF).
//
// Run:
//   node --experimental-strip-types tools/w4-bots/src/bot.ts [origin]
//   W4_BOT_ORIGIN=http://localhost:8788 (default)

// ---------------------------------------------------------------------------
// Socket wrapper
// ---------------------------------------------------------------------------

type Frame = Record<string, unknown> & { type: string };

const SHORT_SONG_KEY = "file:w4-short";
const SHORT_CONTENT_HASH =
  "3f562193b040e754d99358ab5d6e442e6ac30895bfd66399a5c8a88cb831b422";

const HOLD_NOTE_ID = 7;
const HOLD_HEAD_MS = 3000;
const HOLD_TAIL_MS = 4000;

function parseFrame(raw: string): Frame | null {
  try {
    return JSON.parse(raw) as Frame;
  } catch {
    return null;
  }
}

class Socket {
  private readonly ws: WebSocket;
  private readonly seen: Frame[] = [];
  private readonly resolvers: {
    types: string[];
    resolve: (f: Frame) => void;
    timer: NodeJS.Timeout;
    handler: (ev: MessageEvent) => void;
  }[] = [];

  constructor(url: string) {
    this.ws = new WebSocket(url);
    const onMsg = (ev: MessageEvent) => {
      if (typeof ev.data !== "string") return;
      const f = parseFrame(ev.data);
      if (f === null) return;
      this.seen.push(f);
      for (const r of [...this.resolvers]) {
        if (r.types.includes(f.type)) {
          clearTimeout(r.timer);
          this.ws.removeEventListener("message", r.handler);
          this.resolvers.splice(this.resolvers.indexOf(r), 1);
          r.resolve(f);
        }
      }
    };
    this.ws.addEventListener("message", onMsg);
  }

  waitForOpen(timeoutMs = 15_000): Promise<void> {
    if (this.ws.readyState === 1) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`WebSocket open timeout: ${this.ws.url}`)),
        timeoutMs,
      );
      this.ws.addEventListener(
        "open",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
      this.ws.addEventListener(
        "error",
        () => {
          clearTimeout(timer);
          reject(new Error(`WebSocket open failed: ${this.ws.url}`));
        },
        { once: true },
      );
    });
  }

  send(msg: string): void {
    this.ws.send(msg);
  }

  /** Wait for the NEXT frame of one of `types`, from the current point. */
  waitFor(types: string[], timeoutMs: number): Promise<Frame> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`no [${types.join(",")}] frame within ${timeoutMs} ms`)),
        timeoutMs,
      );
      const handler = (ev: MessageEvent) => {
        if (typeof ev.data !== "string") return;
        const f = parseFrame(ev.data);
        if (f === null) return;
        if (types.includes(f.type)) {
          clearTimeout(timer);
          this.ws.removeEventListener("message", handler);
          resolve(f);
        }
      };
      this.ws.addEventListener("message", handler);
      // Also check frames already seen before the wait started.
      const already = this.seen.filter((f) => types.includes(f.type)).at(-1);
      if (already !== undefined) {
        clearTimeout(timer);
        this.ws.removeEventListener("message", handler);
        resolve(already);
      }
    });
  }

  /** Accumulate frames of `type` for `ms` then return them. */
  async collect(type: string, ms: number): Promise<Frame[]> {
    const out: Frame[] = [];
    const handler = (ev: MessageEvent) => {
      if (typeof ev.data !== "string") return;
      const f = parseFrame(ev.data);
      if (f !== null && f.type === type) out.push(f);
    };
    this.ws.addEventListener("message", handler);
    await new Promise((r) => setTimeout(r, ms));
    this.ws.removeEventListener("message", handler);
    return out;
  }

  /** Clear the frame buffer (used to stop `waitFor` from re-returning
   * stale pre-set_settings state frames). */
  clearSeen(): void {
    this.seen.length = 0;
  }

  /** Frames observed so far (used to read `state_self` for the
   * per-socket `playerId` without waiting for a new frame). */
  framesOf(type: string): Frame[] {
    return this.seen.filter((f) => f.type === type);
  }

  close(): void {
    this.ws.close();
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function createRoom(origin: string): Promise<string> {
  const res = await fetch(`${origin}/room`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ displayName: "w4-bot" }),
  });
  if (res.status !== 201) {
    throw new Error(`POST /room → ${res.status}: ${await res.text()}`);
  }
  const body = (await res.json()) as { code?: string };
  if (typeof body.code !== "string" || body.code.length === 0) {
    throw new Error(`POST /room returned no code: ${JSON.stringify(body)}`);
  }
  return body.code;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

export async function runBot(
  origin: string,
  log: (msg: string) => void = console.log,
): Promise<{ pass: boolean; details: string }> {
  const host = new URL(origin).host;
  const wsUrl = `ws://${host}/room/PLACEHOLDER/ws`;

  // 1. Create the room.
  const code = await createRoom(origin);
  log(`[bot] created room ${code}`);

  const realUrl = `ws://${host}/room/${code}/ws`;
  const [a, b] = [new Socket(realUrl), new Socket(realUrl)];
  await Promise.all([a.waitForOpen(), b.waitForOpen()]);
  // Sequential joins: A first, wait for A's state_self (the join commit),
  // THEN B. The DO's host_id is the FIRST joiner — a concurrent double
  // join can commit B before A, making A not_host and failing set_settings.
  a.send(JSON.stringify({ type: "join", displayName: "w4-bot-a" }));
  await a.waitFor(["state_self"], 10_000).catch(() => {});
  b.send(JSON.stringify({ type: "join", displayName: "w4-bot-b" }));

  const state0 = await a.waitFor(["state"], 15_000);
  void state0;
  // 2. Both connected — poll until BOTH slots are in the snapshot.
  let bothOk = false;
  let snap: { players?: { slot: string; connected: boolean }[] } = {};
  const t0 = Date.now();
  while (!bothOk && Date.now() - t0 < 15_000) {
    try {
      const f = await a.waitFor(["state"], 2_000).catch(() => null);
      if (f !== null) snap = f.snapshot as typeof snap;
    } catch {
      /* no state yet */
    }
    bothOk =
      snap.players !== undefined &&
      snap.players.some((p) => p.slot === "p1" && p.connected) &&
      snap.players.some((p) => p.slot === "p2" && p.connected);
    if (!bothOk) await new Promise((r) => setTimeout(r, 500));
  }
  if (!bothOk) {
    a.close();
    b.close();
    return {
      pass: false,
      details: `both players not connected after 15 s; state=${JSON.stringify(snap)}`,
    };
  }
  log("[bot] both players joined");

  // 3. Pool pick + ready.
  // Identify the actual host from the wire BEFORE clearing the buffer:
  // `room.hostId` is committed on the first join, so the last state frame
  // captured during the both-connected poll already carries it;
  // `state_self` (per-socket `playerId`) is still in the buffer too —
  // clearing it first would make host detection impossible.
  let hostId = (snap.room as { hostId?: string } | undefined)?.hostId ?? "";
  const hostSocketGuess = hostId.length > 0 ? "from-snap" : "empty";
  let hostSocket: Socket;
  if (hostId.length === 0) {
    // host_id commits when B's join lands — if the captured snapshot
    // predates it, wait for B's join-broadcast state frame.
    const f = await a.waitFor(["state"], 10_000);
    snap = f.snapshot as typeof snap;
    hostId = (f.snapshot as { room?: { hostId?: string } }).room?.hostId ?? "";
    if (hostId.length === 0) {
      a.close(); b.close();
      return { pass: false, details: `hostId empty even after a fresh state frame (snap=${JSON.stringify(f.snapshot?.room ?? {})})` };
    }
  }
  // Determine which bot socket is the host: `state_self` carries the
  // per-socket `playerId`; match it against `room.hostId`.
  const selfA = a.framesOf("state_self").at(-1) ?? null;
  const selfB = b.framesOf("state_self").at(-1) ?? null;
  const pidA = (selfA?.playerId as string) ?? "";
  const pidB = (selfB?.playerId as string) ?? "";
  if (hostId === pidA) { hostSocket = a; log(`[bot] host = A (pid=${pidA}, via ${hostSocketGuess})`); }
  else if (hostId === pidB) { hostSocket = b; log(`[bot] host = B (pid=${pidB}, via ${hostSocketGuess})`); }
  else {
    a.close(); b.close();
    return { pass: false, details: `hostId ${hostId} matches neither bot socket (A=${pidA}, B=${pidB})` };
  }

  // Clear only the judge socket's buffer so `waitFor` below does not keep
  // returning stale pre-set_settings state frames (the `selectionId: null`
  // ones). The opponent socket's buffer stays intact — its `opp_judge`
  // history is read from it at the FNF assertion.
  hostSocket.clearSeen();
  (hostSocket === a ? b : a).clearSeen();
  // The host socket sends set_settings; the other socket stays passive.
  hostSocket.send(JSON.stringify({ type: "set_settings", poolId: "short" }));

  let selectionId: string | null = null;
  let lastErr = "";
  const t1 = Date.now();
  while (selectionId === null && Date.now() - t1 < 15_000) {
    try {
      const f = await a.waitFor(["state", "error"], 5_000);
      if (f.type === "error") {
        lastErr = JSON.stringify(f);
        // The DO rejected set_settings — re-send it from the host socket
        // (a mid-join commit can lag the first set_settings on a slow
        // machine; the re-send is idempotent and the DO's commit is the
        // authority).
        hostSocket!.send(JSON.stringify({ type: "set_settings", poolId: "short" }));
        await new Promise((r) => setTimeout(r, 500));
        continue;
      }
      const s = f.snapshot as { room?: { selectionId?: string } };
      if (typeof s.room?.selectionId === "string" && s.room.selectionId !== "") {
        selectionId = s.room.selectionId;
      }
    } catch (e) {
      lastErr = e instanceof Error ? e.message : String(e);
      // The socket may have dropped (a concurrent test room's DO expired
      // and closed it, or the worker was restarting). Re-arm the sends on
      // a fresh wait and clear the stale frame buffer so we don't re-read
      // old frames.
      a.clearSeen();
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  if (selectionId === null) {
    a.close();
    b.close();
    return {
      pass: false,
      details: `set_settings never produced a selectionId in 15 s (lastErr=${lastErr})`,
    };
  }
  log(`[bot] selectionId=${selectionId}`);

  // Both send client_ready with the same selectionId. The ready commit is
  // slot-scoped, not host-scoped — both sockets send their own ready.
  const readyMsg = JSON.stringify({
    type: "client_ready",
    selectionId,
    songKey: SHORT_SONG_KEY,
    beatmapContentHash: SHORT_CONTENT_HASH,
  });
  a.send(readyMsg);
  b.send(readyMsg);

  // 4. Activation frame.
  const startAt = await a.waitFor(["start_at"], 30_000);
  const startAtMs = startAt.serverTimeMs as number;
  const roundId = startAt.roundId as string;
  log(`[bot] start_at=${startAtMs} roundId=${roundId}`);
  b.waitFor(["start_at"], 30_000).catch(() => {});

  // 5. Fire the HOLD against the DO's own server clock. The judging
  // socket is the HOST socket (whose `playerId` matches `room.hostId`);
  // the other socket is the opponent.
  //
  // Timing math: the DO sweeps a pending target at batch-receive time
  // `recvServerSongMs` when `tMs + maxWindowMs + PLAUSIBILITY_MARGIN_MS
  // + GRACE_MS < recvServerSongMs` (apps/worker/src/room/sweep.ts). The
  // tail deadline is therefore `tailMs + 150 + 110 + 1000 = 6260` — and
  // a batch received at, e.g., 6779 sweep-misses the tail IN THE SAME
  // TRANSACTION that carries it (sweepDueTargets runs inside
  // processBatch, before the ack). So the tail batch must land at or
  // before ~6260: schedule the WAIT from the head's actual fire time
  // (headFireAt), not from now (now has drifted while the head's wait
  // ran), and fire EARLY — a dt of a few tens of ms still grades
  // perfect/great, while a late batch gets swept.
  const judgingSocket = hostSocket!;
  const oppSocket = judgingSocket === a ? b : a;
  const headFireAt = startAtMs + HOLD_HEAD_MS;
  const tailFireAt = startAtMs + (HOLD_TAIL_MS - 300); // EARLY tail release

  let now = Date.now();
  let headDt = 0;
  const headWait = Math.max(0, headFireAt - now);
  log(`[bot] head in ${Math.round(headWait)} ms`);
  await new Promise((r) => setTimeout(r, headWait));
  now = Date.now();
  headDt = now - headFireAt;
  log(`[bot] head fired, actual dt=${headDt} ms`);

  judgingSocket.send(
    JSON.stringify({
      type: "judge_batch",
      roundId,
      seq: 1,
      events: [{ noteId: HOLD_NOTE_ID, kind: "head" as const, dt: 0 }],
    }),
  );
  const headAck = await judgingSocket.waitFor(["judge_ack"], 10_000);
  log(`[bot] head ack: ${JSON.stringify(headAck.results)}`);

  // Tail wait anchored to the head's ACTUAL fire time, not to now:
  // (tailFireAt - headFireAt) ms after headDt, which is the deterministic
  // head→tail gap the chart demands (1000 ms hold, −300 early).
  const tailGapMs = Math.max(0, tailFireAt - headFireAt - headDt);
  log(`[bot] tail in ${Math.round(tailGapMs)} ms`);
  await new Promise((r) => setTimeout(r, tailGapMs));
  now = Date.now();
  const tailDt = now - tailFireAt;
  log(`[bot] tail fired, actual dt=${tailDt} ms`);

  judgingSocket.send(
    JSON.stringify({
      type: "judge_batch",
      roundId,
      seq: 2,
      events: [{ noteId: HOLD_NOTE_ID, kind: "tail" as const, dt: 0 }],
    }),
  );
  const tailAck = await judgingSocket.waitFor(["judge_ack"], 10_000);
  log(`[bot] tail ack: ${JSON.stringify(tailAck.results)}`);

  // 6. Collect all acks on the judging socket (sweep-misses + HOLD events).
  const extraAcks = await judgingSocket.collect("judge_ack", 2_000);
  const allAcks = [headAck, tailAck, ...extraAcks];
  const allResults = allAcks.flatMap(
    (x) =>
      (x.results as { noteId: number; kind: string; grade: string }[]) ??
      [],
  );
  const headRes = allResults.find(
    (r) => r.noteId === HOLD_NOTE_ID && r.kind === "head",
  );
  const tailRes = allResults.find(
    (r) => r.noteId === HOLD_NOTE_ID && r.kind === "tail",
  );

  // 7. FNF: the OPPONENT socket must have seen both opp_judge frames —
  // they were sent by the DO as each of the judging socket's judge_batch
  // commits landed, i.e. before this point. Read them from the
  // opponent's accumulated frame buffer.
  const oppJudges = oppSocket.framesOf("opp_judge");
  const oppHead = oppJudges.find(
    (f) => (f.noteId as number) === HOLD_NOTE_ID && (f.kind as string) === "head",
  );
  const oppTail = oppJudges.find(
    (f) => (f.noteId as HOLD_NOTE_ID | number) === HOLD_NOTE_ID && (f.kind as string) === "tail",
  );

  const headOk = headRes !== undefined && headRes.grade !== "miss";
  const tailOk = tailRes !== undefined && tailRes.grade !== "miss";
  const oppOk = oppHead !== undefined && oppTail !== undefined;
  const pass = headOk && tailOk && oppOk;

  const details =
    `head=${headRes?.grade ?? "absent"} tail=${tailRes?.grade ?? "absent"} ` +
    `opp_head=${oppHead !== undefined} opp_tail=${oppTail !== undefined} ` +
    `headDt=${headDt}ms tailDt=${tailDt}ms`;

  log(pass ? `[bot] PASS — ${details}` : `[bot] FAIL — ${details}`);
  log(`[bot] all results: ${JSON.stringify(allResults).slice(0, 400)}`);
  log(`[bot] B opp_judge: ${JSON.stringify(oppJudges).slice(0, 300)}`);

  a.close();
  b.close();
  return { pass, details };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

const [,, originArg] = process.argv;
const origin = originArg ?? process.env.W4_BOT_ORIGIN ?? "http://localhost:8788";
runBot(origin)
  .then(({ pass, details }) => {
    console.log(`\n[bot] ${pass ? "PASS" : "FAIL"} — ${details}`);
    process.exit(pass ? 0 : 1);
  })
  .catch((e) => {
    console.error(`[bot] ERROR: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
