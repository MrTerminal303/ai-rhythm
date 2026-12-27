// T37 — editor test-play mode.
// Spawns the REAL gameplay renderer + real GameEngine from the editor's cursor chart-time,
// inside the editor page (no route change). Judgement identity: the same GameEngine module
// judges notes here as in /play — identical note-timing inputs → identical outcomes.
//
// Constraints:
//   - No score store writes (test-play never touches lastRunStore / buildRunResult).
//   - No room frames / sockets (solo path only).
//   - No skill activation or buffs (createFxFrameHandler is never constructed here).
//   - Leaving test-play tears down the renderer, engine, audio clock and returns
//     to the editing view with all unsaved editor state intact (state lives in the page,
//     not in test-play).
import { GameEngine } from "../../engine/engine.js";
import { AudioClock } from "../../engine/audio-clock.js";
import type { GameClock } from "../../engine/clock.js";
import type { GameSnapshot, Renderer } from "../../engine/types.js";
import type { Beatmap } from "@airhythm/shared";
import { initPixiRenderer } from "../../engine/pixi-init.js";
import { loadCalibration } from "../../calibration-store.js";
import { lanesToKeyMap } from "../../engine/controller.js";
import { getSetting } from "../../settings/settings.js";
import { asAudioOffsetMs } from "../../engine/branded.js";

export interface TestPlayRun {
  /** The real GameEngine — same module that judges in /play. */
  readonly engine: GameEngine;
  /** The AudioClock driving chart time. */
  readonly clock: GameClock;
  /** The real PixiRenderer (Renderer interface). */
  readonly renderer: Renderer;
  /** Tear down renderer, engine, audio clock, input listeners. Returns to editing view. */
  dispose(): void;
}

interface StartOpts {
  canvas: HTMLCanvasElement;
  chart: Beatmap;
  audioBuffer: AudioBuffer;
  onSnapshot?: (snap: GameSnapshot) => void;
}

export async function startTestPlay(opts: StartOpts): Promise<TestPlayRun> {
  const { canvas, chart, audioBuffer, onSnapshot } = opts;
  const audioCtx = new AudioContext();

  const presentation = {
    intensity: "full" as const,
    scrollSpeed: getSetting("scrollSpeed"),
    downscroll: getSetting("downscroll"),
    visualOffsetMs: getSetting("visualOffsetMs"),
    dividers: getSetting("dividers"),
    keyIndicators: getSetting("keyIndicators"),
  };

  // The real init cascade (tier probe → atlas → PixiRenderer); awaits GL readiness
  // before the engine is constructed — /play's A9 ordering (renderer before engine).
  const renderer = await initPixiRenderer({ canvas, chart, presentation });
  const clock = new AudioClock(audioCtx, { get: () => ({}) as never });
  clock.setOutput(audioCtx.destination);
  clock.load(audioBuffer, asAudioOffsetMs(chart.song.audioOffsetMs));

  const engine = new GameEngine({
    chart,
    clock,
    renderer,
    deviceCalibrationOffsetMs: loadCalibration() ?? undefined,
  });

  if (onSnapshot) onSnapshot(engine.snapshot());

  // W3 T22: the SAME settings-sourced lane map /play judges through (rebind-aware).
  const laneMap = lanesToKeyMap(getSetting("keybinds").lanes);
  const heldLanes = new Set<number>();

  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.repeat) return;
    const lane = laneMap[e.key.toLowerCase()];
    if (lane === undefined || heldLanes.has(lane)) return;
    heldLanes.add(lane);
    engine.judge(lane, clock.chartTimeMs());
    if (onSnapshot) onSnapshot(engine.snapshot());
  };

  const onKeyUp = (e: KeyboardEvent): void => {
    const lane = laneMap[e.key.toLowerCase()];
    if (lane === undefined) return;
    heldLanes.delete(lane);
    engine.release(lane, clock.chartTimeMs());
    if (onSnapshot) onSnapshot(engine.snapshot());
  };

  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);

  clock.start();

  return {
    engine,
    clock,
    renderer,
    dispose(): void {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      clock.stop();
      renderer.dispose();
      void audioCtx.close();
    },
  };
}
