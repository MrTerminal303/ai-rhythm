"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useSearchParams, useRouter } from "next/navigation";
import w1Chart from "../../../fixtures/w1-chart.json";
import benchChart from "../../../fixtures/w1-benchmark-chart.json";
import { canonicalJson, hashBeatmap, parseBeatmap, poolSlot, rankFor, serverNowMs, startCtxTimeSeconds, findPoolSlotBySongKey, RESULT_ADVANCE_MS, type Beatmap, type ClockAnchor, type ErrorCode, type Grade, type PoolId, type ServerMessage, type TargetKind } from "@airhythm/shared";
import { PerfMonitor, RENDER_BUDGET_MS, buildPerfReport } from "../../engine/perf.js";
import { GameEngine } from "../../engine/engine.js";
import { AudioClock } from "../../engine/audio-clock.js";
import { ClockPairKeeper, samplePair } from "../../engine/clock-pair.js";
import type { ClockPair } from "../../engine/time-math.js";
import { createKeyHandler, createReleaseHandler, flushHeldLanesBeforePause, lanesToKeyMap } from "../../engine/controller.js";
import { SoloPauseController } from "../../engine/pause-controller.js";
import { DeviceChangeDetector } from "../../engine/device-change.js";
import { ResyncController } from "../../engine/resync.js";
import { PlayPhaseMachine, PLAY_TRANSITIONS, type PlayPhase } from "../../engine/play-phase.js";
import { loadCalibration } from "../../calibration-store.js";
import { getSetting } from "../../settings/settings.js";
import { whenSharedPixiReady, type SharedPixi } from "../../engine/shared-pixi.js";
import { initPixiRenderer, UnsupportedGraphicsError } from "../../engine/pixi-init.js";
import { PixiRenderer, SCROLL_PX_PER_MS as SCROLL_PX_PER_MS_DEFAULT, paneLayout } from "../../engine/renderer-pixi.js";
import { usesMobilePlayLayout } from "../../engine/play-layout.js";
import { UnsupportedDevice } from "../../components/unsupported-device.js";
import { OppFlash } from "../../engine/opp-flash.js";
import { createFxFrameHandler } from "../../engine/skills-effects/frame-handler.js";
import { asAudioOffsetMs, asPerfMs, type ChartMs } from "../../engine/branded.js";
import { resolveChartSource, resolveAudioSource, isSafeFixtureName, type AudioSource } from "../../chart-source.js";
import { loadVerifiedAudio, loadVerifiedChart } from "../../library/db.js";
import { SnapshotStore, useGameSnapshot } from "../../ui/snapshot-store.js";
import { buildRunResult, lastRunStore } from "../../ui/last-run.js";
import { getAuthSnapshot, getServerAuthSnapshot, isAuthenticated, subscribeAuth } from "../../auth/auth.js";
import { Hud, JUDGE_LABEL } from "../../ui/hud.js";
import { RoomConnection, acquireRoomConnection, releaseRoomConnection } from "../../multiplayer/connection.js";
import { TerminalNotice } from "../../components/terminal-notice.js";
import { useRoom, type UseRoom } from "../../multiplayer/use-room.js";
import { takeAudioHandoff, storeAudioHandoff, type AudioHandoff } from "../../multiplayer/audio-handoff.js";
import type { NoteState, Renderer } from "../../engine/types.js";
import { RoundResult, type RoundResultFrame } from "../../components/round-result.js";
import { MatchResult, type MatchResultFrame } from "../../components/match-result.js";
import { Background } from "../../components/background.js";
import { Dialog } from "../../components/dialog.js";
import { MobileLaneControls } from "../../components/mobile-lane-controls.js";
import { normalizeBackgroundRule } from "../../settings/background-rule.js";
import { computeProbeEntry, type InputProbeEntry } from "./input-probe.js";
import { makeE2ERoomStore, E2E_START_DELAY_MS } from "./e2e-room-fixture.js";

const FLASH_MS = 120; // key-label highlight duration; per-lane so chords light independently
type MobileLaneInput = { down: (lane: number, timeStampMs: number) => void; up: (lane: number, timeStampMs: number) => void };

// W3 T16 (A6) protocol window: the first 5 s of the frame loop are discarded before ANY interval
// statistic is recorded, so the gate and the tail cover the post-warm-up window only. The window
// opens at the rAF loop start, which is ONE COUNTDOWN after the start click — the 3-2-1 countdown
// runs BEFORE clock.start(0), so the countdown itself is never measured and the excluded 5 s are
// the song's own first 5 s. The exclusion gates FRAME INTERVALS only: the render/update duration
// percentiles still include the first frames (the shader-compile transient) — see the T16 note in
// deferred-items.md. evidence-templates/w3-perf-protocol.md.
const PERF_WARMUP_MS = 5000;

// W3 T15 (A5): ?fixtureAudio is a dev/E2E-only source (chart-source.ts holds the documented
// precedence). Production builds ignore it — Vercel leaves NEXT_PUBLIC_E2E unset.
const FIXTURE_PARAMS_ENABLED = process.env.NODE_ENV === "development" || process.env.NEXT_PUBLIC_E2E === "1";

// W3 T26: the dev/E2E debug surface (`window.__w2`) and the RMS analyser that surface reads
// are ONE feature: the analyser must exist wherever __w2 does, or `__w2.analyserRms()` is
// exposed but can never work (it would always throw "analyser not created yet").
const DEBUG_SURFACE_ENABLED =
  process.env.NODE_ENV === "development" || process.env.NEXT_PUBLIC_E2E === "1";

// W3 T2 (D21, round 10 P1-1 regression target): the pure calculation behind
// inputProbeRecord lives in ./input-probe.ts — no React state, no side effects — so the
// recorder is unit-testable without a running AudioContext AND the unit test imports the
// REAL implementation (a mirrored copy would stay green when the page regresses). The
// page itself cannot export it: it is a Next client component and its generated
// .next/types OmitWithTag constraint forbids extra named exports (TS2344); the e2e reads
// the buffer through __w2.inputErrorLog() instead.

// Play phases: driven by the A12 machine (play-phase.ts) — all movement goes through
// applyPhase → machine.to; recovering (W3 T7 / A11) is a first-class machine state.

// debug hook for e2e (w2-sync) — set on mount, reads live refs
type ProbePairResult = {
  source: string;
  residualMs: number | null;
  reason: "accepted" | "missing-timestamp" | "invalid-latency" | "residual-guard";
};
declare global {
  interface Window {
    __w2?: {
      chartTimeMs(): ChartMs;
      playbackPositionMs(): number;
      phase(): string;
      noteCount(): number;
      // W3 T2 (D21) invariant probes
      ctxSnapshot(): {
        currentTime: number;
        baseLatency: number;
        outputLatency: number;
        tsContextTime: number | null;
        tsPerformanceTime: number | null;
      };
      probePair(): ProbePairResult;
      pairSampledAt(): number;
      inputErrorLog(): InputProbeEntry[];
      // W3 T15 (A5) claim-2 evidence hooks
      notes(): { t: number; lane: number; d?: number }[];
      score(): number;
      dts(): number[];
      suspend(): Promise<void>;
      resume(): Promise<void>;
      // W3 T7 (A11): E2E-gated device-change simulation — forces one continuity check with an
      // optional fake chart jump; returns true when the check completed and a recovery pause
      // was entered, false on alignment-ok.
      simulateDeviceChange(fakeJump?: boolean): Promise<boolean>;
      // W3 T16 (A6): logs the CURRENT [perf] report (same serialized `[perf] <json>` line the natural
      // freeze emits) with `completion: "forced"`, and stops the frame loop. The CI-shaped perf run
      // calls it at its force-cap; certification never does.
      forcePerfReport(): void;
      // W3 T22 (B5): the presentation opts the renderer actually resolved — the committed
      // e2e asserts /settings values reach the playfield through this readback, not a screenshot
      appliedPresentation(): { scrollSpeed: number; downscroll: boolean; visualOffsetMs: number };
      // W5 T17 (M-04): the lane dividers / key indicators the renderer resolved.
      appliedVisual(): { dividers: boolean; keyIndicators: boolean };
      // W3 T26 (spec §7 journeys 1–4): RMS of the signal AT THE MASTER GAIN, pre-DAC.
      // FLOAT samples are already centred on 0 (getByteTimeDomainData centres near 128, so a
      // byte-domain mean reads ~128 even for silence — review P0). Silence reads ~0.
      // Throws before startGame built the graph (no analyser yet) — a fabricated 0 would be
      // indistinguishable from a genuinely silent graph.
      analyserRms(): number;
      // W3 T13 (A9), F11 (final review): the atlas outcome the renderer actually committed.
      // The affordances spec could only see the <canvas> (present in EVERY run, atlas or not),
      // so it could not tell "fallback committed" from "atlas loaded fine". This seam makes
      // the state observable; it is E2E-gated exactly like the rest of __w2.
      atlas(): "loaded" | "fallback" | null;
    };
  }
}

export default function PlayPage() {
  // W4 T14: the room branch is a SEPARATE component behind `?room=<code>`; the solo page below
  // is behavior-unchanged outside this wrapper. `useSearchParams` needs a Suspense boundary
  // in this Next version (docs/…/use-search-params: prerendering requirement).
  return (
    <Suspense fallback={null}>
      <PlayRoute />
    </Suspense>
  );
}

function PlayRoute() {
  const roomCode = useSearchParams().get("room");
  if (roomCode !== null && roomCode.trim() !== "") return <RoomPlayPage code={roomCode.trim()} />;
  // W5 T24 (R6): dev/test fixture route — freezes song time + server state at a named fixture
  const search = useSearchParams();
  const hudState = search.get("hud");
  const gaze = search.get("gaze");
  const gray = search.get("gray");
  // M7: the fixture route ships ONLY in E2E builds — the branch was previously
  // ungated and reachable from production. Same env var the `__roomStore` and
  // `e2eRoom` seams use; the prod build never sets NEXT_PUBLIC_E2E.
  if (hudState === "fixture" && process.env.NEXT_PUBLIC_E2E === "1") {
    // Freeze at the named fixture for dev/testing
    // gaze=1: draws 150px and 300px rings around each hit-line gaze origin
    // gray=1: applies grayscale to the HUD canvas
    return (
      <SoloPlayPage
        gaze={gaze === "1"}
        gray={gray === "1"}
        fixtureMode={true}
      />
    );
  }
  return <SoloPlayPage />;
}

