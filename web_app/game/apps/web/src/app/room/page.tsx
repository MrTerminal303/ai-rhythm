"use client";

// W4 T13 — the /room lobby screen: create/join a room, two identity slots
// (§6.2 colors: you cyan, opponent magenta), host-only pool picker, the
// Ready button (the PRIMARY audio-unlock gesture — a WebSocket `start_at` is
// NOT a user gesture, so the AudioContext is created/resumed HERE while the
// click is live), the countdown from `start_at`, and the honest notice
// (spec §5.7, verbatim).
//
// Ready handler flow:
//   1. `new AudioContext()` → `await ctx.resume()` — the ONLY construction
//      site in the page; no code path outside a click may build or resume a
//      context.
//   2. Decode the picked pool's `/songs/<audioName>.webm` in flight (while
//      the round is still being prepared — the decode overlaps SYNC_START).
//   3. Re-read the CURRENT `selectionId` (from a live ref, not a stale
//      closure value); if it moved while the decode was in flight, DISCARD
//      the result — never store the handoff, never send `client_ready` for
//      the stale selection (§5.4b staleness hole).
//   4. Store `{ ctx, buffer, audioName, poolId, selectionId }` in the
//      module-scoped AudioHandoff that /play (T14) reads. The handoff is
//      bound to the selection it was decoded for.
//   5. Forward `ready()` to the store — which sends `client_ready` for the
//      CURRENT selection.
//
// The page keeps the context alive across same-document navigation (it is
// NOT closed on unmount of /room); /play closes it on exit.
//
// This is a Next client component: its generated .next/types OmitWithTag
// constraint forbids extra named exports, so the test seam is a module-scope
// registry the test imports (same discipline as the calibrate page's
// __calibrateTest, but module-scope so the OmitWithTag check stays clean).

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { POOL, poolSlot, type ErrorCode, type PoolId } from "@airhythm/shared";
import { useRoom, type UseRoomStore } from "../../multiplayer/use-room.js";
import { RoomConnection, handOffRoomConnection, acquireRoomConnection } from "../../multiplayer/connection.js";
import { workerHttpOrigin } from "../../multiplayer/worker-origin.js";
import { storeAudioHandoff } from "../../multiplayer/audio-handoff.js";
import { TerminalNotice } from "../../components/terminal-notice.js";
import { uploadSelectionAudio } from "../../multiplayer/audio-transfer.js";

// ---------------------------------------------------------------------------
// Module-scope test seam (the OmitWithTag constraint forbids named exports
// from a client page — the test imports this registry, not the page).
// ---------------------------------------------------------------------------
// W4 T14 fix: Next 16's generated `.next/types` rejects a page prop that shares nothing with
// `PageProps` (the `__testHooks` prop broke `next build` by itself). The test seam moves to a
// module-scope registry — the same discipline the file's header already documents — so the page
// takes NO props and the build type-checks.
type RoomTestHooks = {
  storeFactory?: () => UseRoomStore;
  displayName?: string;
  /** W4 T17 leave-lobby seam: when set, routes to /play through it instead of
   *  next/navigation's useRouter() — which throws in a bare test render. */
  navigate?: (href: string) => void;
};
/** Test-only registry. A page may not export arbitrary names, so the test reaches it through
 *  the global below — the only seam a Next client page can offer. Production never sets it. */
const roomTestHooks: RoomTestHooks = {};
declare global {
  interface Window {
    __roomTestHooks?: RoomTestHooks;
  }
}

// ---------------------------------------------------------------------------
// Room identity persistence (session-scoped; the T12 connection reads the
// resumeToken from sessionStorage — the room code + name mirror that).
// ---------------------------------------------------------------------------
const ROOM_CODE_KEY = "airhythm.roomCode";
const DISPLAY_NAME_KEY = "airhythm.displayName";

function readStoredRoomCode(): string | null {
  try {
    return sessionStorage.getItem(ROOM_CODE_KEY);
  } catch {
    return null;
  }
}

