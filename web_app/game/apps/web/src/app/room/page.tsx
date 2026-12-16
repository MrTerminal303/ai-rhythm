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
import { getSetting } from "../../settings/settings.js";
import { normalizeBackgroundRule } from "../../settings/background-rule.js";
import { RouteShell } from "../../components/route-shell.js";
import { PickPanel } from "../../components/pick-panel.js";
import { MatchScore } from "../../components/match-score.js";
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
    undefined,
    // W5 T16 (D42) — MY background rule, pushed once to the DO so the
    // match-start snapshot (§3.3) carries it. Each player's own pane uses
    // their OWN rule; the host never overrides the opponent's.
    normalizeBackgroundRule(getSetting("backgroundRule")),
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
  // M-03 (fix round 2): the lobby's own surface wrapper — the PickPanel's
  // Dialog inerts THIS node, a sibling of the panel, so the panel stays
  // focusable (an ancestor of the panel would make it inert, WHATWG §6.3.2).
  const lobbySurfaceRef = useRef<HTMLDivElement>(null);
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
  const [uploadingAudio, setUploadingAudio] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  // Copy feedback for the room-code pill — a transient 2 s "Copied" state.
  const [copied, setCopied] = useState(false);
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
  const onReady = async (): Promise<void> => {
    const liveRoom = roomRef.current;
    const currentSelection = liveRoom.selectionId;
    const poolId = liveRoom.selectedPoolId;
    if (currentSelection === null || poolId === null) return;
    const slot = poolSlot(poolId);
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
    //    for the stale selection. W5 T19 (item 7): close the context on this
    //    early return — the Ready click created it, and a second Ready click
    //    would otherwise create a SECOND AudioContext (the re-entry the
    //    W4 T16 Stage 1B comments warn about). The close is synchronous;
    //    the handoff was never stored, so nothing else holds a reference.
    const nowSelection = roomRef.current.selectionId;
    if (nowSelection !== currentSelection) {
      void ctx.close().catch(() => {});
      return;
    }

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
      // W5 T11 fix round 1 — the upload-audio path signals completion to the
      // opponent via the progress relay (the shared "Player is choosing…" bar).
      room.progress("upload", 100);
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
  // W5 T16 (D42) — MY menÃ¹ background rule (the lobby is the single-player
  // menu context; the in-match panes carry their OWN rules). Now read through
  // the shell; the `lobbyRule` local is gone (the shell owns the rule).
  // W5 T11 fix round 1 — the Ready gate accepts EITHER a pool selection OR the
  // upload-audio path's claim in flight (the upload-audio pick routes through
  // pickSelection + progress("upload", 100), never selectedPoolId).
  const hasPool = room.selectedPoolId !== null || uploadClaim !== null;
  const players = room.players;
  const slot1 = players.find((p) => p.slot === 1) ?? null;
  const slot2 = players.find((p) => p.slot === 2) ?? null;

  return (
    <RouteShell title="Room" backHref="/">
      {/* W4 T16 Stage 1B hydration marker: a hidden sentinel rendered by React
       *  after the client component has mounted and handlers are attached.
       *  Test-only, gated behind NEXT_PUBLIC_E2E — production renders nothing. */}
      {process.env.NEXT_PUBLIC_E2E === "1" && <span data-testid="room-hydrated" hidden />}

      {/* W5 T2 — terminal state: a fatal code replaces the whole lobby.
          ONE control (Leave room), copy exact per code. */}
      {fatal !== null ? (
        <TerminalNotice code={fatal} onLeave={() => router.push("/")} />
      ) : (
      <>
      {/* M-03: the lobby's interactive surface (the create/join form, the
          slots, the scoreboard, the Ready button, the countdown). The
          PickPanel's Dialog inerts THIS node — a SIBLING of its panel, so the
          panel stays focusable (an ancestor of the panel would make it inert,
          WHATWG §6.3.2). */}
      <div ref={lobbySurfaceRef} className="flex w-full flex-col items-center">
      {/* room code: visible in both the create/join form (the identity
          we just minted or entered) and the lobby. G6: pill chrome + copy
          feedback. The `room-code` testid node carries ONLY the code text —
          the e2e helper reads its innerText as the room code — so the pill
          styling lives on it as classes and the copy button is a SIBLING. */}
      {roomCode !== null && (
        <div className="flex items-center gap-2">
          <div
            data-testid="room-code"
            className="db-chamfer-sm db-hud-panel text-4xl font-mono tracking-widest px-4 py-2"
            style={{ color: "var(--you)" }}
          >
            {roomCode}
          </div>
          <button
            type="button"
            aria-label={copied ? "Copied" : "Copy room code"}
            data-testid="room-copy-code"
            onClick={() => {
              void navigator.clipboard?.writeText(roomCode).then(() => {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 2000);
              });
            }}
            className="db-chamfer-sm border px-3 py-2 text-xs"
            style={{
              borderColor: copied ? "var(--green)" : "var(--line)",
              background: "var(--surface)",
              color: copied ? "var(--green)" : "var(--text-dim)",
            }}
          >
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
      )}

      {!inLobby ? (
        <div className="grid grid-cols-1 md:grid-cols-2 w-full max-w-3xl justify-between" style={{ gap: "var(--layout-grid-gap)" }}>
          <section className="flex flex-col items-center db-hud-panel db-chamfer" style={{ borderTopColor: "var(--you)", borderTopWidth: "3px", padding: "var(--layout-card-padding)", gap: "var(--layout-card-gap)" }}>
            <h2 className="text-sm font-mono" style={{ color: "var(--you)" }}>CREATE ARENA</h2>
            <button
              data-testid="room-create"
              onClick={() => void onCreate()}
              disabled={creating}
              className="rounded-[10px] border w-full"
              style={{ borderColor: "var(--line)", background: "var(--surface)", color: "var(--you)", opacity: creating ? 0.5 : 1, padding: "var(--layout-button-padding)" }}
            >
              {creating ? "Creating…" : "Create a room"}
            </button>
            {createError !== null && (
              <p data-testid="room-create-error" style={{ color: "var(--judge-miss)" }}>
                {createError}
              </p>
            )}
          </section>

          <section className="flex flex-col items-center db-hud-panel db-chamfer" style={{ borderTopColor: "var(--opp)", borderTopWidth: "3px", padding: "var(--layout-card-padding)", gap: "var(--layout-card-gap)" }}>
            <h2 className="text-sm font-mono" style={{ color: "var(--opp)" }}>JOIN BY CODE</h2>
            <input
              id="room-join-input"
              data-testid="room-join-input"
              aria-label="Join with a code"
              value={joinInput}
              onChange={(e) => setJoinInput(e.target.value)}
              placeholder="e.g. 2M4JK9"
              className="rounded-[10px] border w-full text-center font-mono"
              style={{ borderColor: "var(--line)", background: "var(--surface)", color: "var(--text)", letterSpacing: "0.25em", fontSize: "1.25rem", padding: "var(--layout-input-padding)" }}
            />
            <button
              data-testid="room-join"
              onClick={onJoin}
              className="rounded-[10px] border w-full"
              style={{ borderColor: "var(--line)", background: "var(--surface)", color: "var(--text-dim)", padding: "var(--layout-button-padding)" }}
            >
              Join
            </button>
            {joinError !== null && (
              <p data-testid="room-join-error" style={{ color: "var(--judge-miss)" }}>
                {joinError}
              </p>
            )}
          </section>
        </div>
      ) : (
        <>
          {/* Two identity slots (§6.2: slot 1 cyan, slot 2 magenta). */}
          <section className="flex flex-col sm:flex-row" style={{ width: "100%", maxWidth: 560, gap: "var(--layout-grid-gap)" }}>
            <div
              data-testid="room-slot"
              className={`flex flex-1 flex-col items-center db-chamfer-sm ${slot1?.ready ? "db-ready-pulse" : ""}`}
              style={{
                background: "var(--surface)",
                color: "var(--you)",
                border: slot1?.ready ? "var(--green) 3px solid" : "var(--you) 3px solid",
                boxShadow: slot1?.ready ? "0 0 24px rgba(74, 222, 128, 0.2)" : undefined,
                padding: "var(--layout-card-padding)",
                gap: "var(--layout-card-gap)"
              }}
            >
              <span className="text-xs" style={{ color: "var(--text-dim)" }}>
                {room.mySlot === 1 ? "you" : "slot 1"}
              </span>
              {/* Octagonal status emblem — ready = green lock, empty = radar sweep. */}
              <span
                aria-hidden="true"
                className="relative flex h-8 w-8 items-center justify-center"
                style={{
                  background:
                    slot1?.ready
                      ? "var(--green)"
                      : slot1 === null
                        ? "rgba(255, 255, 255, 0.06)"
                        : "var(--you)",
                  clipPath: "polygon(20% 0%, 80% 0%, 100% 20%, 100% 80%, 80% 100%, 20% 100%, 0% 80%, 0% 20%)",
                }}
                title={slot1?.ready ? "READY" : slot1 === null ? "WAITING FOR CHALLENGER" : "PICKING"}
              >
                {slot1?.ready ? "●" : slot1 === null ? "◌" : "◐"}
              </span>
              <span className="text-lg" data-testid="room-slot-1-name">
                {slot1?.displayName ?? "—"}
              </span>
              <span
                className="text-xs"
                style={{ color: slot1?.ready ? "var(--judge-perfect)" : "var(--text-dim)" }}
              >
                {slot1?.ready ? (
                  <span className="relative inline-block">
                    ready
                    <span className="absolute inset-0 border-2 border-[var(--green)] rounded-full db-ready-pulse" style={{ pointerEvents: 'none' }} />
                  </span>
                ) : slot1 ? (
                  "not ready"
                ) : (
                  <span className="relative inline-block">
                    waiting for challenger…
                    <span className="absolute inset-0 rounded-full border-2 border-dashed border-[var(--energy)] db-radar-sweep" style={{ pointerEvents: 'none' }} />
                  </span>
                )}
              </span>
            </div>
            <div
              data-testid="room-slot"
              className={`flex flex-1 flex-col items-center db-chamfer-sm ${slot2?.ready ? "db-ready-pulse" : ""}`}
              style={{
                background: "var(--surface)",
                color: "var(--opp)",
                border: slot2?.ready ? "var(--green) 3px solid" : "var(--opp) 3px solid",
                boxShadow: slot2?.ready ? "0 0 24px rgba(74, 222, 128, 0.2)" : undefined,
                padding: "var(--layout-card-padding)",
                gap: "var(--layout-card-gap)"
              }}
            >
              <span className="text-xs" style={{ color: "var(--text-dim)" }}>
                {room.mySlot === 2 ? "you" : "slot 2"}
              </span>
              {/* Octagonal status emblem — ready = green lock, empty = radar sweep. */}
              <span
                aria-hidden="true"
                className="relative flex h-8 w-8 items-center justify-center"
                style={{
                  background:
                    slot2?.ready
                      ? "var(--green)"
                      : slot2 === null
                        ? "rgba(255, 255, 255, 0.06)"
                        : "var(--opp)",
                  clipPath: "polygon(20% 0%, 80% 0%, 100% 20%, 100% 80%, 80% 100%, 20% 100%, 0% 80%, 0% 20%)",
                }}
                title={slot2?.ready ? "READY" : slot2 === null ? "WAITING FOR CHALLENGER" : "PICKING"}
              >
                {slot2?.ready ? "●" : slot2 === null ? "◌" : "◐"}
              </span>
              <span className="text-lg" data-testid="room-slot-2-name">
                {slot2?.displayName ?? "—"}
              </span>
              <span
                className="text-xs"
                style={{ color: slot2?.ready ? "var(--judge-perfect)" : "var(--text-dim)" }}
              >
                {slot2?.ready ? (
                  <span className="relative inline-block">
                    ready
                    <span className="absolute inset-0 border-2 border-[var(--green)] rounded-full db-ready-pulse" style={{ pointerEvents: 'none' }} />
                  </span>
                ) : slot2 ? (
                  "not ready"
                ) : (
                  <span className="relative inline-block">
                    waiting for challenger…
                    <span className="absolute inset-0 rounded-full border-2 border-dashed border-[var(--energy)] db-radar-sweep" style={{ pointerEvents: 'none' }} />
                  </span>
                )}
              </span>
            </div>
          </section>

          {/* The shared progress bar (the opponent's "Player is choosing…"
               view, T12): driven by the `progress` frames this connection
               relays, visible only while the pick/upload is in flight. */}
          {uploadingAudio && (
            <div data-testid="room-choosing-bar" aria-label="Player is choosing" className="h-2 w-full overflow-hidden rounded-full" style={{ background: "var(--surface)", marginTop: "var(--layout-section-gap)" }}>
              <div className="h-full rounded-full" style={{ width: "40%", background: "var(--you)" }} />
            </div>
          )}

          {/* W5 T11 — the BO3/BO5 series scoreboard, rendered from the
               snapshot's match-series fields. */}
          <div style={{ marginTop: "var(--layout-section-gap)" }}>
            <MatchScore
              format={room.format}
              player1Wins={room.player1Wins}
              player2Wins={room.player2Wins}
              slotNames={{ p1: slot1?.displayName ?? "Player 1", p2: slot2?.displayName ?? "Player 2" }}
            />
          </div>

          {/* Ready — the pool path sends the dual-hash clientReady; the
               upload-audio path uses the recorded claim. Disabled until the
               active tab's source is complete. */}
          <div style={{ marginTop: "var(--layout-section-gap)" }}>
            <button
              data-testid="room-ready"
              onClick={() => {
                // W5 T11 — pool path: decode + dual-hash clientReady.
                void onReady();
              }}
              disabled={!hasPool}
              className="rounded-[10px] border w-full font-semibold"
              style={{
                borderColor: "var(--line)",
                background: "var(--surface)",
                color: "var(--you)",
                padding: "var(--layout-button-padding)",
                fontSize: "1.125rem"
              }}
            >
              Ready
            </button>
          </div>


          {/* Countdown from start_at — the value is projected through the
               connection's ClockAnchor (room.remainingMs()), one shared
               timing path; hidden until the clock is anchored. */}
          {startAt !== null && countdown > 0 && (
            <div className="relative flex h-24 w-24 items-center justify-center" data-testid="room-countdown">
              {/* G6 — full-viewport radial shockwave ring + ping ring behind
                  the mono number. Both rings are absolute decorative layers
                  (pointer-events none) behind the z-10 number. */}
              <div
                aria-hidden="true"
                className="db-shockwave absolute inset-0 rounded-full border-2"
                style={{ borderColor: "var(--energy)", pointerEvents: "none" }}
              />
              <div className="db-ping absolute inset-0 rounded-full border-2 animate-ping" style={{ borderColor: "var(--energy)", opacity: 0.3, pointerEvents: "none" }} />
              <span className="text-5xl font-mono relative z-10" style={{ color: "var(--energy)" }}>
                {countdown}
              </span>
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
      </div>
      {/* W5 T11 — the turn-based picker. Three working tabs (Upload audio /
           Upload beatmap / Pool) + the DISABLED YouTube tab (W10). The
           picker slot is the SERVER's truth (snapshot.room.pickerSlot): the
           panel renders when pickerSlot === mySlot, NOT when isHost — the
           DO sets picker_slot by alternation in BO3/BO5, so a round-2 pick
           by the non-host must still reach the picker. `onPick` carries the
           UNTRUSTED browser input (PickSelectionInput) — never the canonical
           Selection (P1-6 R29). Its Dialog panel is a SIBLING of the inert
           `lobbySurfaceRef` node (M-03), never a descendant of it: the
           `inertHost` reference was attached to the lobby wrapper, and the
           panel was being rendered as a descendant of that wrapper — which is
           what made the whole panel inert (WHATWG §6.3.2) and turned
           `elementFromPoint` against the `pick-tab-pool` control. */}
      {room.pickerSlot !== null && room.mySlot !== null && (
        <PickPanel
          inertHost={lobbySurfaceRef}
          pickerSlot={(room.pickerSlot ?? 1) === 1 ? "p1" : "p2"}
          mySlot={room.mySlot === 1 ? "p1" : room.mySlot === 2 ? "p2" : null}
          phase={room.phase}
          deadlineMs={room.pickDeadlineMs}
          remainingMs={room.remainingMs()}
          pickDeadlineRemainingMs={room.pickDeadlineRemainingMs()}
          onPick={(sel) => room.pickSelection(sel)}
          onProgress={(stage, pct) => room.progress(stage, pct)}
          onAudioFile={(file) => { void onUploadAudioFile(file); }}
          opponentProgress={null}
          uploadedAudio={uploadClaim ? { uploadId: uploadClaim.uploadId, ext: uploadClaim.ext } : null}
          uploading={uploadingAudio}
        />
      )}
      {/* W5 T20b hotfix (F2 test): the upload-failure surface the spec asserts.
          Renders ONLY when a decode/metadata/upload error was caught, so the
          spec's `pick-upload-error` locator is a reliable client-reject signal. */}
      {uploadError !== null && (
        <span data-testid="pick-upload-error" role="alert" className="text-xs" style={{ color: "var(--judge-miss)" }}>
          {uploadError}
        </span>
      )}
      </>
      )}
    </RouteShell>
  );
}