function SoloPlayPage({ gaze = false, gray = false, fixtureMode = false }: { gaze?: boolean; gray?: boolean; fixtureMode?: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // M-03 (fix round 2): the interactive surface — canvas + HUD + the pause
  // control — wrapped so the overlays' Dialog has a SIBLING to inert. The
  // Dialog panel mounts as a sibling of this wrapper, outside the inert
  // subtree (inert on an ancestor would make the panel unfocusable, WHATWG
  // §6.3.2).
  const playSurfaceRef = useRef<HTMLDivElement>(null);
  const storeRef = useRef<SnapshotStore | null>(null);
  if (storeRef.current === null) storeRef.current = new SnapshotStore();
  const store = storeRef.current;
  const snapshot = useGameSnapshot(store);
  const [activeLanes, setActiveLanes] = useState<number[]>([]);
  const [phase, setPhase] = useState<PlayPhase>("idle");
  const [countdown, setCountdown] = useState(3);
  const [resuming, setResuming] = useState(false); // true only during the resume 3-2-1 (hides the start button)
  const [deviceToast, setDeviceToast] = useState(false); // output-device change hint (T12)
  const [libraryError, setLibraryError] = useState(false); // W3 T19 (B2): ?libraryChartId unresolvable/corrupt
  // T24 (R6): the approach-time preset is read ONCE at mount — the /settings
  // route edits it, not the play run; a per-render localStorage read would
  // run on every HUD frame.
  const approachTimePreset = useRef<import("../../settings/settings.js").DefaultSettings["approachTime"] | null>(null);
  if (approachTimePreset.current === null) approachTimePreset.current = getSetting("approachTime");
  const [startError, setStartError] = useState<string | null>(null); // startGame failure surfaced in the start overlay
  const [graphicsUnsupported, setGraphicsUnsupported] = useState(false); // W5 T8: probe said WebGL unusable
  const [preloadPct, setPreloadPct] = useState(0); // T11: real preload progress (atlas + renderer init)
  // W3 T23 (B6): the run-sync failure notice is driven from the auth store, so it appears the
  // moment the bounded retry gives up — not on the next render for some other reason.
  const authSnap = useSyncExternalStore(subscribeAuth, getAuthSnapshot, getServerAuthSnapshot);
  const runSyncError = authSnap.runSyncError;

  // refs bridging the mount effect, the click-start flow, and cleanup
  const phaseRef = useRef<PlayPhase>("idle");
  const phaseMachineRef = useRef<PlayPhaseMachine | null>(null);
  if (phaseMachineRef.current === null) phaseMachineRef.current = new PlayPhaseMachine();
  const rendererRef = useRef<Renderer | null>(null);
  // W5 T13 (A9) fix: the mount's async initPixiRenderer promise. The start click
  // may fire before init resolves (the atlas load is opportunistic + the 5 s
  // abort bound); startGame defers onto this promise instead of throwing on a
  // null renderer.
  const rendererReadyRef = useRef<Promise<import("../../engine/renderer-pixi.js").PixiRenderer> | null>(null);
  const chartRef = useRef<Beatmap | null>(null);
  const benchmarkRef = useRef(false);
  const perfRef = useRef<PerfMonitor | null>(null);
  const clockRef = useRef<AudioClock | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  // W3 T26: the E2E analyser on the master gain (null outside E2E builds / before startGame).
  const analyserRef = useRef<AnalyserNode | null>(null);
  // One reusable float buffer — analyserRms is polled per frame, so it must not allocate.
  const analyserBufRef = useRef<Float32Array<ArrayBuffer> | null>(null);
  const rafRef = useRef(0);
  const timerRef = useRef<number | undefined>(undefined); // countdown chain
  const onResizeRef = useRef<(() => void) | null>(null); // W3 T19 (B2): runMount's resize handler (cleanup scope)
  const onEscapeRef = useRef<((e: KeyboardEvent) => void) | null>(null); // W3 T19 (B2)
  const onVisibilityRef = useRef<(() => void) | null>(null); // W3 T19 (B2)
  const onKeyRef = useRef<((e: KeyboardEvent) => void) | null>(null);
  const onKeyUpRef = useRef<((e: KeyboardEvent) => void) | null>(null);
  const engineRef = useRef<GameEngine | null>(null);
  const heldLanesRef = useRef<Set<number>>(new Set()); // W2 T17: lanes with key down; blur flushes releases
  const mobileLaneInputRef = useRef<MobileLaneInput | null>(null);
  const mobileHeldLanesRef = useRef<Set<number>>(new Set());
  const activeTimers = useRef(new Set<number>()); // key-flash timeout ids
  const mountedRef = useRef(true); // false after unmount — aborts startGame's await chain
  const pauseCtlRef = useRef<SoloPauseController | null>(null);
  if (pauseCtlRef.current === null) pauseCtlRef.current = new SoloPauseController();
  const pairKeeperRef = useRef<ClockPairKeeper | null>(null); // D21: lifecycle invalidation + e2e pairSampledAt
  const inputProbeBufferRef = useRef<InputProbeEntry[]>([]); // D21 real-input mapping probe (E2E builds)
  const dtsRef = useRef<number[]>([]); // W3 T15 (A5) claim 2: hit-event dt collection (E2E builds)
  // W3 T16 (A6): THE single [perf] report emitter, created with the frame loop (it closes over the
  // run's PerfMonitor + reportLogged guard). Natural freeze calls it with "natural"; the E2E
  // __w2.forcePerfReport() hook calls it with "forced". One emitter, one log contract.
  const perfReportRef = useRef<((completion: "natural" | "forced") => void) | null>(null);
  const audioSourceRef = useRef<AudioSource>({ kind: "clickTrack" }); // resolved at mount: real .webm vs click track
  const libraryAudioBytesRef = useRef<ArrayBuffer | null>(null); // W3 T19 (B2): verified stored audio for ?libraryChartId
  const resyncRef = useRef<ResyncController | null>(null); // A11 resync machine (T7); created next to pauseCtlRef
  if (resyncRef.current === null) resyncRef.current = new ResyncController();
  // A11 shared handler body: the 2 s poll and the __w2.simulateDeviceChange E2E hook both run
  // this ONE function (review P0: page-level continuity is proven by the hook, not units).
  // Returns true when the alignment-lost verdict entered the recovery pause; false on
  // alignment-ok. Gated on "aligned" + "playing" — the resync table throws otherwise, so the
  // raw poll must not dispatch blindly.
  const resyncCheckRef = useRef<{
    run: (fakeJump?: boolean) => Promise<boolean>;
  } | null>(null);
  if (resyncCheckRef.current === null) {
    resyncCheckRef.current = {
      run: (fakeJump = false): Promise<boolean> => {
        const resync = resyncRef.current!;
        const clock = clockRef.current;
        if (!clock) return Promise.resolve(false);
        if (resync.current !== "aligned") return Promise.resolve(false);
        if (phaseRef.current !== "playing") return Promise.resolve(false);
        const chartBefore = clock.chartTimeMs();
        const wallBefore = performance.now(); // declared measurement interval (review P0)
        resync.dispatch("device-change"); // aligned → resyncing (legal only from aligned)
        return new Promise((resolve) => {
          requestAnimationFrame(() => {
            const wall = performance.now() - wallBefore;
            const jump = fakeJump ? 500 : 0; // fakeJump simulates a discontinuous chart reading
            const chartAfter = clock.chartTimeMs() + jump;
            const ok = Number.isFinite(chartAfter) &&
              chartAfter >= chartBefore &&
              Math.abs(chartAfter - chartBefore - wall) <= 100;
            if (ok) resync.dispatch("alignment-ok"); // resyncing → aligned — stay playing
            else resync.dispatch("alignment-lost"); // resyncing → recovery-paused
            if (ok) {
              setDeviceToast(true); // latency may have shifted — still hint recalibrate
              resolve(false);
            } else {
              enterPause("recovering"); // flush-then-freeze (D7 ordering) into the recovery phase
              resolve(true);
            }
          });
        });
      },
    };
  }

  const applyPhase = (p: PlayPhase): void => {
    const machine = phaseMachineRef.current!; // always constructed above
    machine.to(p); // throws on illegal — bugs surface immediately (A12)
    phaseRef.current = machine.current; // sync bridge for non-React closures (the ONE direct write)
    setPhase(p);
  };

  // 3-2-1 countdown (wall-clock, solo form) shared by start and resume — T8 mechanics
  const runCountdown = (onDone: () => void): void => {
    applyPhase("countdown");
    setCountdown(3);
    let remaining = 3;
    const tick = (): void => {
      if (!mountedRef.current) return; // timer fired after unmount — do nothing
      remaining -= 1;
      if (remaining > 0) {
        setCountdown(remaining);
        timerRef.current = window.setTimeout(tick, 1000);
        return;
      }
      onDone();
    };
    timerRef.current = window.setTimeout(tick, 1000);
  };

  // blur / visibilitychange → hidden while playing: flush held-lane releases FIRST,
  // then freeze clock, record position once, show overlay (Review Focus 4, W2 T17).
  // W3 T7 (A11): extracted into enterPause(target) — the flush-then-freeze order
  // (flushHeldLanesBeforePause → clock.pause() → record → applyPhase(target)) is unchanged;
  // target selects the post-pause phase: "paused" for user/blur pause, "recovering" for
  // device-change / AudioContext-interruption recovery.
  const enterPause = (target: "paused" | "recovering" | "context-lost"): void => {
    if (phaseRef.current !== "playing") return;
    const clock = clockRef.current;
    const engine = engineRef.current;
    if (!clock) return;
    // I-1 (T7 fix round 2): context-lost does NOT pause the audio clock or pauseCtl;
    // it only switches the phase and invalidates the pair-keeper. Input stays enabled
    // and judgements remain server-authoritative; the round deadline is NOT extended.
    const isContextLost = target === "context-lost";
    flushHeldLanesBeforePause({
      heldLanes: heldLanesRef.current,
      releaseAt: (lane) => {
        if (!engine || engine.isFrozen()) return;
        engine.release(lane, clock.chartTimeAt(asPerfMs(performance.now()))); // input-domain time, pre-pause
        store.set(engine.snapshot());
      },
      pause: () => {
        pairKeeperRef.current?.invalidate(); // D21 round 5 P0-1: BEFORE clock.pause() — no stale pair survives suspend
        // DUELBEAT: clear all key-beam illumination on pause
        const r = rendererRef.current as import("../../engine/renderer-pixi.js").PixiRenderer | null;
        r?.setActiveLanes([]);
        setActiveLanes([]);
        if (!isContextLost) {
          clock.pause(); // T7: freezes chartTime/playbackPosition — never throws
          const pausedAt = clock.chartTimeMs(); // frozen value, not a live reading
          pauseCtlRef.current?.pause(pausedAt);
        }
        applyPhase(target); // always transition to the target phase; clock is only paused for non-context-lost
      },
    });
  };
  const pauseGame = (): void => enterPause("paused");

  const resumeGame = (): void => {
    // W3 T7 (A11): resume accepts BOTH "paused" (user pause) and "recovering" (device-change /
    // interruption recovery) — both render the resume overlay; data-testid distinguishes them.
    // "context-lost" is a DETOUR (the audio clock never stopped) — resuming it goes straight
    // to playing without re-starting the clock.
    if (phaseRef.current !== "paused" && phaseRef.current !== "recovering" && phaseRef.current !== "context-lost") return;
    const clock = clockRef.current;
    if (!clock) return;
    const at = pauseCtlRef.current?.pausedAtMs ?? 0;
    // A11: user-resume is dispatched BEFORE the 3-2-1 (recovery-paused → resyncing is legal
    // only from recovery-paused; it must NOT run from "paused" — user pause stays off-machine)
    const fromRecovery = phaseMachineRef.current!.current === "recovering";
    const fromContextLost = phaseMachineRef.current!.current === "context-lost";
    if (fromRecovery) resyncRef.current!.dispatch("user-resume");
    setResuming(true);
    runCountdown(() => {
      // context-lost: the audio clock never stopped (A7/C4), so there is nothing to
      // re-anchor — skip clock.start() and just return to playing.
      if (!fromContextLost) {
        clock.start(at);
        pairKeeperRef.current?.invalidate(); // D21 round 5 P0-1: after clock.start() (resume path)
        pauseCtlRef.current?.clear();
      }
      setResuming(false);
      applyPhase("playing");
      if (fromRecovery) resyncRef.current!.dispatch("alignment-ok"); // resyncing → aligned
    });
  };

  // renderer + debug hook at mount: dataset.webglReady must be set BEFORE any click/await (B6 contract)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      console.warn("[play] mount effect: canvas ref null — bailing before any work");
      return;
    }
    mountedRef.current = true; // re-arm on (Strict Mode) remount
    const params = new URLSearchParams(window.location.search);
    const benchmark = params.get("chart") === "benchmark";
    const fixtureAudio = params.get("fixtureAudio");
    // DUELBEAT S0: ?song=<poolId> selects a bundled pool chart (the /play entry from
    // the S0 main menu). It is the HIGHEST chart precedence — a S0 pick beats
    // benchmark/default. The audio is the pool slot's own .webm, NOT the click track.
    const songId = params.get("song");
    const songSlot = songId !== null ? poolSlot(songId) : undefined;
    if (songId !== null && songSlot === undefined) {
      console.error(`[play] unknown ?song= pool id: ${songId}`);
      setStartError(`Unknown song: ${songId}`);
      console.warn("[play] mount effect: bad-song early-return");
      return; // no renderer / __w2 / listeners on the bad-song branch
    }
    // W3 T2 (T15)/T20 source precedence (chart-source.ts) — one resolver, not two param reads:
    //   chart: benchmark > default w1 (the W2 ?import sessionStorage path was removed in T20 —
    //          /import now stores via the T18 library store and links ?libraryChartId below)
    //   audio: fixtureAudio > click track
    // ?fixtureAudio=<name> pairs /songs/<name>.webm with a chart from ANOTHER source (T15 claim 2
    // runs the long.osu chart through /import + long.webm here; A6 pairs the benchmark chart with
    // long audio). The name is validated BEFORE any URL join; production builds cannot select it.
    const sourceParams = { benchmark, fixtureAudio };
    const chartSource = resolveChartSource(sourceParams);
    const audioSource = resolveAudioSource(sourceParams, { fixtureEnabled: FIXTURE_PARAMS_ENABLED });
    if (audioSource.kind === "fixture" && !isSafeFixtureName(audioSource.name)) {
      console.error(`[play] refusing unsafe fixtureAudio source: /songs/${audioSource.name}.webm`);
      setStartError(`Could not load the audio fixture: ${audioSource.name}`);
      console.warn("[play] mount effect: unsafe-fixture early-return");
      return; // no renderer / __w2 / listeners on the unsafe branch
    }
    audioSourceRef.current = audioSource;
    // W3 T19 (B2): the ?libraryChartId branch (highest chart-source precedence per the
    // documented order in chart-source.ts) resolves the stored chartJson + verified audio
    // bytes from the T18 store. It is async, so it wraps the shared mount body (renderer,
    // __w2, listeners, frame loop) which runs once the source is settled. On missing/corrupt
    // state the record is marked damaged (review P0) and the inline error renders — no
    // renderer, __w2, or listeners attach on that path.
    const libraryChartId = params.get("libraryChartId");
    // Task 7 (shared-app handoff): ride the global ambient stage's ONE WebGL
    // context instead of building a second `Application`. Await the shared app
    // BEFORE initPixiRenderer so the renderer builds its scene graph into the
    // stage's one renderer; on rejection (ambient stage unmounted mid-`await`)
    // fall back to the owned-app path (still one context, still works). The
    // cleanup below `resume()`s the ambient stage + `dispose()`s the renderer
    // (which removes this page's display objects from the shared stage when
    // `sharedApp` was used).
    let sharedRef: SharedPixi | null = null;
    let sharedApp: import("pixi.js").Application | undefined;
    const runMount = async (resolvedLibraryChart: Beatmap | null, libraryAudio: ArrayBuffer | null): Promise<void> => {
    try {
      sharedRef = await whenSharedPixiReady();
      if (!mountedRef.current) return; // unmounted mid-`await` — no attach; cleanup resumes ambient
      // W8 context-loss guard (2026-12-24, firefox w3-timing trace 10):
      // the ambient stage's WebGL context may have been lost + auto-restored
      // between /import and /play (Firefox LRU eviction, pixi #6494 probe
      // context). GlContextSystem.handleContextLost only re-arms extensions
      // for FORCED loss (_contextLossForced); a real browser-initiated loss
      // leaves the shared renderer's pipelines/shaders invalid — the shared-app
      // path in initPixiRenderer then hangs and webglReady never lands.
      // If the context is currently lost, fall back to the owned-app path
      // (fresh context on the play canvas) instead of riding the damaged shared
      // renderer.
      const sharedRendererCtx = sharedRef.app.renderer as
        | { gl?: { isContextLost?: () => boolean } }
        | undefined;
      if (sharedRendererCtx?.gl?.isContextLost?.()) {
        console.warn("[play] shared app GL context is lost — falling back to owned app");
        sharedRef = null;
      } else {
        sharedRef.pause(); // stops the ambient rAF + hides ambientRoot (Blocker 4)
        sharedApp = sharedRef.app;
        // T7 fixup (C-1): the ambient stage's `pause()` already flips
        // `data-active-scene` to "play" (the e2e @complete row's gate).
        // No extra `attach()` needed — the renderer's `buildScene()` parents
        // `sceneRoot` under `sharedSceneRoot` when `sharedPixi` is supplied.
      }
    } catch {
      // Ambient stage unmounted while we were awaiting — the owned-app fallback
      // is the default; `sharedApp` stays undefined.
      sharedRef = null;
    }
    // DUELBEAT S0 precedence: library > ?song pool slot > benchmark > default.
    // ?song's audio is the slot's own .webm (not the click track), so mark the
    // audio source "fixture" with the pool slot's audioName when ?song won.
    let chart: Beatmap;
    if (resolvedLibraryChart !== null) {
      chart = resolvedLibraryChart; // W3 T19 (B2): the ?libraryChartId branch won — highest precedence
      libraryAudioBytesRef.current = libraryAudio; // startGame decodes THESE bytes, not the click track
    } else if (songSlot !== undefined) {
      chart = songSlot.chart; // DUELBEAT S0: the ?song pool slot won — its bundled .osu chart
      // Route the audio to /songs/<audioName>.webm (the pool slot's own track).
      audioSourceRef.current = { kind: "fixture", name: songSlot.audioName };
    } else {
      chart = parseBeatmap(chartSource.kind === "benchmark" ? benchChart : w1Chart);
    }
    // A7 (W3 T10): context loss takes the standard pause path — no second pause semantic.
    // onContextLost → enterPause("paused") (D7 flush-then-freeze ordering, as user pause).
    // onContextRestored → GL rebuild is renderer-internal; UI stays paused/resumable. The
    // restored context has no texture, and renderer.initGL() re-armed the atlas load, so we
    // re-invoke initAtlas() here to re-fetch + re-upload it — initAtlas stays idempotent via
    // atlasInitStarted (cannot double-fetch) and a failed re-fetch degrades to the permanent
    // code-drawn path (T13's 5 s timeout) rather than hanging.
    // Held-lanes were flushed at pause (heldLanesRef cleared); a still-held key re-syncs
    // ONLY through normal input semantics on its next event (a still-held key produces no
    // new keydown until re-pressed — no synthetic releases, no artificial keyup dispatch).
    // W3 T22 (B5): the renderer is constructed at mount (B6 requires webglReady before the
    // start click), so it takes the settings then; startGame re-applies the values it reads
    // so a settings edit between page load and the start click still lands this run.
    // W5 T7: the Pixi port is async (app.init is GL-backend work) — the renderer is a
    // REF that startGame (the first click) guarantees is filled, since the B6 contract
    // is "webglReady before any click", not "constructor at mount".
    const rendererRefLocal: { current: Renderer | null } = { current: null };
    const rendererInit = initPixiRenderer({
      canvas,
      chart,
      sharedApp, // Task 7: the ambient stage's ONE Application (or undefined → owned path)
      sharedPixi: sharedRef ?? undefined, // T7 fixup (C-1): the attach/detach seam — sceneRoot hosts under the stage's interactive scene-root so `data-active-scene` flips to "play"
      onProgress: setPreloadPct, // T11: real preload progress → "Preparing…" overlay
      presentation: {
        scrollSpeed: getSetting("scrollSpeed"),
        downscroll: getSetting("downscroll"),
        // W5 T17 fix round 1 (I-2): the mount-time init must match the
        // startGame re-apply (and the room path) so an M-04 edit made between
        // page load and the start click still lands.
        dividers: getSetting("dividers"),
        keyIndicators: getSetting("keyIndicators"),
        onContextLost: () => {
          // only a RUNNING game pauses; loss while paused/recovering/completed is renderer-internal
          // (phaseMachineRef is read-only here — the machine owns transitions; enterPause guards)
          // I-1: a lost GL context is its own terminal-ish phase, NOT a pause: the audio
          // clock is unaffected (C4), input stays enabled, the deadline is NOT extended.
          if (phaseMachineRef.current!.current === "playing") enterPause("context-lost");
        },
        // W5 T7 C: the restore re-init is renderer-internal (rearm re-uploads the
        // atlas through its own Assets cache — no page-side re-fetch needed); the
        // audio clock never stopped (C4), so no re-anchor.
      },
    });
    rendererReadyRef.current = rendererInit; // startGame defers onto this if the renderer is not ready
    void rendererInit.then((r) => {
      rendererRefLocal.current = r;
      rendererRef.current = r; // the shared ref the rest of the page reads through
      canvas.dataset.webglReady = "true"; // the B6 e2e gate — set ONLY after init resolves
      // T24 (R6): dev/test fixture route. When the ?hud=fixture route is active the
      // clock never starts (song time frozen at t=0), and the gaze / grayscale
      // visual fixtures are applied to the concrete Pixi renderer. The seam is
      // itself E2E-gated (no-op in production builds).
      if (fixtureMode) r.applyGazeAndGrayscale(gaze, gray);
    }).catch((err: unknown) => {
      // Mark the canvas failed so e2e races ready/failed (fails in 20 s, not 3 min).
      canvas.dataset.webglFailed = "true";
      if (err instanceof UnsupportedGraphicsError) {
        // T8: the probe said WebGL is unavailable — swap the canvas + playfield for the
        // <UnsupportedDevice/> alert (a11y role="alert", Back-to-library button).
        console.error("[play] WebGL unsupported — showing UnsupportedDevice", err.cause);
        setGraphicsUnsupported(true);
      } else {
        // Other init failure — the start gate stays disabled (the page's enable logic reads
        // the same webglReady attribute, so nothing renders and no unhandled rejection)
        console.error("[play] Pixi init failed — renderer unavailable", err);
      }
    });
    rendererRef.current = null; // overwritten by the .then above once init resolves
    // PerfMonitor created INSIDE the mount effect (stable for the effect's lifetime),
    // never at component scope — React re-renders driven by snapshot updates would
    // otherwise reset the metrics every frame (p95 would be garbage).
    const perf = new PerfMonitor();
    // W5 T7: the renderer ref is filled by the initPixiRenderer promise above
    // (the constructor is sync; the GL backend is async — webglReady is set
    // in the .then, NOT here, since the renderer is not usable until then).
    chartRef.current = chart;
    benchmarkRef.current = benchmark;
    perfRef.current = perf;
    // I3: live-game debug hook is a timing side-channel for any XSS on this origin.
    // Dev builds get it; production builds only when explicitly opted in — the
    // Playwright webServer sets NEXT_PUBLIC_E2E=1 (inlined at `pnpm build`, since its
    // webServer runs `pnpm build && pnpm start`). Vercel builds leave it unset → absent.
    if (DEBUG_SURFACE_ENABLED) {
      window.__w2 = {
        chartTimeMs: () => {
          if (!clockRef.current) throw new Error("__w2.chartTimeMs: clock not created yet");
          return clockRef.current.chartTimeMs();
        },
        playbackPositionMs: () => {
          if (!clockRef.current) throw new Error("__w2.playbackPositionMs: clock not created yet");
          return clockRef.current.playbackPositionMs();
        },
        // W3 T26: RMS at the master gain, PRE-DAC. Float domain — silence is ~0 (byte-domain
        // samples centre near 128 and would read ~128 at silence; review P0).
        analyserRms: () => {
          const analyser = analyserRef.current;
          if (!analyser) throw new Error("__w2.analyserRms: analyser not created yet (startGame has not run)");
          let buf = analyserBufRef.current;
          if (buf === null || buf.length !== analyser.fftSize) {
            buf = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
            analyserBufRef.current = buf;
          }
          analyser.getFloatTimeDomainData(buf);
          let sum = 0;
          for (const v of buf) sum += v * v;
          return Math.sqrt(sum / buf.length);
        },
        // F11 (final review): the renderer's committed atlas outcome — see the type comment.
        atlas: () => (rendererRef.current as PixiRenderer | null)?.atlasState ?? null,
        phase: () => phaseRef.current,
        noteCount: () => chart.notes.length,
        ctxSnapshot: () => {
          const audioCtx = audioCtxRef.current;
          if (!audioCtx) return { currentTime: 0, baseLatency: 0, outputLatency: 0, tsContextTime: null, tsPerformanceTime: null };
          const ts = audioCtx.getOutputTimestamp?.() ?? null;
          return {
            currentTime: audioCtx.currentTime,
            baseLatency: audioCtx.baseLatency,
            outputLatency: audioCtx.outputLatency,
            tsContextTime: ts?.contextTime ?? null,
            tsPerformanceTime: ts?.performanceTime ?? null,
          };
        },
        // probePair runs the REAL samplePair against live ctx state (round 4: the e2e must verify
        // fallback SELECTION, not just raw residuals — one consistent accept/reject contract)
        probePair: () => {
          const audioCtx = audioCtxRef.current;
          if (!audioCtx) return { source: "fallback", residualMs: null, reason: "missing-timestamp" as const };
          // ONE clock snapshot for the whole probe (round 10 P2-7 + round 11 P2-18): the diagnostic
          // residual and the samplePair call MUST use the same captured currentTime.
          const ts = audioCtx.getOutputTimestamp?.() ?? null;
          // AudioTimestamp fields are optional (lib.dom) — normalize so the reader type
          // matches samplePair's contract (incomplete readings fall back inside samplePair)
          const reading = ts && ts.performanceTime !== undefined && ts.contextTime !== undefined
            ? { performanceTime: ts.performanceTime, contextTime: ts.contextTime }
            : null;
          const perfNow = performance.now();
          const ctxNow = audioCtx.currentTime; // captured ONCE, used for both paths
          const lat = { baseLatencySeconds: audioCtx.baseLatency, outputLatencySeconds: audioCtx.outputLatency };
          // Validate BOTH latency components before computing any residual (round 10 P2-7):
          // a partial sum (one valid, one invalid) is NEVER reported as a residual — it would
          // be fabricated, not a measurement.
          const base = lat.baseLatencySeconds, out = lat.outputLatencySeconds;
          const latOk = base !== undefined && Number.isFinite(base) && base >= 0 && out !== undefined && Number.isFinite(out) && out >= 0;
          const pair = samplePair(audioCtx, perfNow, () => reading, lat, { currentTime: ctxNow }); // round 11 P2-18: pass snapshot
          let residualMs: number | null = null;
          let reason: ProbePairResult["reason"];
          if (!reading) {
            reason = "missing-timestamp";
          } else if (!latOk) {
            reason = "invalid-latency"; // residualMs stays null — no fabricated partial sum
          } else {
            // Only now is the residual valid: both latency components present; same ctxNow as samplePair
            residualMs = (ctxNow - (reading.contextTime + (perfNow - reading.performanceTime) / 1000 + base! + out!)) * 1000;
            if (pair.source === "getOutputTimestamp") reason = "accepted";
            else reason = "residual-guard"; // conversion available but rejected by the 25 ms guard
          }
          return { source: pair.source, residualMs, reason };
        },
        pairSampledAt: () => {
          const keeper = pairKeeperRef.current;
          if (!keeper) return 0;
          return keeper.get(performance.now()).sampledAt;
        },
        // W3 T15 (A5) claim 2: the committed fixture map (long.osu, 562 notes) and the dt of every
        // hit this run produced (the judge wrapper below collects them), plus raw AudioContext
        // suspend/resume so the standing suite can freeze the real audio clock.
        notes: () => chart.notes.map((n) => ({ t: n.t, lane: n.lane, d: n.d })),
        score: () => store.getSnapshot()?.score ?? 0,
        dts: () => dtsRef.current.slice(),
        suspend: async () => {
          const audioCtx = audioCtxRef.current;
          if (audioCtx) await audioCtx.suspend();
        },
        resume: async () => {
          const audioCtx = audioCtxRef.current;
          if (audioCtx) await audioCtx.resume();
        },
        inputErrorLog: () => inputProbeBufferRef.current.map((x) => ({ ...x })),
        // W3 T7 (A11) E2E hook: same handler body the 2 s poll runs — forced variant with an
        // optional fake latency jump. Returns true only when the alignment-lost verdict entered
        // the recovery pause; false on alignment-ok or when no check ran (already resyncing or
        // not playing). The continuity check + dispatch sequence is a pure function of clock +
        // resync machine, so both the poll and this hook drive ONE shared body.
        simulateDeviceChange: (fakeJump?: boolean) => resyncCheckRef.current?.run(fakeJump ?? false) ?? Promise.resolve(false),
        // W3 T16 (A6) E2E hook (T12 carry-over): emit the current report once with completion
        // "forced" and stop the loop. forcePerfReportRef is set only once the frame loop exists —
        // before that there is no perf sample to report, so the call is a no-op rather than a
        // fabricated all-zero report.
        forcePerfReport: () => {
          cancelAnimationFrame(rafRef.current);
          perfReportRef.current?.("forced");
        },
        appliedPresentation: () => {
          const r = rendererRefLocal.current;
          if (r === null) return { scrollSpeed: SCROLL_PX_PER_MS_DEFAULT, downscroll: false, visualOffsetMs: 0 };
          const px = r as import("../../engine/renderer-pixi.js").PixiRenderer;
          return { scrollSpeed: px.appliedPresentation.scrollSpeed, downscroll: px.appliedPresentation.downscroll, visualOffsetMs: px.appliedPresentation.visualOffsetMs };
        },
        // W5 T17 (M-04): the lane dividers / key indicators the renderer
        // resolved — the page's own readback of what is actually on screen.
        appliedVisual: () => {
          const r = rendererRefLocal.current as import("../../engine/renderer-pixi.js").PixiRenderer | null;
          if (r === null) return { dividers: true, keyIndicators: true };
          return { dividers: r.appliedPresentation.dividers, keyIndicators: r.appliedPresentation.keyIndicators };
        },
      };
    }
    const onResize = () => rendererRefLocal.current?.resize?.();
    onResizeRef.current = onResize;
    window.addEventListener("resize", onResize);
    window.addEventListener("blur", pauseGame); // tab/window blur while playing → pause (T10)
    // F-04: user-invokable pause. Its own listener — never routed through the lane key map.
    // Guards every phase: only playing→pause and paused→resume; idle/loading/countdown ignored
    // so Escape can never abort the start or resume 3-2-1.
    const onEscape = (e: KeyboardEvent): void => {
      if (e.repeat) return; // OS auto-repeat while held must not cycle pause↔resume
      if (e.key !== "Escape") return;
      if (phaseMachineRef.current!.current === "playing") pauseGame();
      else if (phaseMachineRef.current!.current === "paused" || phaseMachineRef.current!.current === "recovering") resumeGame();
    };
    window.addEventListener("keydown", onEscape);
    onEscapeRef.current = onEscape;
    const onVisibility = () => {
      if (document.visibilityState === "hidden") pauseGame();
    };
    onVisibilityRef.current = onVisibility;
    document.addEventListener("visibilitychange", onVisibility);
    }; // end runMount — the shared mount body is now callable for any resolved chart source
    // W3 T19 (B2): dispatch by source. ?libraryChartId (highest precedence) resolves the
    // stored chartJson + verified audio bytes from the T18 store (ASYNC — IndexedDB read);
    // on missing/corrupt state it marks the record damaged (review P0) and renders the inline
    // import-error UI instead of a renderer. The non-library path calls runMount straight-line
    // (zero awaits — B6's renderer-readiness ordering is unchanged).
    if (libraryChartId) {
      void (async () => {
        // F1 (final review): verify the chart body BEFORE parsing it. loadVerifiedChart
        // re-hashes chartJson against chartHash and flips the record to damaged on a
        // mismatch — a tampered-but-parseable chartJson must not reach the renderer.
        const rec = await loadVerifiedChart(libraryChartId);
        const loaded = rec.ok ? await loadVerifiedAudio(libraryChartId) : null;
        if (!rec.ok || !loaded || !loaded.ok) {
          setLibraryError(true); // missing/corrupt/damaged → inline import-error UI
          console.error("[play] library store read failed, libraryChartId=" + libraryChartId, { recOk: rec.ok, loadedOk: loaded ? loaded.ok : null });
          return; // no renderer / __w2 / listeners on the error branch
        }
        if (!mountedRef.current) return; // unmounted mid-store-read
        let resolved: Beatmap;
        try {
          resolved = parseBeatmap(JSON.parse(rec.chart.chartJson));
        } catch (err) {
          // loadVerifiedChart already re-hashed + JSON.parse'd successfully, so this
          // catch is belt-and-braces: a parse failure after verification means
          // parseBeatmap itself threw — flip to damaged and show the library error.
          console.error("[play] verified chartJson failed to parse:", err);
          setLibraryError(true);
          return;
        }
        if (!mountedRef.current) return; // unmounted mid-parse
        await runMount(resolved, loaded.bytes);
        // Task 7: the async library path may finish after this effect's cleanup
        // already ran; the mountedRef guard right before the runMount call (no
        // await between them) prevents that late mount, so no listener leak.
      })();
      // The run-scoped listeners attached inside runMount are detached by the effect cleanup
      // below (it runs regardless of which source resolved the chart).
      // ponytail: on the async library path runMount may finish after this effect's cleanup
      // already ran; the mountedRef guard right before the runMount call (no await between
      // them) prevents that late mount, so no listener leak on the async path.
    } else {
      void runMount(null, null);
    }
    return () => {
      mountedRef.current = false; // abort startGame's in-flight awaits before tearing down
      cancelAnimationFrame(rafRef.current);
      if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
      if (onKeyRef.current) window.removeEventListener("keydown", onKeyRef.current);
      if (onKeyUpRef.current) window.removeEventListener("keyup", onKeyUpRef.current);
      if (onResizeRef.current) window.removeEventListener("resize", onResizeRef.current);
      window.removeEventListener("blur", pauseGame);
      if (onEscapeRef.current) window.removeEventListener("keydown", onEscapeRef.current);
      if (onVisibilityRef.current) document.removeEventListener("visibilitychange", onVisibilityRef.current);
      for (const t of activeTimers.current) window.clearTimeout(t); // key-flash timers must not outlive the effect
      activeTimers.current.clear();
      clockRef.current?.stop(); // teardown path — the only place stop() is used (T10)
      const audioCtx = audioCtxRef.current;
      audioCtxRef.current = null;
      if (audioCtx && audioCtx.state !== "closed") void audioCtx.close();
      // Task 7: resume the ambient stage BEFORE disposing the renderer so the
      // ambient root's `visible` is restored + the rAF loop restarted. Then
      // dispose the renderer (which removes this page's display objects from
      // the shared stage when `sharedApp` was used; owned-app path destroys
      // its own app as before).
      if (sharedRef !== null) {
        // T7 fixup (C-1): detach the interactive scene-root from the ambient
        // stage BEFORE disposing the renderer — `detach()` empties
        // `sharedSceneRoot.children` + flips `data-active-scene` back to "none".
        // The renderer's `dispose()` then removes `sceneRoot` from
        // `sharedHost` (which is `sharedSceneRoot` when `sharedPixi` was supplied).
        sharedRef.detach();
        sharedRef.resume();
      }
      rendererRef.current?.dispose(); // release GL program/buffer before nulling the ref
      clockRef.current = null;
      rendererRef.current = null;
      chartRef.current = null;
      libraryAudioBytesRef.current = null; // W3 T19 (B2): stored bytes are run-scoped
      perfRef.current = null;
      perfReportRef.current = null; // the emitter closes over the run's PerfMonitor — do not outlive the effect
      engineRef.current = null;
      heldLanesRef.current = new Set();
      mobileLaneInputRef.current = null;
      mobileHeldLanesRef.current.clear();
      analyserRef.current = null;
      analyserBufRef.current = null;
      delete window.__w2;
    };
  }, [store]);

  // W2 T12 + W3 T7 (A11): output-device change detection — poll observe() every 2 s while
  // playing. POLL-FALLBACK RATIONALE: no reliable cross-browser output-device-change event
  // exists (sinkchange is Chromium-only and best-effort), so the 2 s poll is retained and
  // subsumed into the A11 resync state machine: the poll only probes from "aligned",
  // coalesces repeats while a check is in flight, and a detected change runs the declared
  // continuity measurement (|ΔchartTime − Δwall| ≤ 100 ms across one frame, no NaN, no
  // backwards jump) — ok → alignment-ok (stay playing, hint recalibrate), lost → recovery
  // pause. sinkchange stays best-effort: it only marks the detector dirty.
  useEffect(() => {
    if (phase !== "playing") return;
    const audioCtx = audioCtxRef.current;
    if (!audioCtx) return;
    const detector = new DeviceChangeDetector(() => audioCtx.outputLatency);
    const onSink = (): void => detector.markDirty();
    audioCtx.addEventListener?.("sinkchange", onSink);
    let checkInFlight = false;
    const resync = resyncRef.current!;
    const check = resyncCheckRef.current!;
    const id = window.setInterval(() => {
      if (checkInFlight || resync.current !== "aligned") return; // coalesce + skip resyncing/recovery states
      if (!detector.observe()) return; // no device change detected
      checkInFlight = true;
      void check.run(false).finally(() => { checkInFlight = false; });
    }, 2000);
    return () => {
      window.clearInterval(id);
      audioCtx.removeEventListener?.("sinkchange", onSink);
      setDeviceToast(false); // clear the toast on cleanup
    };
  }, [phase]);

  // click-to-start: AudioContext is created INSIDE this handler (autoplay policy)
  const startGame = async (): Promise<void> => {
    if (phaseRef.current !== "idle") return; // defensive second clicks (e2e) are no-ops
    setStartError(null); // clear any prior failure before this attempt
    applyPhase("loading");
    try {
      const audioCtx = new AudioContext();
      audioCtxRef.current = audioCtx;
      await audioCtx.resume(); // user gesture from the click unlocks playback
      if (!mountedRef.current) return; // unmounted mid-await: cleanup already closed the ctx
      const storedBytes = libraryAudioBytesRef.current; // W3 T19 (B2): ?libraryChartId decodes verified stored bytes
      const audioData = storedBytes ?? await (async () => {
        const res = await fetch(audioSourceRef.current.kind === "fixture" ? `/songs/${audioSourceRef.current.name}.webm` : "/audio/click-track.wav");
        if (!res.ok) throw new Error(`Could not load the audio track (HTTP ${res.status})`);
        return res.arrayBuffer();
      })();
      if (!mountedRef.current) return;
      const buffer = await audioCtx.decodeAudioData(audioData); // "Preparing…" while decoding
      if (!mountedRef.current) return; // never schedule the countdown on a dead page
      const chart = chartRef.current;
      const perf = perfRef.current;
      if (!chart || !perf) throw new Error("play page not initialized");
      // W5 T13 (A9): the mount's initPixiRenderer may still be settling (the
      // atlas load is opportunistic; the 5 s abort bound delays the "full"
      // tier). Defer the start onto the promise instead of throwing on a null
      // renderer — a click that lands before init resolves now starts the run
      // once the renderer is ready, not fail with "play page not initialized".
      if (rendererRef.current === null) {
        if (rendererReadyRef.current === null) throw new Error("play page not initialized");
        await rendererReadyRef.current;
      }
      if (rendererRef.current === null) throw new Error("play page not initialized");
      const renderer = rendererRef.current;
      // W3 T22 (B5): settings read ONCE here, at run start. Presentation opts are re-applied
      // to the mount-time renderer; volumes shape the audio graph built just below; and the
      // keybind map is resolved once and shared by judging, held-lane tracking and the
      // input-latency probe (they must agree on what counts as a lane key).
      const presentation = { intensity: "full" as const, scrollSpeed: getSetting("scrollSpeed"), downscroll: getSetting("downscroll"), visualOffsetMs: getSetting("visualOffsetMs"), dividers: getSetting("dividers"), keyIndicators: getSetting("keyIndicators") };
      renderer.setPresentation?.(presentation);
      const volumes = {
        master: getSetting("masterVolume"),
        music: getSetting("musicVolume"),
        sfx: getSetting("sfxVolume"),
      };
      const laneMap = lanesToKeyMap(getSetting("keybinds").lanes);
      // master gain sits between every source and ctx.destination; the song feeds musicGain
      // (SFX gain is wired but unfed — no SFX sources exist yet, spec §4 B5)
      const masterGain = audioCtx.createGain();
      masterGain.gain.value = volumes.master;
      masterGain.connect(audioCtx.destination);
      // W3 T26: the E2E analyser tap, PRE-DAC (parallel branch off the master gain — it adds
      // no path to the destination, so playback is untouched). Same predicate as the `__w2`
      // surface above: an extra AnalyserNode is a timing side-channel to production, so it
      // exists exactly where `__w2.analyserRms()` can be called.
      if (DEBUG_SURFACE_ENABLED) {
        const analyser = audioCtx.createAnalyser();
        masterGain.connect(analyser);
        analyserRef.current = analyser;
      }
      const musicGain = audioCtx.createGain();
      musicGain.gain.value = volumes.music;
      musicGain.connect(masterGain);
      const sfxGain = audioCtx.createGain();
      sfxGain.gain.value = volumes.sfx;
      sfxGain.connect(masterGain);
      const pairKeeper = new ClockPairKeeper(audioCtx, {
        // lib.dom types AudioTimestamp fields as optional; incomplete readings fall back (§4.1)
        readOutputTimestamp: () => {
          const t = audioCtx.getOutputTimestamp();
          return t.performanceTime !== undefined && t.contextTime !== undefined
            ? { performanceTime: t.performanceTime, contextTime: t.contextTime }
            : null;
        },
        readLatency: () => ({ baseLatencySeconds: audioCtx.baseLatency, outputLatencySeconds: audioCtx.outputLatency }), // D21: pair conversion only — both components
      });
      pairKeeperRef.current = pairKeeper;
      inputProbeBufferRef.current = [];
      dtsRef.current = [];
      const clock = new AudioClock(audioCtx, pairKeeper);
      clock.setOutput(musicGain); // T22: the song feeds the music gain, not ctx.destination directly
      clock.load(buffer, asAudioOffsetMs(chart.song.audioOffsetMs));
      clockRef.current = clock;
      const engine = new GameEngine({
        chart,
        clock,
        renderer,
        perf,
        deviceCalibrationOffsetMs: loadCalibration(),
      });
      store.set(engine.snapshot()); // HUD shows 0s once the game is built
      // T23: push the first snapshot into the BitmapText HUD (concrete Pixi
      // method — `updateHUD` is not on the frozen Renderer interface).
      (rendererRef.current as import("../../engine/renderer-pixi.js").PixiRenderer | null)?.updateHUD(engine.snapshot()!);
      engineRef.current = engine;
      heldLanesRef.current = new Set();

      // D21 lifecycle invalidation (round 5 P0-1): a pair sampled before a suspension
      // must never map inputs after it (suspended time breaks the perf↔ctx linear
      // extrapolation). AudioContext statechange (both directions) and visibilitychange
      // invalidate the pair keeper.
      const onCtxStateChange = (): void => {
        pairKeeper.invalidate();
        // W3 T7 (A11): AudioContext statechange away from "running" while playing is an
        // interruption — dispatch into the recovery machine, then enter the recovery pause.
        // enterPause's phase guard makes re-entry from the recovery-paused state a no-op,
        // so the repeated "interruption" self-loop is safe.
        if (audioCtx.state !== "running" && phaseMachineRef.current!.current === "playing") {
          resyncRef.current!.dispatch("interruption"); // legal from aligned, resyncing, and recovery-paused
          enterPause("recovering");
        }
      };
      audioCtx.addEventListener?.("statechange", onCtxStateChange);
      const onVisibilityForPair = (): void => {
        pairKeeper.invalidate(); // hidden or visible: re-sample so suspended time never enters extrapolation
      };
      document.addEventListener("visibilitychange", onVisibilityForPair);

      // 3-2-1 countdown (wall-clock, solo form), then AudioClock.start(0)
      runCountdown(() => {
        clock.start(0);
        pairKeeper.invalidate(); // after clock.start() (start path — round 5 P0-1)
        applyPhase("playing");
        // T24 (R6): the ?hud=fixture route freezes song time + state at a named
        // fixture. Pausing the clock right after start pins chartTime at 0, so
        // the frame loop re-renders one deterministic frame (no notes due, no
        // misses, HUD + gaze rings + grayscale all stable). E2E-only — the
        // fixture props are only set on the ?hud=fixture branch.
        if (fixtureMode) clock.pause();
        // Per-event probe state: the handler's inputChartTime closure records the EXACT
        // pair it mapped through, and the onKey wrapper's recorder reads that same pair
        // (one keeper.get per event, shared by conversion and recorder — round 9 P1-2).
        const probeRef: { pairUsed: ClockPair | null } = { pairUsed: null };
        const rawKey = createKeyHandler({
          inputChartTime: (ts) => {
            const pair = pairKeeperRef.current!.get(performance.now()); // D21: exact pair at mapping time
            probeRef.pairUsed = pair; // recorder measures the EXACT mapped pair
            return clock.chartTimeAt(asPerfMs(ts), pair);
          },
          lanes: laneMap, // T22: settings keybinds — the SAME map the telemetry sites below use
          engine: {
            // wrap judge: emit snapshot at keydown so HUD updates without waiting a frame (§2.3)
            isFrozen: () => engine.isFrozen(),
            judge: (lane, time) => {
              engine.judge(lane, time);
              store.set(engine.snapshot());
              // A5 claim 2 (T15): collect the dt of every HIT this run produced. The snapshot the
              // engine just published carries exactly this call's events (emit slices its own list),
              // so the loop records this hit only — no second judging path, no stale-flash read.
              for (const ev of engine.snapshot().events) {
                if (ev.type === "hit") dtsRef.current.push(ev.dt);
              }
            },
          },
          onAccepted: (lane) => {
            heldLanesRef.current.add(lane); // W2 T17: track held lanes for blur flush
            setActiveLanes((cur) => {
              const next = cur.includes(lane) ? cur : [...cur, lane];
              // DUELBEAT: feed pressed lanes to the renderer for key-beam illumination
              const r = rendererRef.current as import("../../engine/renderer-pixi.js").PixiRenderer | null;
              r?.setActiveLanes(next);
              return next;
            });
            // DUELBEAT: key-beam illumination. A tap (key released within FLASH_MS) clears
            // the lane after the flash. A HOLD (key still physically down past FLASH_MS)
            // keeps the beam lit until onKeyUp clears it — otherwise a held note's lane
            // visually "disappears like a tap" ~120ms in. The timer therefore only removes
            // the lane if it is no longer in heldLanesRef (i.e. the key already came up).
            const flashId = window.setTimeout(() => {
              activeTimers.current.delete(flashId); // fired timers leave the set — only pending ids accumulate (cleanup only needs those)
              if (heldLanesRef.current.has(lane)) return; // still held → keep the beam; keyup will clear
              setActiveLanes((cur) => {
                const next = cur.filter((l) => l !== lane);
                const r = rendererRef.current as import("../../engine/renderer-pixi.js").PixiRenderer | null;
                r?.setActiveLanes(next);
                return next; // per-lane expiry — chords never overwrite each other
              });
            }, FLASH_MS);
            activeTimers.current.add(flashId);
          },
        });
        // W2 T17: keyup → engine.release via inputChartTime (never render chartTimeMs)
        const rawRelease = createReleaseHandler({
          inputChartTime: (ts) => clock.chartTimeAt(asPerfMs(ts)),
          lanes: laneMap, // T22: releases resolve through the same settings map as judging
          engine: {
            isFrozen: () => engine.isFrozen(),
            release: (lane, time) => {
              engine.release(lane, time);
              store.set(engine.snapshot()); // HUD updates at keyup, same as keydown
              // T23: push the snapshot into the BitmapText HUD (concrete Pixi
              // method — `updateHUD` is not on the frozen Renderer interface).
              (rendererRef.current as import("../../engine/renderer-pixi.js").PixiRenderer | null)?.updateHUD(engine.snapshot()!);
            },
          },
        });
        // D21 real-input probe (rounds 8–9, round 10 P1-1): the onKey wrapper obtains the
        // pair ONCE per event (pairKeeper.get(handlerNow)), passes THAT pair to both the
        // conversion (clock.chartTimeAt(ts, pairUsed)) and the recorder — the measured
        // pair is provably the one the game used. The reference snapshot is captured
        // BEFORE rawKey(e) runs so the handler-internal time never contaminates it.
        // D21 real-input probe (rounds 8–9, round 10 P1-1): the onKey wrapper captures the
        // reference snapshot BEFORE rawKey(e) runs so handler-internal time + clock
        // advancement never contaminate it. The mapping itself goes through the KEY HANDLER's
        // inputChartTime closure (clock.chartTimeAt(ts, pairKeeper.get(...)) — same fresh
        // pair every call); the recorder's `cached` pair is the handlerNow pair, the exact
        // object the mapping used at handler entry (keeper cache: same object until expiry).
        const inputProbeRecord = (ev: KeyboardEvent, cached: ClockPair, handlerNow: number, ref: { perfBefore: number; perfAfter: number; ctxNow0: number }): void => {
          if (phaseRef.current !== "playing") return;
          const buf = inputProbeBufferRef.current;
          buf.push(computeProbeEntry(ev, cached, handlerNow, ref));
          if (buf.length > 200) buf.shift();
        };
        const onKey = (e: KeyboardEvent): void => {
          if (phaseRef.current !== "playing" && phaseRef.current !== "context-lost") return; // paused/countdown: no judging (T10); chartTimeAt would throw
          const handlerNow = performance.now();
          probeRef.pairUsed = null;
          const ref = {
            perfBefore: handlerNow,
            perfAfter: 0,
            ctxNow0: 0,
          };
          ref.ctxNow0 = audioCtx.currentTime; // captured BEFORE rawKey (round 10 P1-1)
          ref.perfAfter = performance.now(); // bracket width bounds the clock-advance uncertainty
          rawKey(e); // the handler's inputChartTime closure records the EXACT pair it mapped through
          const pairUsed = probeRef.pairUsed;
          if (pairUsed) inputProbeRecord(e, pairUsed, handlerNow, ref);
          // A13: record input latency on accepted lane keys (real event time, not handler-local
          // timing) — dispatch → handler completion; non-lane keys (Escape etc.) don't count.
          // T22: consults the SAME resolved map the handler judged through, so a rebound key
          // still counts as a lane key (and Escape/others never do).
          if (laneMap[e.key.toLowerCase()] !== undefined) perf.recordInputLatency(performance.now() - e.timeStamp);
        };
        const onKeyUp = (e: KeyboardEvent): void => {
          if (phaseRef.current !== "playing" && phaseRef.current !== "context-lost") return;
          const lane = laneMap[e.key.toLowerCase()];
          if (lane !== undefined) {
            heldLanesRef.current.delete(lane);
            // DUELBEAT: turn off the key-beam now that the key is released (a held
            // note's lane was kept lit past FLASH_MS; keyup is what finally clears it).
            setActiveLanes((cur) => {
              if (!cur.includes(lane)) return cur;
              const next = cur.filter((l) => l !== lane);
              const r = rendererRef.current as import("../../engine/renderer-pixi.js").PixiRenderer | null;
              r?.setActiveLanes(next);
              return next;
            });
          }
          rawRelease(e);
        };
        mobileLaneInputRef.current = {
          down: (lane, timeStampMs) => {
            if (phaseRef.current !== "playing" && phaseRef.current !== "context-lost") return;
            if (engine.isFrozen() || heldLanesRef.current.has(lane) || mobileHeldLanesRef.current.has(lane)) return;
            const pair = pairKeeperRef.current!.get(performance.now());
            const inputAt = clock.chartTimeAt(asPerfMs(timeStampMs), pair);
            engine.judge(lane, inputAt);
            const snap = engine.snapshot();
            store.set(snap);
            for (const ev of snap.events) if (ev.type === "hit") dtsRef.current.push(ev.dt);
            heldLanesRef.current.add(lane);
            mobileHeldLanesRef.current.add(lane);
            setActiveLanes((cur) => {
              const next = cur.includes(lane) ? cur : [...cur, lane];
              (rendererRef.current as import("../../engine/renderer-pixi.js").PixiRenderer | null)?.setActiveLanes(next);
              return next;
            });
          },
          up: (lane, timeStampMs) => {
            if (!mobileHeldLanesRef.current.has(lane)) return;
            mobileHeldLanesRef.current.delete(lane);
            heldLanesRef.current.delete(lane);
            if ((phaseRef.current === "playing" || phaseRef.current === "context-lost") && !engine.isFrozen()) {
              engine.release(lane, clock.chartTimeAt(asPerfMs(timeStampMs)));
              const snap = engine.snapshot();
              store.set(snap);
              (rendererRef.current as import("../../engine/renderer-pixi.js").PixiRenderer | null)?.updateHUD(snap);
            }
            setActiveLanes((cur) => {
              const next = cur.filter((l) => l !== lane);
              (rendererRef.current as import("../../engine/renderer-pixi.js").PixiRenderer | null)?.setActiveLanes(next);
              return next;
            });
          },
        };
        onKeyRef.current = onKey;
        onKeyUpRef.current = onKeyUp;
        window.addEventListener("keydown", onKey);
        window.addEventListener("keyup", onKeyUp);
        let lastRaf: number | undefined;
        let loopStart = 0; // play-start wall clock; the first PERF_WARMUP_MS of intervals are discarded
        // Report-once guard (T16): the frozen branch below stops the loop (no rAF re-arm), and this
        // boolean makes a stray second entry (e.g. a force call after a natural freeze) log nothing.
        let reportLogged = false;
        const emitPerfReport = (completion: "natural" | "forced"): void => {
          if (reportLogged) return;
          reportLogged = true;
          const report = buildPerfReport(perf, { completion, chart: benchmarkRef.current ? "benchmark" : "w1" });
          console.log("[perf] " + JSON.stringify(report)); // one serialized line — natural and forced alike
        };
        perfReportRef.current = emitPerfReport;
        const frame = (rafMs: number) => {
          if (lastRaf !== undefined) {
            // Protocol warm-up exclusion: only frames past PERF_WARMUP_MS enter the series.
            if (loopStart !== 0 && rafMs - loopStart >= PERF_WARMUP_MS) perf.recordFrameInterval(rafMs - lastRaf);
          }
          lastRaf = rafMs;
          if (phaseRef.current !== "playing") {
            // paused/resume-countdown: skip update + render (HUD frozen), keep the loop alive (T10)
            // context-lost: GL is gone — nothing to draw, but the loop stays alive so the resume
            // path can reinstate rendering once the context is restored. Input judging is NOT
            // gated here (onKey/onKeyUp accept "context-lost"); the audio clock keeps running (I-1).
            rafRef.current = requestAnimationFrame(frame);
            return;
          }
          if (engine.isFrozen()) {
            if (phaseRef.current === "playing") applyPhase("completed"); // A9: distinct end-of-run state (machine-legal, T8)
            emitPerfReport("natural");
            const finalSnap = engine.snapshot(); // frozen snapshot — single source of truth for B4 results
            store.set(finalSnap); // final frozen snapshot reaches HUD + results overlay
            // T23: push the final snapshot into the BitmapText HUD (concrete
            // Pixi method — `updateHUD` is not on the frozen Renderer interface).
            (rendererRef.current as import("../../engine/renderer-pixi.js").PixiRenderer | null)?.updateHUD(finalSnap);
            // W3 T21 (B4): mint the RunResult ONCE at completion (round 3 P1-4) and hand it
            // to B6's store. W3 T23 (B6): sessionOnly now reflects REAL auth state, so a
            // signed-in completion is eligible for score sync.
            const finishedChart = chartRef.current;
            void (async () => {
              let chartHash = "";
              try {
                if (finishedChart) chartHash = await hashBeatmap(canonicalJson(finishedChart));
              } catch (err) {
                // best-effort hand-off to B6: hash failure must not drop the run or go unhandled
                console.error("[play] chart hash failed, publishing run without it:", err);
              }
              try {
                // W3 T23 carry-over fix: BUILDING the result can itself throw (crypto.randomUUID
                // is unavailable on a non-secure origin). The build now has a fallback id, and
                // this catch makes the publish non-droppable regardless — a completed run must
                // reach the results screen even if identity minting somehow fails.
                lastRunStore.set(buildRunResult(finalSnap, chartHash, { authenticated: isAuthenticated() }));
              } catch (err) {
                console.error("[play] publishing the completed run failed:", err);
              }
            })();
            // no rAF re-arm: the loop stops, [perf] logs exactly once
            return;
          }
          const t0 = performance.now();
          store.set(engine.update());
          perf.recordUpdateDuration(performance.now() - t0);
          rafRef.current = requestAnimationFrame(frame);
        };
        loopStart = performance.now(); // warm-up window starts at play start, not at module load
        rafRef.current = requestAnimationFrame(frame);
      });
    } catch (err) {
      console.error("[play] start failed:", err);
      setStartError(err instanceof Error ? err.message : String(err)); // user-facing — not console-only
      const audioCtx = audioCtxRef.current;
      audioCtxRef.current = null;
      if (audioCtx && audioCtx.state !== "closed") void audioCtx.close();
      applyPhase("idle"); // allow retry
    }
  };

  const router = useRouter();
  // Task 7 shared-app mode: the playfield renders into the global ambient
  // stage's canvas (zIndex:-1, behind the route shell) — PixiRenderer rides
  // sharedApp.renderer + sharedApp.stage (renderer-pixi.ts:391). This <main>
  // must stay transparent or it paints var(--bg) over that canvas and hides
  // the lanes/notes (HUD DOM still shows, on black). Same transparent-main
  // pattern as / and /library.
  return (
    <main className="fixed inset-0" style={{ background: "transparent" }}>
      {graphicsUnsupported ? (
        <UnsupportedDevice onLeave={() => router.push("/library")} />
      ) : (
      <>
      {/* M-03: the interactive surface. The overlays below (results /
          context-lost / pause-start-recovering) are SIBLINGS of this wrapper,
          so their Dialog inerts this node and the panel stays focusable. */}
      <div ref={playSurfaceRef} className="absolute inset-0 mobile-play-surface">
      <canvas ref={canvasRef} className="h-full w-full mobile-play-canvas" data-testid="highway" />
      {/* T24 (R6): solo gets the hit-error bar (±110 ms, redrawn on hit only);
          the approach-time preset is read ONCE at mount (settings are edited on a
          separate route, not mid-run — a per-render localStorage read would run
          every HUD frame). */}
      <Hud
        snapshot={snapshot}
        activeLanes={activeLanes}
        showHitErrorBar
        approachTime={approachTimePreset.current ?? undefined}
        keyLabels={getSetting("keybinds").lanes}
      />
      {/* F-04: visible pause control while playing — top-left, clear of the centered readouts
          (they pad left below 584px, hud.tsx) and of the key strip (reflows below 848px) */}
      {phase === "playing" && (
        <button
          type="button"
          data-testid="pause-button"
          aria-label="Pause"
          onClick={pauseGame}
          className="absolute left-4 top-4 flex h-9 w-9 cursor-pointer items-center justify-center rounded-[6px] border transition-colors hover:border-[var(--you)] mobile-pause-button"
          style={{ borderColor: "var(--line)", background: "var(--surface)" }}
        >
          <span aria-hidden className="flex gap-[3px]">
            <span className="block h-3.5 w-[3px]" style={{ background: "var(--text-dim)" }} />
            <span className="block h-3.5 w-[3px]" style={{ background: "var(--text-dim)" }} />
          </span>
        </button>
      )}
      {deviceToast && (
        <div
          role="status"
          data-testid="device-toast"
          className="absolute bottom-6 left-1/2 z-20 -translate-x-1/2 rounded-[6px] border px-4 py-2 text-center"
          style={{
            borderColor: "var(--line)",
            background: "var(--surface)",
            color: "var(--text)",
            fontFamily: "var(--font-mono)",
          }}
        >
          Output device changed — <a href="/calibrate">recalibrate</a>
        </div>
      )}
      {/* A9 (T13): end-of-run results overlay — DISTINCT from pause. T21 fills the body;
          today it is minimal (title + final score + a way back). The start/pause overlay below
          is excluded from "completed" so the two never share a block. */}
      {libraryError && (
        <div
          className="absolute inset-0 flex flex-col items-center justify-center"
          style={{ background: "var(--bg)", gap: "var(--layout-section-gap)" }}
          data-testid="library-error"
        >
          <p role="alert" style={{ color: "var(--warn)", fontFamily: "var(--font-mono)" }}>
            Could not load the library chart.
          </p>
          <Link
            href="/library"
            className="rounded-[10px] border text-sm"
            style={{ padding: "var(--layout-button-padding)", borderColor: "var(--line)", background: "var(--surface)", color: "var(--text-dim)" }}
          >
            Back to library
          </Link>
        </div>
      )}
      {phase === "playing" && (
        <MobileLaneControls
          activeLanes={activeLanes}
          onLaneDown={(lane, timeStampMs) => mobileLaneInputRef.current?.down(lane, timeStampMs)}
          onLaneUp={(lane, timeStampMs) => mobileLaneInputRef.current?.up(lane, timeStampMs)}
        />
      )}
      </div>
      {/* M-03: interactive surface closed — every overlay Dialog below mounts as a
          SIBLING of `playSurfaceRef`, so inerting that node (WHATWG §6.3.2)
          never inerts the panel (a sibling, not a descendant). Panel's `absolute inset-0`
          resolves against `<main>` (its nearest positioned ancestor), not this
          wrapper. */}
      {!libraryError && phase === "completed" && (
        <Dialog open labelledBy="results-title" data-testid="results-overlay" inertHost={playSurfaceRef} size="lg">
          <h2
            id="results-title"
            data-testid="results-title"
            style={{ color: "var(--text)", fontFamily: "var(--font-mono)" }}
          >
            Run complete
          </h2>
          <div className="grid w-full grid-cols-1 gap-4 sm:grid-cols-3">
            <p data-testid="results-score" style={{ color: "var(--text)", fontFamily: "var(--font-mono)" }}>
              Score {snapshot?.score ?? 0}
            </p>
            <p data-testid="results-max-combo" style={{ color: "var(--text-dim)", fontFamily: "var(--font-mono)" }}>
              Max combo {snapshot?.maxCombo ?? 0}
            </p>
            <p data-testid="results-accuracy" style={{ color: "var(--text-dim)", fontFamily: "var(--font-mono)" }}>
              Accuracy {((snapshot?.accuracy ?? 0) * 100).toFixed(1)}%
            </p>
          </div>
          <p data-testid="results-rank" style={{ color: "var(--text)", fontFamily: "var(--font-mono)", fontSize: "2rem" }}>
            {rankFor(snapshot?.accuracy ?? 0)}
          </p>
          <p data-testid="results-breakdown" style={{ color: "var(--text-dim)", fontFamily: "var(--font-mono)" }}>
            {(["perfect", "great", "good", "miss"] as const)
              .map((g) => `${JUDGE_LABEL[g]} ${snapshot?.judgementCounts[g] ?? 0}`)
              .join("  ·  ")}
          </p>
          {runSyncError !== null && (
            // W3 T23 (B6): score sync is personal history — an unverified copy the player asked
            // for. A failure is shown here (the run itself is safe locally) and never blocks play.
            <p
              role="status"
              data-testid="run-sync-error"
              data-run-id={runSyncError.runId}
              style={{ color: "var(--warn)", fontFamily: "var(--font-mono)", textAlign: "center" }}
            >
              {runSyncError.message} (unverified personal history)
            </p>
          )}
          <div className="flex w-full gap-3">
            <Link
              href="/library"
              data-testid="results-back-to-library"
              className="db-chamfer-sm flex-1 border text-sm"
              style={{ padding: "var(--layout-button-padding)", borderColor: "var(--you)", background: "var(--surface)", color: "var(--you)", fontFamily: "var(--font-mono)", textAlign: "center" }}
            >
              Back to library
            </Link>
            <Link
              href="/"
              data-testid="results-main-menu"
              className="db-chamfer-sm flex-1 border text-sm"
              style={{ padding: "var(--layout-button-padding)", borderColor: "var(--line)", background: "var(--bg)", color: "var(--text-dim)", fontFamily: "var(--font-mono)", textAlign: "center" }}
            >
              Main menu
            </Link>
          </div>
        </Dialog>
      )}
      {!libraryError && phase === "context-lost" && (
        <Dialog open labelledBy="context-lost-message" data-testid="context-lost-overlay" inertHost={playSurfaceRef}>
          <h2
            id="context-lost-message"
            role="alert"
            data-testid="context-lost-message"
            style={{ color: "var(--text)", fontFamily: "var(--font-mono)", textAlign: "center" }}
          >
            Graphics context lost
          </h2>
          <p style={{ color: "var(--text-dim)", fontFamily: "var(--font-mono)", textAlign: "center" }}>
            Click to resume once the graphics context is restored.
          </p>
          <button
            type="button"
            onClick={resumeGame}
            className="cursor-pointer rounded-[6px] border text-lg"
            style={{
              padding: "var(--layout-button-padding)",
              borderColor: "var(--line)",
              background: "var(--surface)",
              color: "var(--text)",
              fontFamily: "var(--font-mono)",
            }}
          >
            Resume
          </button>
        </Dialog>
      )}
      {!libraryError && phase !== "playing" && phase !== "completed" && phase !== "context-lost" && (
        <Dialog
          open
          inertHost={playSurfaceRef}
          labelledBy={
            phase === "paused" ? "pause-title" : phase === "recovering" ? "recovering-title" : "start-title"
          }
          data-testid={
            phase === "paused" ? "pause-overlay" : phase === "recovering" ? "recovering-overlay" : "start-overlay"
          }
          closeOnEscape={phase === "paused"}
          onClose={phase === "paused" ? resumeGame : undefined}
        >
          {phase === "loading" && (
            <>
              <h2 id="start-title" style={{ color: "var(--text-dim)", fontFamily: "var(--font-mono)" }}>Preparing…</h2>
              <div data-testid="preload-progress" role="progressbar" aria-valuenow={preloadPct} aria-valuemin={0} aria-valuemax={100}
                style={{ width: 200, height: 4, background: "var(--surface)", borderRadius: 2 }}>
                <div style={{ width: `${preloadPct}%`, height: "100%", background: "var(--you)", borderRadius: 2, transition: "width 200ms cubic-bezier(0.22,1,0.36,1)" }} />
              </div>
            </>
          )}
          {(phase === "idle" || (phase === "countdown" && !resuming)) && (
            <h2 id="start-title" style={{ color: "var(--text-dim)", fontFamily: "var(--font-mono)" }}>Ready</h2>
          )}
          {phase === "countdown" && (
            <h2
              id="start-title"
              data-testid="countdown"
              style={{ color: "var(--text)", fontFamily: "var(--font-mono)", fontSize: "4rem", lineHeight: 1 }}
            >
              {countdown}
            </h2>
          )}
          {(phase === "paused" || phase === "recovering") && (
            <>
              <h2
                id={phase === "recovering" ? "recovering-title" : "pause-title"}
                style={{ color: "var(--text)", fontFamily: "var(--font-mono)" }}
              >
                {phase === "recovering" ? "Recovering" : "Paused"}
              </h2>
              <div
                style={{
                  display: "flex",
                  gap: "var(--layout-control-gap)",
                  justifyContent: "center",
                  flexWrap: "wrap",
                  marginTop: "var(--layout-section-gap)",
                }}
              >
                <button
                  type="button"
                  onClick={resumeGame}
                  data-testid={phase === "recovering" ? "recovering-resume-button" : undefined}
                  className="cursor-pointer rounded-[6px] border text-lg"
                  style={{
                    padding: "var(--layout-button-padding)",
                    borderColor: "var(--line)",
                    background: "var(--surface)",
                    color: "var(--text)",
                    fontFamily: "var(--font-mono)",
                  }}
                >
                  {phase === "recovering" ? "Recovering — click to resume" : "Paused — click to resume"}
                </button>
                <button
                  type="button"
                  onClick={() => void router.push("/settings")}
                  className="cursor-pointer rounded-[6px] border text-lg"
                  style={{
                    padding: "var(--layout-button-padding)",
                    borderColor: "var(--line)",
                    background: "var(--surface)",
                    color: "var(--text)",
                    fontFamily: "var(--font-mono)",
                  }}
                >
                  ⚙ Settings
                </button>
                <button
                  type="button"
                  onClick={() => void router.push("/")}
                  className="cursor-pointer rounded-[6px] border text-lg"
                  style={{
                    padding: "var(--layout-button-padding)",
                    borderColor: "var(--line)",
                    background: "var(--surface)",
                    color: "var(--text)",
                    fontFamily: "var(--font-mono)",
                  }}
                >
                  Exit to arena
                </button>
              </div>
            </>
          )}
          {startError && (
            <p
              role="alert"
              data-testid="start-error"
              style={{ color: "var(--warn)", fontFamily: "var(--font-mono)", textAlign: "center" }}
            >
              {startError}
            </p>
          )}
          {/* start button stays mounted through loading/countdown (removed at playing): a defensive
              second click in e2e resolves against it and no-ops via the phase guard; hidden during
              the resume countdown so it never competes with the resume flow */}
          {(phase === "idle" || phase === "loading" || (phase === "countdown" && !resuming)) && (
            <button
              type="button"
              onClick={() => void startGame()}
              className="cursor-pointer rounded-[6px] border text-lg"
              style={{
                padding: "var(--layout-button-padding)",
                borderColor: "var(--line)",
                background: "var(--surface)",
                color: "var(--text)",
                fontFamily: "var(--font-mono)",
              }}
            >
              Click to start
            </button>
          )}
        </Dialog>
      )}
      </>
      )}
    </main>
  );
}