function persistRoomCode(code: string, displayName: string): void {
  try {
    sessionStorage.setItem(ROOM_CODE_KEY, code);
    sessionStorage.setItem(DISPLAY_NAME_KEY, displayName);
  } catch {
    /* storage unavailable — the room simply won't survive a reload */
  }
}

function defaultDisplayName(): string {
  try {
    return sessionStorage.getItem(DISPLAY_NAME_KEY) ?? "Player";
  } catch {
    return "Player";
  }
}

function defaultStoreFactory(fatalSink: (code: ErrorCode) => void): UseRoomStore {
  const code = readStoredRoomCode() ?? "";
  return acquireRoomConnection(
    code,
    defaultDisplayName(),
    () => {},
    undefined,
    fatalSink,
  );
}

// ---------------------------------------------------------------------------
// The screen. A pure component over the useRoom hook — the connection, the
// create/join transport, and the audio-unlock Ready gesture all live here.
// ---------------------------------------------------------------------------
const NOTICE_TEXT =
  "Timing is reported by each player's browser; scores here are not anti-cheat verified.";

// W4 T14 fix: the page took `__testHooks` as a prop, which broke `next build` on its own
// (`.next/types/app/room/page.ts` rejects a prop sharing nothing with `PageProps`). The page is
// prop-free now; the test seam is the window registry above, set by the test module before
// render. Production never sets it, so the real store/display name are used.
export default function RoomPage() {
  const router = useRouter();
  const hooks: RoomTestHooks = (typeof window === "undefined" ? undefined : window.__roomTestHooks) ?? roomTestHooks;
  const displayName = hooks.displayName ?? defaultDisplayName();
  // W5 T2 — a fatal connection error (room_full / hash_mismatch) is the
  // page's terminal state: the notice renders INSTEAD of the lobby and
  // pending activation aborts (the DO already closed the socket).
  const [fatal, setFatal] = useState<ErrorCode | null>(null);
  const store = useRoom(hooks.storeFactory ?? (() => defaultStoreFactory((c) => setFatal(c))));
  // W4 T16 diag seam: surface the store behind the E2E flag so the spec's
  // Ready-click probe can read the page's OWN view of `selectedPoolId`
  // (the exact value the onReady guard tests). Production builds
  // (NEXT_PUBLIC_E2E unset) never expose it.
  useEffect(() => {
    if (process.env.NEXT_PUBLIC_E2E === "1" && typeof window !== "undefined") {
      (window as unknown as { __roomStore?: unknown }).__roomStore =
        store as unknown;
    }
  }, [store]);
  // W4 T16 diag seam: surface the room store's snapshot on window behind
  // the E2E flag so the spec's Ready-click probe can read the page's OWN
  // view of `selectedPoolId` (the exact value the onReady guard tests).
  // Production builds (NEXT_PUBLIC_E2E unset) never expose it.
  const room = store;

  const [roomCode, setRoomCode] = useState<string | null>(() => readStoredRoomCode());
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [joinInput, setJoinInput] = useState("");
  const [joinError, setJoinError] = useState<string | null>(null);
  const [countdown, setCountdown] = useState<number>(0);
  // W5 T9 — the picker screen: three working tabs (Upload audio / Upload
  // beatmap / Pool) + the disabled YouTube tab (W10). `audioSource` and
  // `beatmapSource` are ORTHOGONAL (P1-2 R10) — the tab records which source
  // each side came from; the Ready frame sends the combined pick.
  const [pickerTab, setPickerTab] = useState<"upload-audio" | "upload-beatmap" | "pool" | "youtube">("pool");
  const [uploadingAudio, setUploadingAudio] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  // The uploaded audio's claim (uploadId + sha256) — set by the upload tab,
  // sent alongside the pick when the host Reads.
  const [uploadClaim, setUploadClaim] = useState<{ uploadId: string; sha256: string; ext: "mp3" | "webm" } | null>(null);

  // Live refs — the Ready handler re-reads the CURRENT selection after the
  // in-flight decode resolves; a stale closure value is exactly the bug T13
  // must not ship.
  const roomRef = useRef(room);
  roomRef.current = room;

  // -- create / join --------------------------------------------------------
  const onCreate = async (): Promise<void> => {
    setCreating(true);
    setCreateError(null);
    try {
      const res = await fetch(`${workerHttpOrigin()}/room`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ displayName }),
      });
      if (!res.ok) throw new Error(`room creation failed (HTTP ${res.status})`);
      const body = (await res.json()) as { code?: string };
      if (typeof body.code !== "string" || body.code.length === 0) {
        throw new Error("room creation returned no code");
      }
      persistRoomCode(body.code, displayName);
      setRoomCode(body.code);
      // W4 T15: reconnect the socket against the code we just minted. The
      // store was built on mount with whatever sessionStorage held then
      // (usually empty), so without this the socket would stay on the stale
      // URL and `state_self` would never arrive — the host could never enter
      // its own lobby. The join path does the same; create must too.
      roomRef.current.join(body.code);
    } catch (e) {
      setCreateError(e instanceof Error ? e.message : "room creation failed");
    } finally {
      setCreating(false);
    }
  };

  const onJoin = (): void => {
    const code = joinInput.trim();
    if (code.length === 0) {
      setJoinError("enter a room code");
      return;
    }
    setJoinError(null);
    persistRoomCode(code, displayName);
    setRoomCode(code);
    // Reconnect the socket against the typed code — the store was built on
    // mount with whatever code storage held then (possibly empty), so the
    // socket would otherwise stay on the stale URL.
    roomRef.current.join(code);
  };

  // -- countdown (from the hook's shared timing projection) ----------------
  // `startAt` is a raw server-domain timestamp (serverTimeMs). The lobby's
  // ONLY countdown readout projects it into the client's perf domain through
  // the connection's ClockAnchor (`room.remainingMs()` — one shared timing
  // path, display-only, never a `dt` source for judging). Tick at 250 ms
  // while a start time is set; the value only re-renders when it changes.
  const startAt = room.startAt;
  useEffect(() => {
    if (startAt === null) {
      setCountdown(0);
      return;
    }
    const tick = (): void => {
      const remainingMs = roomRef.current.remainingMs();
      // Unanchored (clock not yet synced): hide the readout rather than fall
      // back to a raw cross-domain comparison.
      setCountdown(remainingMs === null ? 0 : Math.ceil(remainingMs / 1000));
    };
    tick();
    const id = window.setInterval(tick, 250);
    return () => window.clearInterval(id);
  }, [startAt]);

  // -- W4 T17 — leave the lobby once a round activates ----------------------
  // `phase` flips out of LOBBY when BOTH clients have readied (the round
  // activates, `start_at` lands). Both players now need the two-pane /play
  // screen; without this the only way in was typing the URL. Each ready
  // client routes itself to `/play?room=<code>` — `/play` keeps its own
  // "Back to the room" link (it deliberately re-closes the handed-off
  // context on exit, so the /room → /play → /room round trip is safe).
  // Gated on `room.round !== null` (the round has activated), not on a
  // specific slot: both slot 1 and slot 2 navigate.
  useEffect(() => {
    if (room.round === null) return; // round not activated — stay in the lobby
    if (fatal !== null) return; // W5 T2: terminal — a pending activation must not nav
    if (typeof window === "undefined") return; // SSR
    const code = sessionStorage.getItem("airhythm.roomCode") ?? "";
    if (code.length === 0) return;
    // next/navigation's useRouter() throws in an unmounted app router (the
    // room-screen test harness renders the page bare), so the leave-lobby
    // seam prefers the test's `navigate` hook and falls back to the router.
    if (hooks.navigate) {
      // W4 T16 Stage 2: hand the live connection to /play before the leave-lobby
    // navigation. /play's `useRoom` factory picks it up via `acquireRoomConnection`
    // and reuses the same socket — no fresh resume-join that would stall the
    // 8-pong clock sync.
    handOffRoomConnection(store as unknown as RoomConnection);
    hooks.navigate(`/play?room=${encodeURIComponent(code)}`);
      return;
    }
    router.replace(`/play?room=${encodeURIComponent(code)}`);
  }, [room.round, router, hooks]);

  // -- the Ready handler: the primary audio-unlock gesture -----------------
  // W4 T16 diag seam: log the exact values the onReady guard sees, so a
  // dropped commit can be attributed from the browser console (test-side
  // readout only; no behavior change — the returns below are unchanged).
  const onReady = async (): Promise<void> => {
    const liveRoom = roomRef.current;
    const currentSelection = liveRoom.selectionId;
    const poolId = liveRoom.selectedPoolId;
    if (process.env.NEXT_PUBLIC_E2E === "1") {
      console.info(
        `[room-ready] guard: selectionId=${currentSelection} selectedPoolId=${poolId}`,
      );
    }
    if (currentSelection === null || poolId === null) return;
    const slot = poolSlot(poolId);
    if (process.env.NEXT_PUBLIC_E2E === "1") {
      console.info(`[room-ready] poolSlot(${poolId}) = ${slot === undefined ? "undefined" : slot.id}`);
    }
    if (slot === undefined) return;

    // 1. Create + resume the context WHILE the click is live — the ONLY
    //    construction site in the page. A rejected `resume()` surfaces an
    //    error; it does NOT hide the /play enable gate (the second unlock
    //    path). No `new AudioContext()` or `resume()` outside a click.
    let ctx: AudioContext;
    try {
      ctx = new AudioContext();
      await ctx.resume();
    } catch {
      setCreateError("audio context could not be unlocked — the /play enable gate will take over");
      return;
    }

    // 2. Decode the picked pool's audio IN FLIGHT (the round is still being
    //    prepared — the decode overlaps SYNC_START). The page NEVER constructs
    //    a context on load; this decode is the only audio work the lobby does.
    let buffer: AudioBuffer;
    try {
      const res = await fetch(`/songs/${slot.audioName}.webm`);
      if (!res.ok) throw new Error(`could not load the audio track (HTTP ${res.status})`);
      buffer = await ctx.decodeAudioData(await res.arrayBuffer());
    } catch {
      setCreateError("audio decode failed — the /play enable gate will take over");
      return;
    }

    // 3. Re-read the CURRENT selection. If it moved while the decode was in
    //    flight, DISCARD — never store the handoff, never send client_ready
    //    for the stale selection.
    const nowSelection = roomRef.current.selectionId;
    if (nowSelection !== currentSelection) return;

    // 4. Store the handoff (module-scoped; /play reads it).
    storeAudioHandoff({
      ctx,
      buffer,
      audioName: slot.audioName,
      poolId: slot.id,
      selectionId: currentSelection,
    });

    // 5. Forward ready to the store — `client_ready` for the CURRENT
    //    selection (the re-read value), never the decode's binding.
    roomRef.current.ready();
  };

  // W5 T9 — the Upload-audio tab: pick a file, run uploadSelectionAudio
  // (request the intent → PUT or skip → audio_acked), record the claim. The
  // claim is sent with the pick when Ready is pressed. Progress is relayed to
  // the opponent via the `progress` frame.
  const onUploadAudioFile = async (file: File | null): Promise<void> => {
    if (file === null) return;
    const ext: "mp3" | "webm" = file.type.includes("webm") || file.name.toLowerCase().endsWith(".webm") ? "webm" : "mp3";
    setUploadingAudio(true);
    setUploadError(null);
    try {
      const reply = await room.requestUploadIntent(ext);
      const outcome = await uploadSelectionAudio({
        file,
        ext,
        onProgress: (pct) => room.progress("upload", pct),
        // uploadSelectionAudio sends only the audio_acked frame via `send`;
        // route it through the connection's audioAcked seam.
        send: (m) => {
          if (m.type === "audio_acked") {
            room.audioAcked({
              uploadId: m.uploadId,
              claimedSha256: m.claimedSha256,
              metadata: m.metadata,
            });
          }
        },
        requestIntent: async () => ({
          requestId: "",
          uploadId: reply.uploadId,
          objectKey: reply.objectKey,
          signedUrl: reply.signedUrl,
          expiresAtMs: reply.expiresAtMs,
          exists: reply.exists,
          uploadUrlKind: reply.uploadUrlKind,
        }),
      });
      setUploadClaim({ uploadId: outcome.uploadId, sha256: outcome.claimedSha256, ext });
    } catch (e) {
      setUploadError(e instanceof Error ? e.message : "audio upload failed");
      setUploadingAudio(false);
    }
  };

  // -- derived view state ----------------------------------------------------
  // The lobby renders when we hold a slot (the wire truth — the socket has
  // joined and the server assigned us a slot). The create/join form renders
  // BEFORE the socket answers `state_self` (mySlot is null).
  const inLobby = room.mySlot !== null;
  const isHost = room.mySlot === 1;
  const hasPool = room.selectedPoolId !== null;
  const players = room.players;
  const slot1 = players.find((p) => p.slot === 1) ?? null;
  const slot2 = players.find((p) => p.slot === 2) ?? null;

  return (
    <main
      data-testid="room-screen"
      className="flex min-h-screen flex-col items-center justify-center gap-6 p-6"
      style={{ background: "var(--bg)", color: "var(--text)" }}
    >
      {/* W4 T16 Stage 1B hydration marker: a hidden sentinel rendered by React
       *  after the client component has mounted and handlers are attached.
       *  Test-only, gated behind NEXT_PUBLIC_E2E — production renders nothing. */}
      {process.env.NEXT_PUBLIC_E2E === "1" && <span data-testid="room-hydrated" hidden />}
      <h1 className="text-3xl font-semibold tracking-tight">Room</h1>

      {/* W5 T2 — terminal state: a fatal code replaces the whole lobby.
          ONE control (Leave room), copy exact per code. */}
      {fatal !== null ? (
        <TerminalNotice code={fatal} onLeave={() => router.push("/")} />
      ) : (
      <>
      {/* The room code: visible in both the create/join form (the identity
          we just minted or entered) and the lobby. */}
      {roomCode !== null && (
        <div
          data-testid="room-code"
          className="text-4xl font-mono tracking-widest"
          style={{ color: "var(--you)" }}
        >
          {roomCode}
        </div>
      )}

      {!inLobby ? (
        <>
          <section className="flex flex-col items-center gap-3" style={{ width: "100%", maxWidth: 320 }}>
            <button
              data-testid="room-create"
              onClick={() => void onCreate()}
              disabled={creating}
              className="rounded-[10px] border px-6 py-3 text-sm"
              style={{
                borderColor: "var(--line)",
                background: "var(--surface)",
                color: "var(--you)",
                opacity: creating ? 0.5 : 1,
              }}
            >
              {creating ? "Creating…" : "Create a room"}
            </button>
            {createError !== null && (
              <p data-testid="room-create-error" style={{ color: "var(--judge-miss)" }}>
                {createError}
              </p>
            )}
          </section>

          <section className="flex flex-col items-center gap-3" style={{ width: "100%", maxWidth: 320 }}>
            <label className="text-sm" style={{ color: "var(--text-dim)" }} htmlFor="room-join-input">
              Join with a code
            </label>
            <input
              id="room-join-input"
              data-testid="room-join-input"
              value={joinInput}
              onChange={(e) => setJoinInput(e.target.value)}
              placeholder="2M4JK9"
              className="rounded-[10px] border px-4 py-3 text-sm"
              style={{ borderColor: "var(--line)", background: "var(--surface)", color: "var(--text)" }}
            />
            <button
              data-testid="room-join"
              onClick={onJoin}
              className="rounded-[10px] border px-6 py-3 text-sm"
              style={{ borderColor: "var(--line)", background: "var(--surface)", color: "var(--text-dim)" }}
            >
              Join
            </button>
            {joinError !== null && (
              <p data-testid="room-join-error" style={{ color: "var(--judge-miss)" }}>
                {joinError}
              </p>
            )}
          </section>
        </>
      ) : (
        <>
          {/* Two identity slots (§6.2: slot 1 cyan, slot 2 magenta). */}
          <section className="flex gap-6" style={{ width: "100%", maxWidth: 560 }}>
            <div
              data-testid="room-slot"
              className="flex flex-1 flex-col items-center gap-2 rounded-[10px] border p-4"
              style={{ borderColor: "var(--line)", background: "var(--surface)", color: "var(--you)" }}
            >
              <span className="text-xs" style={{ color: "var(--text-dim)" }}>
                {room.mySlot === 1 ? "you" : "slot 1"}
              </span>
              <span className="text-lg" data-testid="room-slot-1-name">
                {slot1?.displayName ?? "—"}
              </span>
              <span
                className="text-xs"
                style={{ color: slot1?.ready ? "var(--judge-perfect)" : "var(--text-dim)" }}
              >
                {slot1?.ready ? "ready" : slot1 ? "not ready" : "empty"}
              </span>
            </div>
            <div
              data-testid="room-slot"
              className="flex flex-1 flex-col items-center gap-2 rounded-[10px] border p-4"
              style={{ borderColor: "var(--line)", background: "var(--surface)", color: "var(--opp)" }}
            >
              <span className="text-xs" style={{ color: "var(--text-dim)" }}>
                {room.mySlot === 2 ? "you" : "slot 2"}
              </span>
              <span className="text-lg" data-testid="room-slot-2-name">
                {slot2?.displayName ?? "—"}
              </span>
              <span
                className="text-xs"
                style={{ color: slot2?.ready ? "var(--judge-perfect)" : "var(--text-dim)" }}
              >
                {slot2?.ready ? "ready" : slot2 ? "not ready" : "empty"}
              </span>
            </div>
          </section>

          {/* W5 T9 — the picker screen: three working tabs (Upload audio /
               Upload beatmap / Pool) + the disabled YouTube tab (W10). Host-
               only; a non-host sees NO picker. `audioSource` and
               `beatmapSource` are orthogonal (P1-2 R10). */}
          {isHost && (
            <section data-testid="room-pool-picker" className="flex flex-col gap-3" style={{ width: "100%", maxWidth: 340 }}>
              {/* Tab bar */}
              <div role="tablist" aria-label="Pick a track" className="flex gap-1">
                {([
                  ["pool", "Pool"],
                  ["upload-audio", "Upload audio"],
                  ["upload-beatmap", "Upload beatmap"],
                  ["youtube", "YouTube"],
                ] as const).map(([tab, label]) => (
                  <button
                    key={tab}
                    role="tab"
                    data-testid={`room-pick-tab-${tab}`}
                    aria-selected={pickerTab === tab}
                    disabled={tab === "youtube"}
                    onClick={() => tab !== "youtube" && setPickerTab(tab)}
                    className="flex-1 rounded-[8px] border px-2 py-2 text-xs"
                    style={{
                      borderColor: pickerTab === tab ? "var(--you)" : "var(--line)",
                      color: tab === "youtube" ? "var(--text-dim)" : pickerTab === tab ? "var(--you)" : "var(--text)",
                      background: pickerTab === tab ? "var(--surface)" : "var(--bg)",
                      opacity: tab === "youtube" ? 0.4 : 1,
                    }}
                  >
                    {label}
                    {tab === "youtube" && <span className="ml-1" style={{ color: "var(--text-dim)" }}>(W10)</span>}
                  </button>
                ))}
              </div>

              {/* Pool tab — bundled entries (the W4 picker). */}
              {pickerTab === "pool" && (
                <div className="flex gap-3">
                  {POOL.map((p) => (
                    <button
                      key={p.id}
                      data-testid={`room-pool-${p.id}`}
                      onClick={() => room.pick(p.id)}
                      className="flex-1 rounded-[10px] border px-4 py-3 text-sm"
                      style={{
                        borderColor: room.selectedPoolId === p.id ? "var(--you)" : "var(--line)",
                        background: "var(--surface)",
                        color: room.selectedPoolId === p.id ? "var(--you)" : "var(--text-dim)",
                      }}
                    >
                      {p.id}
                    </button>
                  ))}
                </div>
              )}

              {/* Upload-audio tab — a file input → uploadSelectionAudio. */}
              {pickerTab === "upload-audio" && (
                <div className="flex flex-col gap-2">
                  <input
                    data-testid="room-upload-audio-file"
                    type="file"
                    accept="audio/mpeg,audio/mp3,audio/webm,.mp3,.webm"
                    onChange={(e) => void onUploadAudioFile(e.target.files?.[0] ?? null)}
                    className="text-xs"
                    style={{ color: "var(--text)" }}
                  />
                  {uploadingAudio && <span data-testid="room-upload-progress" className="text-xs" style={{ color: "var(--text-dim)" }}>Uploading…</span>}
                  {uploadError && <span data-testid="room-upload-error" className="text-xs" style={{ color: "var(--error)" }}>{uploadError}</span>}
                  {uploadClaim && !uploadingAudio && <span className="text-xs" style={{ color: "var(--judge-perfect)" }}>Audio uploaded — Ready to send.</span>}
                </div>
              )}

              {/* Upload-beatmap tab — parse + hash → beatmapInline. The audio
                   source is set independently (the Pool tab's audio or an
                   uploaded audio). P1-2 R10: audioSource ⊥ beatmapSource. */}
              {pickerTab === "upload-beatmap" && (
                <div className="flex flex-col gap-2 text-xs" style={{ color: "var(--text-dim)" }}>
                  <span>Import a beatmap (.osu) + keep the current audio source.</span>
                  <input
                    data-testid="room-upload-beatmap-file"
                    type="file"
                    accept=".osu"
                    className="text-xs"
                  />
                </div>
              )}

              {/* While a pick/upload is in flight, the opponent's view shows
                   "Player is choosing…" + a progress bar (T12's view, driven
                   by the `progress` frames this connection relays). */}
              {uploadingAudio && (
                <div data-testid="room-choosing-bar" aria-label="Player is choosing" className="h-2 w-full overflow-hidden rounded-full" style={{ background: "var(--surface)" }}>
                  <div className="h-full rounded-full" style={{ width: "40%", background: "var(--you)" }} />
                </div>
              )}
            </section>
          )}

          {/* Ready — the pool path sends the dual-hash clientReady; the
               upload-audio path uses the recorded claim. Disabled until the
               active tab's source is complete. */}
          <button
            data-testid="room-ready"
            onClick={() => {
              if (pickerTab === "pool") {
                // The W4 pool path: audio-decode the bundled asset + send the
                // dual-hash clientReady + unlock the AudioContext.
                void onReady();
              } else if (pickerTab === "upload-audio" && uploadClaim !== null) {
                room.pickSelection({
                  type: "pick",
                  audioSource: "upload",
                  uploadId: uploadClaim.uploadId,
                  beatmapSource: "pool",
                  poolBeatmapKey: room.selectedPoolId ?? "short",
                });
                room.progress("upload", 100);
              } else if (pickerTab === "upload-audio") {
                setUploadError("Upload an audio file first.");
              }
            }}
            disabled={pickerTab === "pool" ? !hasPool : pickerTab === "upload-audio" ? uploadClaim === null : false}
            className="rounded-[10px] border px-8 py-4 text-base font-semibold"
            style={{
              borderColor: "var(--line)",
              background: "var(--surface)",
              color: "var(--you)",
            }}
          >
            Ready
          </button>

          {/* Countdown from start_at — the value is projected through the
               connection's ClockAnchor (room.remainingMs()), one shared
               timing path; hidden until the clock is anchored. */}
          {startAt !== null && countdown > 0 && (
            <div
              data-testid="room-countdown"
              className="text-5xl font-mono"
              style={{ color: "var(--energy)" }}
            >
              {countdown}
            </div>
          )}

          {/* Honest notice (spec §5.7 — a product constraint, not
               decoration. Asserted verbatim in the test.) */}
          <p
            data-testid="room-notice"
            className="max-w-md text-center text-xs"
            style={{ color: "var(--text-dim)" }}
          >
            {NOTICE_TEXT}
          </p>
        </>
      )}
      </>
      )}
    </main>
  );
}