// ---------------------------------------------------------------------------
// W4 T14 — the `?room=<code>` branch: TWO highways, one WebGL context.
// ---------------------------------------------------------------------------

const ROOM_NOTICE = "Timing claims are checked against the room server clock; the server cannot independently verify physical input.";
const BATCH_INTERVAL_MS = 200; // §5.6b — batches leave every 200 ms, one in flight

function roomDisplayName(): string {
  try {
    return sessionStorage.getItem("airhythm.displayName") ?? "Player";
  } catch {
    return "Player";
  }
}

/**
 * Normative rules this component exists to honour (spec §5.7, plan T14):
 *  - No click-to-start countdown. The AudioContext was unlocked on the Ready click in /room and
 *    handed over in memory (AudioHandoff); this page NEVER constructs one on load and NEVER
 *    resumes outside a user gesture. It adopts the handoff only when
 *    `handoff.selectionId === room.selectionId` — a mismatch (or none) shows the enable gate, so
 *    the wrong track can never play.
 *  - The song starts at the shared `startAt`, projected ONCE through `serverNowMs` +
 *    `startCtxTimeSeconds` — the same projection everything else uses. No local countdown, no
 *    second timing path.
 *  - Judged hits leave every 200 ms through the connection's single-in-flight `enqueueEvents`.
 *    The DO's `judge_ack`/`state` are the only score source: the HUD reads `room.players`.
 *  - The opponent pane renders the SAME beatmap at the SAME chartTime, driven additionally by
 *    `opp_judge`/`opp_miss` flashes (chart-time domain, cosmetic only).
 */
function RoomPlayPage({ code }: { code: string }) {
  // M-03 (fix round 2): the interactive surface wrapper — the room's overlays
  // (RoundResult / MatchResult) inert THIS node, a sibling of the panel, so the
  // playfield goes unreachable while the panel stays focusable (the same
  // relationship the solo page passes).
  const playSurfaceRef = useRef<HTMLDivElement>(null);
  // E2E depth seam: `?e2eRoomSelection=<id>&e2eRoomPool=<poolId>` stands in for the DO's
  // `state`/`start_at` delivery, which no page fixture can produce (there is no local DO server).
  // Honoured ONLY when the debug/e2e build flag is on — a production build ignores it entirely
  // and always waits for the real socket.
  const search = useSearchParams();
  const e2eRoom = process.env.NEXT_PUBLIC_E2E === "1" && search.get("e2eRoomSelection") !== null;
  const e2eSelection = e2eRoom ? search.get("e2eRoomSelection") : null;
  const e2ePool = e2eRoom ? search.get("e2eRoomPool") : null;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const flashRef = useRef<OppFlash | null>(null);
  // W8 T58.5 — the fx frame handler (set inside the run effect once the
  // renderer exists; the onMessage callback reads it through the ref).
  const fxHandlerRef = useRef<import("../../engine/skills-effects/frame-handler.js").FxFrameHandler | null>(null);
  const myPlayerIdRef = useRef<string | null>(null);
  // The hook exposes the protocol fields; the clock anchor and the batch sender are
  // RoomConnection's own (the hook's snapshot has no anchor, and scoring may only travel
  // through enqueueEvents — never the general transport).
  const connRef = useRef<RoomConnection | null>(null);
  const lastBeginWaitLogRef = useRef(0);
  const [gateError, setGateError] = useState<string | null>(null);
  // W5 T19 (item 4) — the visible "start missed" surface. Set when `begin()`'s
  // fail-closed guard sees `serverNow - startAt > 5_000` (the round's sweep
  // deadlines are already passing). NOT a silent front-replay clamp: the user
  // sees the state and input stays disabled. Rendered as a sibling of the
  // playfield (like `fatal`), so the canvas + HUD never receive key events.
  const [lateStart, setLateStart] = useState(false);
  // The T13 Ready click stored the pair in memory; a deep link finds nothing → the gate renders.
  const [handoff, setHandoff] = useState<AudioHandoff | null>(() => takeAudioHandoff());
  // W5 T2 — a fatal connection error (hash_mismatch / room_full) is the
  // playfield's terminal state: the notice renders INSTEAD of the playfield
  // and no begin poll / activation can follow (the DO closed the socket).
  const [fatal, setFatal] = useState<ErrorCode | null>(null);
  const [graphicsUnsupported, setGraphicsUnsupported] = useState(false); // W5 T8: probe said WebGL unusable
  const [preloadPct, setPreloadPct] = useState(0); // T11: real preload progress
  // Item 6 — the duel path's key-beam illumination state (mirrors the solo
  // page's `activeLanes` + `setActiveLanes` + `rendererRef` pattern). The
  // renderer's `setActiveLanes` lights the lane in the "own" pane; the
  // "opp" pane is driven by the server's `opp_judge`/`opp_miss` flashes.
  const [activeLanes, setActiveLanes] = useState<number[]>([]);
  const mobileLaneInputRef = useRef<MobileLaneInput | null>(null);
  const mobileHeldLanesRef = useRef<Set<number>>(new Set());
  const [roomInputReady, setRoomInputReady] = useState(false);

  // W5 T15 — the results overlays. The `round_result` frame opens the round
  // overlay; the `match_result` frame replaces it on the terminal phase. A
  // reconnect lands on the terminal phase with no live frame, so the
  // snapshot's persisted `matchResult` (T12) is the re-join authority.
  const [roundResult, setRoundResult] = useState<RoundResultFrame | null>(null);
  const [matchResultFrame, setMatchResultFrame] = useState<MatchResultFrame | null>(null);

  const room = useRoom(() => {
    // E2E build only: the fixture store supplies the observable `state` a real socket would
    // (see e2e-room-fixture.ts). Production always builds a RoomConnection.
    if (e2eRoom && e2eSelection !== null && e2ePool !== null) {
      const fixture = makeE2ERoomStore(e2eSelection, e2ePool);
      connRef.current = fixture as unknown as RoomConnection;
      return fixture;
    }
    const conn = acquireRoomConnection(
      code,
      roomDisplayName(),
      (m: ServerMessage) => {
        // opp_judge / opp_miss drive the opponent pane's flashes (§5.7) — cosmetic only,
        // nothing here can reach the score path.
        if (m.type === "opp_judge") flashRef.current?.push({ noteId: m.noteId, kind: m.kind, grade: m.grade });
        else if (m.type === "opp_miss") flashRef.current?.push({ noteId: m.noteId, kind: m.kind, grade: "miss" });
        // W8 T58.5 — the skill-cast lifecycle frames drive the renderer arms
        // (the C4 target-only pane law lives in the handler).
        else if (m.type === "fx_start") fxHandlerRef.current?.start(m);
        else if (m.type === "fx_end") fxHandlerRef.current?.end(m);
        // The fx frames classify against MY playerId — captured from state_self.
        else if (m.type === "state_self") myPlayerIdRef.current = m.playerId;
        // W5 T15 — the results frames open their overlays (presentation only;
        // the server's absolute `result_advance` alarm owns all advancement).
        else if (m.type === "round_result") setRoundResult(m);
        else if (m.type === "match_result") setMatchResultFrame(m);
      },
      undefined,
      (c) => setFatal(c),
      // W5 T14 — the source-aware restore frame: the `onRestore` callback
      // updates the `restoreRef` so `begin()`'s source-aware branch reads
      // the FRESH slice (the RESUME path only; a first join never sends
      // one).
      (m) => {
        restoreRef.current = m;
      },
      // W5 T16 (D42) — MY background rule (the match-start snapshot carries
      // it; each pane renders from its OWN rule, never the opponent's).
      normalizeBackgroundRule(getSetting("backgroundRule")),
    );
    connRef.current = conn;
    // W5 F3 — expose the room connection on window for e2e specs (the
    // `sendViaStore` in w5-helpers.ts drives the visibility frame through
    // the store's `visibility(episodeId, roundId, hidden)` method). Gated
    // on NEXT_PUBLIC_E2E — the prod build never sets this.
    if (process.env.NEXT_PUBLIC_E2E === "1") {
      (window as unknown as { __roomStore?: unknown }).__roomStore = conn;
    }
    return conn;
  });
  const roomRef = useRef(room);
  roomRef.current = room;

  // W5 T13 — the visibility protocol: the client reports tab visibility to
  // the DO (the DO stamps the deadline; the client's `hidden` is untrusted).
  // A fresh `episodeId` per hidden→visible cycle; `hidden:true` fires
  // IMMEDIATELY on `visibilitychange`→hidden; `hidden:false` on return.
  // The return banner renders while hidden (the 20 s is a FORFEIT, not a
  // pause — misses still accrue).
  const [returnBanner, setReturnBanner] = useState(false);
  const episodeIdRef = useRef<string | null>(null);
  const hiddenAtMsRef = useRef<number | null>(null);
  const currentRoundIdRef = useRef<string | null>(null);
  currentRoundIdRef.current = room.round?.roundId ?? null;
  // W5 T14 — the room path's input gate: the `ResyncController` machine
  // (the W3 T7 path, reused — not reimplemented). The re-anchor's
  // "aligned" report is what the input gate keys on (Step 5).
  const resyncRef = useRef<ResyncController | null>(null);
  if (resyncRef.current === null) resyncRef.current = new ResyncController();
  // W5 T14 — the source-aware restore slice (the RESUME path only; a first
  // join returns `null`). Read on each mount; the /play effect's `begin()`
  // uses it to branch the audio re-anchor (pool bundled / upload fresh URL /
  // orphaned picker / pendingUpload picker).
  const restoreRef = useRef<ReturnType<RoomConnection["getRestore"]> | null>(null);
  if (restoreRef.current === null) restoreRef.current = room.getRestore?.() ?? null;

  // W5 T15 — re-join recovery: a reconnect lands ON the terminal phase with
  // no live `match_result` frame (the T12 DO re-serves the persisted result
  // through the snapshot's `matchResult` instead) → reopen the overlay from
  // the snapshot. A FRESH `matchId` (a T12 `request_rematch` minted a new
  // series, phase back to PICKING) closes the stale overlay.
  useEffect(() => {
    const persisted = room.matchResult;
    if (persisted !== null) setMatchResultFrame(persisted as MatchResultFrame);
    if (persisted === null && matchResultFrame !== null && room.phase !== "MATCH_RESULT") setMatchResultFrame(null);
  }, [room.matchResult, room.phase, matchResultFrame]);
  // A live `match_result` (or the match going terminal) supersedes the round
  // overlay: the terminal frame always owns the screen last.
  useEffect(() => {
    if (room.phase === "MATCH_RESULT") setRoundResult(null);
  }, [room.phase]);

  // W4 T16 Stage 2: when /play unmounts, release the handed-off connection
  // so the /room → /play shared socket actually tears down.
  useEffect(() => {
    return () => releaseRoomConnection();
  }, []);

  // The chart the round plays — the activated round's pool entry, i.e. the same shared chart
  // both panes render. Falls back to the host's current pick while the round is being set up.
  const slot = poolSlot(room.round?.poolId ?? room.selectedPoolId ?? "");
  const selectionId = room.selectionId ?? e2eSelection;

  // Adopt rule (T3: `selectionId` lives on `room`, not on `round`). A handoff bound to another
  // selection is REJECTED → the enable gate; a closed context is the same gate.
  const adopted =
    handoff !== null &&
    selectionId !== null &&
    handoff.selectionId === selectionId &&
    slot !== undefined &&
    handoff.poolId === slot.id &&
    handoff.ctx.state !== "closed";

  // W5 T13 — the visibility protocol: the client reports tab visibility to
  // the DO (the DO stamps the deadline; the client's `hidden` is untrusted).
  // A fresh `episodeId` per hidden→visible cycle; `hidden:true` fires
  // IMMEDIATELY on `visibilitychange`→hidden; `hidden:false` on return.
  // The return banner renders while hidden (the 20 s is a FORFEIT, not a
  // pause — misses still accrue).
  useEffect(() => {
    if (fatal !== null || !adopted) return;
    const onVisibility = (): void => {
      const roundId = currentRoundIdRef.current;
      const conn = connRef.current;
      if (document.visibilityState === "hidden") {
        // fresh episodeId per cycle; send hidden IMMEDIATELY (the DO arms
        // the 20 s ABSOLUTE deadline on its own clock — background-tab
        // timers are throttled, so the client must not compute it).
        episodeIdRef.current = crypto.randomUUID();
        hiddenAtMsRef.current = performance.now();
        setReturnBanner(true);
        if (roundId !== null && conn !== null) {
          conn.visibility(episodeIdRef.current, roundId, true);
        }
      } else {
        // return: send matching hidden:false for the open episode
        const episodeId = episodeIdRef.current;
        const round = currentRoundIdRef.current;
        setReturnBanner(false);
        episodeIdRef.current = null;
        hiddenAtMsRef.current = null;
        if (episodeId !== null && round !== null && conn !== null) {
          conn.visibility(episodeId, round, false);
        }
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [adopted, fatal]);

  // /play closes the handed-off context on exit (T13's /room deliberately kept it alive).
  useEffect(() => {
    return () => {
      if (handoff !== null && handoff.ctx.state !== "closed") void handoff.ctx.close();
    };
  }, [handoff]);

  // The run: clock + engine + input + batch sender, all scheduled through the ONE projection.
  useEffect(() => {
    if (!adopted || slot === undefined || handoff === null) return;
    if (fatal !== null) return; // W5 T2: terminal — no run may start after a fatal error
    const canvas = canvasRef.current;
    if (!canvas) return;
    const { ctx, buffer } = handoff;
    let cancelled = false;
    let raf = 0;
    let batchTimer: number | undefined;
    let waitTimer: number | undefined;
    let removeKey: (() => void) | null = null;
    let renderer: Renderer | null = null;
    let initPromise: Promise<void> | null = null;
    let pendingRun: (() => void) | null = null;

    const flashes = new OppFlash(slot.chart);
    flashRef.current = flashes;
    // W8 T58.5 — the fx frame handler: fx_start/fx_end → renderer arms. The
    // surface reads the run effect's own state (identity, layer, viewport) at
    // frame time; the onMessage callback drives it through fxHandlerRef.
    const fxHandler = createFxFrameHandler({
      myPlayerId: () => myPlayerIdRef.current,
      highwayLayer: () => (renderer as PixiRenderer | null)?.layers.highway ?? null,
      viewport: () => ({ width: canvas.clientWidth, height: canvas.clientHeight }),
    });
    fxHandlerRef.current = fxHandler;
    // The opponent pane renders the SAME chart at the SAME time. The server sends aggregates +
    // flashes only, so every opponent note body is pending and its RESOLVED targets come from
    // the flash set — never from a second judgement of our own.
    const oppStates: NoteState[] = slot.chart.notes.map(() => "pending");
    const dual: Renderer = {
      render: (chartTimeMs, own) => {
        // W5 T7: the room path is click-gated (Ready → activation), so the async init has
        // settled by the time any frame is drawn; the guard is a no-op on the happy path.
        if (renderer === null) return;
        const r = renderer as import("../../engine/renderer-pixi.js").PixiRenderer;
        r.renderDual(chartTimeMs, own, oppStates, flashes.active(chartTimeMs));
      },
      renderDual: (chartTimeMs, own, opp, oppFlash) => {
        if (renderer === null) return;
        const r = renderer as import("../../engine/renderer-pixi.js").PixiRenderer;
        r.renderDual(chartTimeMs, own, opp, oppFlash);
      },
      dispose: () => { renderer?.dispose(); },
    };

    // Task 7 (shared-app handoff): ride the global ambient stage's ONE WebGL
    // context instead of building a second `Application`. Await the shared app
    // BEFORE initPixiRenderer so the renderer builds its scene graph into the
    // stage's one renderer; on rejection (ambient stage unmounted mid-`await`)
    // fall back to the owned-app path (still one context, still works). The
    // cleanup below `resume()`s the ambient stage + `dispose()`s the renderer
    // (which removes this page's display objects from the shared stage when
    // `sharedApp` was used).
    let sharedRef: SharedPixi | null = null;
    let sharedApp: import("pixi.js").Application | undefined;
    initPromise = whenSharedPixiReady().then((ref) => {
      if (cancelled) return;
      // W8 context-loss guard (2026-12-24): the ambient stage's GL context may
      // have been LRU-evicted + auto-restored between routes (Firefox's
      // LoseLruContextIfLimitExceeded). GlContextSystem only re-arms its
      // pipelines on a FORCED loss, so a browser-initiated loss leaves the
      // shared renderer's shaders/pipelines invalid and the shared-app path in
      // initPixiRenderer silently no-ops. If the context is lost, reject so
      // the .catch sets sharedRef=null and initPixiRenderer takes the owned
      // path (fresh context on the room canvas).
      const gl = (ref.app.renderer as { gl?: { isContextLost?: () => boolean } } | undefined)?.gl;
      if (gl?.isContextLost?.()) {
        console.warn("[room] shared app GL context is lost — falling back to owned app");
        throw new Error("shared app GL context lost");
      }
      sharedRef = ref;
      sharedRef.pause(); // stops the ambient rAF + hides ambientRoot
      sharedApp = sharedRef.app;
      // T7 fixup (C-1): the ambient stage's `pause()` already flips
      // `data-active-scene` to "play" (the e2e @complete row's gate).
      // No extra `attach()` needed — the renderer's `buildScene()` parents
      // `sceneRoot` under `sharedSceneRoot` when `sharedPixi` is supplied.
    }).catch(() => {
      // Ambient stage unmounted while we were awaiting — the owned-app fallback
      // is the default; `sharedApp` stays undefined.
      sharedRef = null;
    }).then(() => {
      if (cancelled) return;
      return initPixiRenderer({
        canvas,
        chart: slot.chart,
        sharedApp,
        sharedPixi: sharedRef ?? undefined,
        onProgress: setPreloadPct, // T11: real preload progress
        presentation: {
          scrollSpeed: getSetting("scrollSpeed"),
          downscroll: getSetting("downscroll"),
          // W5 T17 fix round 1 (I-2): the room path was the ONLY init that did
          // not carry the M-04 toggles — the 2-player playfield ignored the
          // /settings lane dividers + key indicators entirely.
          dividers: getSetting("dividers"),
          keyIndicators: getSetting("keyIndicators"),
        },
      });
    }).then((r) => {
      if (cancelled) { r?.dispose(); return; }
      if (!r) return;
      renderer = r;
      canvas.dataset.webglReady = "true";
      // If the run already started while init was in flight, kick it now.
      const p = pendingRun;
      pendingRun = null;
      if (p !== null) p();
    }).catch((err: unknown) => {
      // Mark the room canvas failed so e2e can race ready/failed.
      canvas.dataset.webglFailed = "true";
      if (err instanceof UnsupportedGraphicsError) {
        console.error("[play] room WebGL unsupported — showing UnsupportedDevice", err.cause);
        setGraphicsUnsupported(true);
      } else {
        console.error("[play] room Pixi init failed", err);
      }
    });

    const pairKeeper = new ClockPairKeeper(ctx, {
      readOutputTimestamp: () => {
        const t = ctx.getOutputTimestamp();
        return t.performanceTime !== undefined && t.contextTime !== undefined
          ? { performanceTime: t.performanceTime, contextTime: t.contextTime }
          : null;
      },
      readLatency: () => ({ baseLatencySeconds: ctx.baseLatency, outputLatencySeconds: ctx.outputLatency }),
    });
    const musicGain = ctx.createGain();
    musicGain.gain.value = getSetting("musicVolume");
    musicGain.connect(ctx.destination);
    const clock = new AudioClock(ctx, pairKeeper);
    clock.setOutput(musicGain);
    clock.load(buffer, asAudioOffsetMs(slot.chart.song.audioOffsetMs));
    // The SAME perf surface the solo page reports through (one `[perf] <json>` line), so the W4
    // two-pane gate measures the existing surface rather than a second one.
    const perf = new PerfMonitor();
    let lastFrameMs: number | null = null;
    let loopStart = 0; // the protocol discards the first PERF_WARMUP_MS of intervals (as solo does)
    let reportLogged = false;
    const emitPerfReport = (completion: "natural" | "forced"): void => {
      if (reportLogged) return;
      reportLogged = true;
      console.log("[perf] " + JSON.stringify(buildPerfReport(perf, { completion, chart: "benchmark" })));
    };
    if (DEBUG_SURFACE_ENABLED) {
      window.__w2 = {
        chartTimeMs: () => clock.chartTimeMs(),
        playbackPositionMs: () => clock.playbackPositionMs(),
        // Both panes are drawn from ONE renderer call; this reads the renderer's OWN per-frame
        // pane count, so the gate asserts the renderDual path actually ran rather than trusting
        // this page to say so. W5 T7: the Pixi renderer's seam is on the PixiRenderer class.
        renderDualActive: () => (renderer as PixiRenderer | null)?.panesDrawnLastFrame === 2,
        paneLayouts: () => {
          const width = canvas.clientWidth;
          const coarse = typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
          const mobile = usesMobilePlayLayout(width, coarse);
          return [paneLayout(width, "opp", mobile), paneLayout(width, "own", mobile)];
        },
        forcePerfReport: () => emitPerfReport("forced"),
        // W4 T16 flake-fix r5 diag seam: the /play connection's own sync state, so a
        // stuck `anchor` is attributable (syncing flag, collected pongs, open sockets).
        syncState: () => {
          const c = connRef.current;
          if (c === null || c === undefined) return "no conn";
          return JSON.stringify({
            anchor: (c as unknown as { anchor: unknown }).anchor ?? "null",
            syncing: (c as unknown as { syncing: boolean }).syncing,
            pongSamples: (c as unknown as { pongSamples: unknown[] }).pongSamples?.length ?? 0,
            lastSyncAttemptMs: (c as unknown as { lastSyncAttemptMs: number }).lastSyncAttemptMs,
          });
        },
      } as never;
    }

    // Judged hits queue here; the 200 ms timer hands ONE batch to the connection, which owns
    // the in-flight slot, the seq, and the resend rules (§5.6b).
    const pending: { noteId: number; kind: TargetKind; dt: number }[] = [];
    const engine = new GameEngine({
      chart: slot.chart,
      clock,
      renderer: dual,
      perf, // same perf surface as solo: render-duration samples, not just frame intervals
      deviceCalibrationOffsetMs: 0,
      onHit: (e) => pending.push({ noteId: e.noteId, kind: e.kind, dt: e.dt }),
    });

    const begin = (): void => {
      if (cancelled) return;
      if (fatal !== null) return; // W5 T2: terminal — no begin poll after a fatal error
      if (lateStart) return; // W5 T19 (item 4): start-missed — the surface is up; no clock start
      const conn = connRef.current;
      // E2E: no DO is reachable from a page fixture, so the start instant + clock anchor come
      // from the fixture. They feed the SAME projection (serverNowMs → startCtxTimeSeconds);
      // nothing about the timing path changes.
      const startAt = roomRef.current.startAt ?? (e2eRoom ? Date.now() + E2E_START_DELAY_MS : null);
      const anchor = conn?.anchor ?? (e2eRoom ? { clientPerfAtSyncMs: performance.now(), serverEpochAtSyncMs: Date.now() } : null);
      if (conn === null || startAt === null || anchor === null) {
        // W4 T16 Stage 3D fail-closed guard: if the anchor has been armed
        // (syncing completed) but `startAt` is still null, OR if both are
        // present but the projected start time is already in the past
        // (the song has begun before we arrived), we MUST NOT silently
        // front-replay — that state means the DO has likely already swept
        // the round. Surface a diagnosable "start missed" state instead.
        if (conn !== null && !e2eRoom && anchor !== null && startAt !== null) {
          const now = performance.now();
          const serverNow = serverNowMs(anchor, now);
          if (serverNow - startAt > 5_000) {
            // W5 T19 (item 4) — the visible late-start surface. The round's
            // sweep deadlines are already passing; front-replay clamping to
            // t=0 would silently sweep-miss the early notes. Instead we set
            // the `lateStart` state, which (a) disables the input path and
            // (b) renders a visible "start missed" dialog over the playfield
            // — the same pattern as the `fatal` / `gateError` surfaces. The
            // begin() poll continues but is gated on `lateStart` being set
            // so the clock never starts past the 5 s window.
            if (process.env.NEXT_PUBLIC_E2E === "1") {
              console.info(
                `[play-begin] LATE START: startAt=${startAt} serverNow=${serverNow} ` +
                  `chartEnd=${slot.chartEndMs} — input disabled, "start missed" surfaced`,
              );
            }
            setLateStart(true);
          }
        }
        // W4 T16 flake-fix r5: re-arm a stalled sync round (one whose pongs
        // were lost to the /room → /play socket replacement) instead of
        // re-calling `syncClock()` blindly — the latter is a no-op while
        // `syncing` is stuck, which is exactly the stuck state that kept
        // `anchor` null and `begin()` polling forever.
        if (conn !== null && anchor === null && !e2eRoom) {
          conn.ensureSyncArmed();
        }
        const nowMs = performance.now();
        if (process.env.NEXT_PUBLIC_E2E === "1" && nowMs - lastBeginWaitLogRef.current >= 1000) {
          lastBeginWaitLogRef.current = nowMs;
          const pongCount = conn !== null ? (conn as unknown as { totalPongsReceivedCount: number }).totalPongsReceivedCount : 0;
          console.info(
            `[play-begin] waiting conn=${conn === null ? "null" : "ok"} ` +
              `startAt=${startAt} anchor=${anchor === null ? "null" : "ok"} ` +
              `pongs=${pongCount}`,
          );
        }
        // Fix-2 I3 — do NOT re-invoke `begin()` from `recovery-paused`:
        // the clock is suspended; the `onEnableAudio` overlay click is the
        // only sanctioned re-entry path. Re-entering here would call
        // `startAtCtxTime` on a running clock and throw.
        if (resyncRef.current !== null && resyncRef.current.current === "recovery-paused") return;
        waitTimer = window.setTimeout(begin, 100); // start_at / clock anchor not here yet
        return;
      }
      // THE shared projection — `startAt` is server-domain; the anchor maps it into this
      // client's perf domain; startCtxTimeSeconds lands it on the AudioContext timeline.
      // W5 T7: the Pixi init is async — if it has not settled yet, defer the run start;
      // when it does, resume from here.
      if (renderer === null && initPromise !== null) {
        const start = () => begin();
        if (initPromise === null) return start(); // already settled
        initPromise.then(start).catch(() => {});
        return;
      }
      // W5 T14 — the input gate (Step 5) + source-aware audio re-anchor.
      // The `ResyncController` reports "aligned" → the happy path (no
      // interruption; a first join or a settled re-anchor). When NOT aligned
      // (a mid-round refresh left the machine in "resyncing" or
      // "recovery-paused"), the source-aware branch reads the restore slice:
      //   pool + bundled → the `handoff.buffer` is already the pool asset;
      //   upload + verified/committed → FRESH `requestDownloadUrl` (never the
      //   original); orphaned / pendingUpload → NO download, surface the
      //   picker (the user must re-pick).
      // I2 fix: from "recovery-paused" the clock stays SUSPENDED — the user
      // gesture (the existing resume overlay, `onEnableAudio`) is the ONLY
      // sanctioned path to `ctx.resume()` + `user-resume` + `alignment-ok`.
      // No auto-dispatch here; `resync.current` stays "recovery-paused"
      // until the overlay's click lands.
      const resync = resyncRef.current!;
      if (resync.current !== "aligned") {
        const atChartMs =
          typeof startAt === "number"
            ? Math.max(0, Math.round(serverNowMs(anchor, performance.now()) - startAt))
            : 0;
        const when = startCtxTimeSeconds(ctx.currentTime, startAt, serverNowMs(anchor, performance.now()));
        // I1 — source-aware audio re-anchor (Step 4 of the five-step
        // restore contract). The `restore` frame's `self` slice decides
        // where the bytes come from; the clock lands at `atChartMs`
        // (the round's position, NOT t=0; a past start clamps to
        // `currentTime`, `offsetSec = 0`).
        // Fix-2 I1 — the pool branch loads the bundled asset by
        // `poolAudioKey` independently (the refresh path has no in-memory
        // handoff buffer; `onEnableAudio` decoded it, but the pool branch
        // must not ASSUME the handoff buffer is the pool asset — it loads
        // by key + verifies the hash against the bundled manifest).
        // Fix-2 I3 — the `clock.isRunning()` guard prevents a re-entrant
        // `startAtCtxTime` throw when the 100 ms `begin()` retry loop
        // re-enters the non-aligned branch with the clock already running
        // (a prior `recovery-paused` iteration started it).
        const restore = restoreRef.current;
        if (restore !== null) {
          const src = restore.audioSource;
          if (src === "pool" && restore.poolAudioKey !== null) {
            const poolSlotByKey = findPoolSlotBySongKey(restore.poolAudioKey);
            if (poolSlotByKey === undefined) {
              setGateError("pool audio asset not found in bundled manifest");
            } else {
              // Load the bundled pool asset by key (refresh path: no in-memory
              // handoff buffer; the /room→/play handoff already has it, but
              // the pool branch loads independently to be safe). Hash-verify
              // against the restore slice's `audioContentHash` (the bundled
              // manifest is the authority — a real sha256 check would
              // require the bytes post-decode; ponytail: no-op verify
              // when the buffer came from the same manifest entry).
              void (async () => {
                try {
                  if (clock.isRunning()) return; // I3 guard: already started
                  const res = await fetch(`/songs/${poolSlotByKey.audioName}.webm`);
                  if (!res.ok) throw new Error(`pool audio load failed (HTTP ${res.status})`);
                  const buf = await ctx.decodeAudioData(await res.arrayBuffer());
                  clock.load(buf, asAudioOffsetMs(poolSlotByKey.chart.song.audioOffsetMs));
                  clock.startAtCtxTime(when, atChartMs);
                  if (resync.current === "resyncing") resync.dispatch("alignment-ok");
                } catch {
                  setGateError("pool audio restore failed — re-enter the room");
                }
              })();
            }
          } else if (src === "upload" && (restore.audioIntentStatus === "verified" || restore.audioIntentStatus === "committed")) {
            // FRESH signed URL: request a new `requestDownloadUrl` (never
            // the original). The download + decode happens asynchronously;
            // the clock starts when the buffer lands.
            void (async () => {
              try {
                if (clock.isRunning()) return; // I3 guard
                const selId = room.selectionId;
                if (selId === null) throw new Error("no selection for download");
                const dl = await room.requestDownloadUrl(selId);
                const res = await fetch(dl.signedUrl);
                if (!res.ok) throw new Error(`download failed (HTTP ${res.status})`);
                const buf = await ctx.decodeAudioData(await res.arrayBuffer());
                // ponytail: upload restore re-anchors at offset 0; add
                // per-chart offset from round_selections when the schema
                // carries it (the live path uses slot.chart.song.audioOffsetMs).
                clock.load(buf, asAudioOffsetMs(0));
                clock.startAtCtxTime(when, atChartMs);
                if (resync.current === "resyncing") resync.dispatch("alignment-ok");
              } catch {
                setGateError("audio restore failed — re-enter the room");
              }
            })();
          } else if (src === "upload" && restore.audioIntentStatus === "orphaned") {
            // Orphaned upload: NO download. Surface the gate error.
            setGateError("your upload was orphaned — pick a song to continue");
          } else if (restore.pendingUpload !== null) {
            // Pending open intent: NO download. Surface the gate error.
            setGateError("your upload is still in flight — pick a song to continue");
          } else {
            // No audio source (a first join, or a round that has no
            // selection yet): the happy-path start.
            if (!clock.isRunning()) { // I3 guard
              clock.startAtCtxTime(when, atChartMs);
            }
            if (resync.current === "resyncing") resync.dispatch("alignment-ok");
          }
        } else {
          // No restore frame (a first join): the happy-path start.
          if (!clock.isRunning()) { // I3 guard
            clock.startAtCtxTime(when, atChartMs);
          }
          if (resync.current === "resyncing") resync.dispatch("alignment-ok");
        }
        // I2 — from "recovery-paused" the clock stays suspended. The
        // `user-resume` + `alignment-ok` dispatch happens ONLY in the
        // `onEnableAudio` handler (the existing resume overlay's click),
        // NOT here. No auto-dispatch: a suspended-AudioContext refresh
        // must NOT re-enter input-enabled play without a user gesture.
        // Fix-2 I3 — when `resync.current === "recovery-paused"` the
        // clock is NOT running (it's suspended). The `isRunning()` guards
        // above are no-ops. The 100 ms wait loop must NOT re-invoke
        // `begin()` from `recovery-paused` — the `onEnableAudio` overlay
        // click is the only sanctioned re-entry path. The wait loop below
        // checks `resync.current` before re-calling `begin()`.
      } else {
        // The happy path: no interruption (a first join, or a settled
        // re-anchor) — the original `startAt` projection.
        if (!clock.isRunning()) { // I3 guard
          clock.startAtCtxTime(startCtxTimeSeconds(ctx.currentTime, startAt, serverNowMs(anchor, performance.now())));
        }
      }
      pairKeeper.invalidate();
      batchTimer = window.setInterval(() => {
        if (pending.length === 0) return;
        conn.enqueueEvents(pending.splice(0, pending.length));
      }, BATCH_INTERVAL_MS);
      const laneKeyMap = lanesToKeyMap(getSetting("keybinds").lanes);
      const onKey = createKeyHandler({
        inputChartTime: (ts) => clock.chartTimeAt(asPerfMs(ts)),
        lanes: laneKeyMap,
        engine: { isFrozen: () => engine.isFrozen(), judge: (lane, time) => engine.judge(lane, time) },
        onAccepted: (lane) => {
          // Item 6 — the duel path mirrors solo's key-beam illumination.
          setActiveLanes((cur) => {
            const next = cur.includes(lane) ? cur : [...cur, lane];
            (renderer as PixiRenderer | null)?.setActiveLanes(next);
            return next;
          });
        },
      });
      // Hold TAILS resolve on keyup (the engine's release path); without it a hold's tail can
      // never be judged and the DO would sweep it as a Miss.
      const onRelease = createReleaseHandler({
        inputChartTime: (ts) => clock.chartTimeAt(asPerfMs(ts)),
        lanes: laneKeyMap,
        engine: { isFrozen: () => engine.isFrozen(), release: (lane, time) => engine.release(lane, time) },
      });
      const onKeyUpDuel = (e: KeyboardEvent): void => {
        onRelease(e);
        const pressedKey = e.key.toLowerCase();
        const lane = (Object.entries(laneKeyMap) as [string, number][]).find(
          ([k, l]) => k === pressedKey,
        )?.[1];
        if (lane !== undefined) {
          setActiveLanes((cur) => {
            if (!cur.includes(lane)) return cur;
            const next = cur.filter((l) => l !== lane);
            (renderer as PixiRenderer | null)?.setActiveLanes(next);
            return next;
          });
        }
      };
      mobileLaneInputRef.current = {
        down: (lane, timeStampMs) => {
          if (cancelled || resync.current !== "aligned" || engine.isFrozen() || mobileHeldLanesRef.current.has(lane)) return;
          const pair = pairKeeper.get(performance.now());
          engine.judge(lane, clock.chartTimeAt(asPerfMs(timeStampMs), pair));
          mobileHeldLanesRef.current.add(lane);
          setActiveLanes((cur) => {
            const next = cur.includes(lane) ? cur : [...cur, lane];
            (renderer as PixiRenderer | null)?.setActiveLanes(next);
            return next;
          });
        },
        up: (lane, timeStampMs) => {
          if (!mobileHeldLanesRef.current.has(lane)) return;
          mobileHeldLanesRef.current.delete(lane);
          if (!cancelled && !engine.isFrozen()) engine.release(lane, clock.chartTimeAt(asPerfMs(timeStampMs)));
          setActiveLanes((cur) => {
            const next = cur.filter((l) => l !== lane);
            (renderer as PixiRenderer | null)?.setActiveLanes(next);
            return next;
          });
        },
      };
      setRoomInputReady(true);
      window.addEventListener("keydown", onKey);
      window.addEventListener("keyup", onKeyUpDuel);
      removeKey = () => {
        window.removeEventListener("keydown", onKey);
        window.removeEventListener("keyup", onKeyUpDuel);
      };
      const frame = (rafMs: number): void => {
        if (cancelled) return;
        // Sample the rAF TIMESTAMP, not performance.now() at callback entry: the solo path
        // records the vsync-aligned frame time, and the two gates must measure the same thing
        // (callback-entry jitter is scheduler latency, not frame cost).
        if (loopStart === 0) loopStart = rafMs;
        // The SAME warm-up exclusion the solo path applies (protocol: discard the first 5 s),
        // so the two-pane number is measured over the same kind of window.
        if (lastFrameMs !== null && rafMs - loopStart >= PERF_WARMUP_MS) perf.recordFrameInterval(rafMs - lastFrameMs);
        lastFrameMs = rafMs;
        try {
          engine.update();
        } catch {
          emitPerfReport("natural"); // frozen/completed — the natural end of the measured window
          return;
        }
        raf = requestAnimationFrame(frame);
      };
      raf = requestAnimationFrame(frame);
    };
    begin();

    return () => {
      cancelled = true;
      mobileLaneInputRef.current = null;
      mobileHeldLanesRef.current.clear();
      setRoomInputReady(false);
      setActiveLanes([]);
      cancelAnimationFrame(raf);
      if (batchTimer !== undefined) window.clearInterval(batchTimer);
      if (waitTimer !== undefined) window.clearTimeout(waitTimer);
      removeKey?.();
      try {
        clock.stop();
      } catch {
        /* the clock never started (start_at never arrived) */
      }
      // Task 7: mirror solo cleanup (lines 406-419 / 721-730) — detach
      // the interactive scene from the shared stage, resume the ambient
      // rAF loop, then dispose the renderer (which removes this page's
      // display objects from the shared stage when `sharedApp` was used).
      if (sharedRef !== null) {
        sharedRef.detach();
        sharedRef.resume();
      }
      renderer?.dispose();
      flashRef.current = null;
      // W8 T58.5 — strip any still-active skill effect before the layer dies.
      fxHandler.dispose();
      fxHandlerRef.current = null;
    };
  }, [adopted, slot, handoff, fatal]);

  // The enable gate's click — /play's ONLY sanctioned unlock gesture (deep link / closed ctx).
  // It is the T13 Ready-click fallback, not an unattended resume: no code path outside this
  // handler constructs an AudioContext or calls resume().
  const onEnableAudio = async (): Promise<void> => {
    if (slot === undefined || selectionId === null) return;
    setGateError(null);
    try {
      const ctx = new AudioContext();
      await ctx.resume();
      const res = await fetch(`/songs/${slot.audioName}.webm`);
      if (!res.ok) throw new Error(`could not load the audio track (HTTP ${res.status})`);
      const buffer = await ctx.decodeAudioData(await res.arrayBuffer());
      const next: AudioHandoff = { ctx, buffer, audioName: slot.audioName, poolId: slot.id, selectionId };
      storeAudioHandoff(next);
      setHandoff(next);
    } catch (e) {
      setGateError(e instanceof Error ? e.message : "audio could not be enabled");
    }
  };

  const own = room.players.find((p) => p.slot === room.mySlot) ?? null;
  const opp = room.players.find((p) => p.slot !== room.mySlot) ?? null;
  const slotNames = useMemo(
    () => ({ p1: room.players.find((p) => p.slot === 1)?.displayName ?? "Player 1", p2: room.players.find((p) => p.slot === 2)?.displayName ?? "Player 2" }),
    [room.players],
  );
  // W5 T15 — the round overlay's countdown readout: project the server-domain
  // `deadlineMs` (the `result_advance` alarm instant) through the connection's
  // ClockAnchor into the client's perf domain. PRESENTATION only — the server
  // advances on its absolute alarm. While the anchor is unsynced, the full
  // RESULT_ADVANCE_MS window renders (the countdown is cosmetic then).
  const roundResultRemainingMs =
    room.deadlineMs !== null
      ? connRef.current?.anchor !== null && connRef.current?.anchor !== undefined
        ? Math.max(0, room.deadlineMs - serverNowMs(connRef.current.anchor, performance.now()))
        : RESULT_ADVANCE_MS
      : RESULT_ADVANCE_MS;
  // W5 T16 (D42) — the sender's OWN background rule (the menu field the page
  // paints behind the playfield). `null` until the connection's own rule is
  // supplied (a fresh join pushes it to the DO's snapshot).
  const ownRule = room.getBackgroundRule();
  const router = useRouter();

  // Task 7 shared-app mode: the duel playfield renders into the global
  // ambient stage's canvas (zIndex:-1) — same as the solo path. An opaque
  // var(--bg) <main> (or the .db-bg base wash) would paint over it and
  // hide the lanes/notes; the CSS field layers stay see-through.
  return (
    <main className="fixed inset-0" style={{ background: "transparent" }}>
      {/* W5 T16 (D42) — the in-match field. NOT the living menù field: the
          gameplay background is a separate, quieter layer (§3.3). Each pane
          renders from the SENDER's OWN rule (P1-2) — the sender's rule is
          the one this connection owns; the opponent's is theirs. */}
      <Background
        style={ownRule?.style ?? "solid"}
        dim={ownRule?.dim ?? 100}
        motion={ownRule?.motion ?? false}
        songKey={ownRule?.style === "art" ? (room.round?.poolId === "taps" ? "file:w1-fixture" : "file:w4-short") : undefined}
      />
      {graphicsUnsupported ? (
        <UnsupportedDevice onLeave={() => router.push("/library")} />
      ) : fatal !== null ? (
        <div className="flex h-full w-full flex-col items-center justify-center gap-4 p-4">
          <TerminalNotice code={fatal} onLeave={() => window.location.assign("/room")} />
        </div>
      ) : lateStart ? (
        // W5 T19 (item 4) — the visible "start missed" surface. The round's
        // sweep deadlines passed before we reached the play page; input is
        // disabled (the playfield wrapper below is not rendered, so no
        // keydown/keyup listeners are attached and no engine judgements
        // can fire) and the user sees this state instead of a silent t=0
        // front-replay clamp. The `onEnableAudio` gate is also suppressed
        // (no audio context is built for a round that cannot be played).
        <div
          data-testid="late-start"
          role="alert"
          className="flex h-full w-full flex-col items-center justify-center gap-4 p-4 text-center"
        >
          <h2 className="text-xl">Start missed</h2>
          <p className="max-w-sm text-sm text-balance" style={{ color: "var(--text-dim)" }}>
            The round began before the clock could be synced — the song's early targets
            have already passed the judgement window.
          </p>
          <button
            type="button"
            onClick={() => window.location.assign("/room")}
            className="rounded bg-[var(--you)] px-4 py-2 text-sm font-medium text-[var(--bg)]"
          >
            Return to room
          </button>
        </div>
      ) : (
        <>
          {/* M-03: the interactive surface. The room overlays below (RoundResult /
              MatchResult) are SIBLINGS of this wrapper, so their Dialog inerts this
              node and the panel stays focusable. */}
          <div ref={playSurfaceRef} className="absolute inset-0 mobile-play-surface">
      <canvas ref={canvasRef} className="h-full w-full mobile-play-canvas" data-testid="highway" />
      {/* (canvas + HUD live in the wrapper; the overlays render after it) */}

      {/* §6.2 two-pane HUD: opponent left (magenta `--opp`), you right (`--you`). Every number
          is the DO's ACKED value from `state` — never the local engine's. */}
      <div className="mobile-duel-hud pointer-events-none absolute inset-x-0 top-0 flex items-start justify-between gap-4 p-4">
        <div data-testid="opp-hud" className="flex min-w-0 max-w-[45%] flex-col" style={{ color: "var(--opp)", fontFamily: "var(--font-mono)" }}>
          <span className="truncate text-xs" style={{ color: "var(--text-dim)" }}>
            {opp?.displayName ?? "opponent"}
          </span>
          <span data-testid="opp-score" className="text-2xl">
            {opp?.score ?? 0}
          </span>
          <span className="truncate text-xs" style={{ color: "var(--text-dim)" }}>
            {((opp?.accuracy ?? 0) * 100).toFixed(2)}% · combo {opp?.combo ?? 0}
          </span>
        </div>
        <div data-testid="own-hud" className="flex min-w-0 max-w-[45%] flex-col items-end" style={{ color: "var(--you)", fontFamily: "var(--font-mono)" }}>
          <span className="truncate text-xs" style={{ color: "var(--text-dim)" }}>
            {own?.displayName ?? "you"}
          </span>
          <span data-testid="own-score" className="text-2xl">
            {own?.score ?? 0}
          </span>
          <span className="truncate text-xs" style={{ color: "var(--text-dim)" }}>
            {((own?.accuracy ?? 0) * 100).toFixed(2)}% · combo {own?.combo ?? 0}
          </span>
        </div>
      </div>

      {roomInputReady && room.round !== null && roundResult === null && matchResultFrame === null && (
        <MobileLaneControls
          activeLanes={activeLanes}
          onLaneDown={(lane, timeStampMs) => mobileLaneInputRef.current?.down(lane, timeStampMs)}
          onLaneUp={(lane, timeStampMs) => mobileLaneInputRef.current?.up(lane, timeStampMs)}
        />
      )}

      {/* W5 T15 — the results overlays. The round overlay is the `round_result`
          frame (score + accuracy + winner + the PRESENTATION-only 4 s
          RESULT_ADVANCE_MS countdown; the server's absolute `result_advance`
          alarm advances the match). The match overlay is the `match_result`
          frame / the snapshot's persisted terminal result (the T12 re-join
          authority) with its two controls: Rematch (T12 `request_rematch`
          → a FRESH match, phase → PICKING) and Leave (`leave_room`).
          M-03: the interactive surface wrapper closes right before these
          overlays, so the round/match Dialog panels are SIBLINGS of the
          `playSurfaceRef` node (never descendants) and stay focusable. */}
      </div>
      {matchResultFrame !== null && (
        <MatchResult
          inertHost={playSurfaceRef}
          matchId={matchResultFrame.matchId}
          format={matchResultFrame.format}
          winner={matchResultFrame.winner}
          player1Wins={matchResultFrame.player1Wins}
          player2Wins={matchResultFrame.player2Wins}
          rounds={matchResultFrame.rounds}
          slotNames={{ p1: slotNames.p1, p2: slotNames.p2 }}
          onRematch={() => {
            room.requestRematch();
            // A rematch mints a FRESH matchId: the round overlay and the
            // terminal match overlay both reset to the next series.
            setMatchResultFrame(null);
            setRoundResult(null);
          }}
          onLeave={() => {
            room.leaveRoom();
            router.push("/room");
          }}
        />
      )}
      {matchResultFrame === null && roundResult !== null && room.round !== null && (
        <RoundResult
          inertHost={playSurfaceRef}
          roundId={roundResult.roundId}
          winner={roundResult.winner}
          forfeitBy={roundResult.forfeitBy}
          players={roundResult.players}
          remainingMs={roundResultRemainingMs}
          slotNames={{ p1: slotNames.p1, p2: slotNames.p2 }}
        />
      )}

      {!adopted && !lateStart && (
        <div data-testid="room-audio-gate" className="absolute inset-0 flex flex-col items-center justify-center gap-4" style={{ background: "var(--bg)" }}>
          {slot === undefined || selectionId === null ? (
            <p data-testid="room-waiting" className="text-sm" style={{ color: "var(--text-dim)", fontFamily: "var(--font-mono)" }}>
              Waiting for the round to start…
            </p>
          ) : (
            <button
              type="button"
              data-testid="room-enable-audio"
              onClick={() => void onEnableAudio()}
              className="cursor-pointer rounded-[10px] border text-base"
              style={{ padding: "var(--layout-button-padding)", borderColor: "var(--line)", background: "var(--surface)", color: "var(--text)", fontFamily: "var(--font-mono)" }}
            >
              Enable audio to play
            </button>
          )}
          {gateError !== null && (
            <p role="alert" data-testid="room-gate-error" className="text-sm" style={{ color: "var(--judge-miss)", fontFamily: "var(--font-mono)" }}>
              {gateError}
            </p>
          )}
          <p className="max-w-md px-4 text-center text-xs" style={{ color: "var(--text-dim)" }}>
            {ROOM_NOTICE}
          </p>
          <Link href="/room" className="text-xs" style={{ color: "var(--text-dim)" }}>
            Back to the room
          </Link>
        </div>
      )}
      {adopted && room.startAt === null && (
        <p data-testid="room-waiting-start" className="absolute inset-x-0 bottom-8 text-center text-sm" style={{ color: "var(--text-dim)", fontFamily: "var(--font-mono)" }}>
          Waiting for the shared start…
        </p>
      )}
      {/* W5 T13 — the visibility return banner: renders while the tab is
          hidden during a live round. The 20 s is the FORFEIT, not a pause —
          misses still accrue; the banner is a UI hint, never a contract. */}
        {returnBanner && room.phase === "PLAYING" && (
          <div data-testid="visibility-return-banner" className="absolute inset-x-0 top-1/2 z-20 -translate-y-1/2 pointer-events-none flex items-center justify-center px-4" role="status">
            <div className="rounded-[10px] border px-6 py-4 text-center" style={{ borderColor: "var(--line)", background: "var(--surface)", fontFamily: "var(--font-mono)" }}>
              <p className="text-base" style={{ color: "var(--text)" }}>Tab hidden — the round keeps running</p>
              <p className="mt-1 text-xs" style={{ color: "var(--text-dim)" }}>Return within 20 s or the round is forfeited</p>
            </div>
          </div>
        )}
      </>
      )}
    </main>
  );
}
