/**
 * Sound Map (E8) — V1 selected audio set.
 *
 * Keeps the demo's synthesized audio cues and adds a small selected source
 * pack palette; no whole-pack runtime import.
 *
 * Per §E8:
 *   - Menu hover / select / confirm: 2–3 distinct Kenney Interface/Sci-fi
 *     Sound (CC0) clips at low volume; no repeated hover noise
 *   - Ready / room transition: one Kenney clip per server state change
 *   - Telegraph / cast / shield / cleanse: distinct, non-masking cues;
 *     telegraph always intelligible over music
 *   - Small hit tick / countdown / combo milestone: demo Web Audio synthesis
 *     (OscillatorNode) scheduled on AudioContext time
 *   - Optional digital accent: Kenney Digital Audio (CC0), selected files
 *     — only if it fills a specific missing cue
 *   - Total downloaded runtime SFX ≤ 8 clips
 *   - SFX never touch the judgement clock; gameplay audio uses the same
 *     AudioContext timeline. Do not let hit ticks mask telegraph/cast cues.
 *
 * Clip limit and provenance (from §E8 H10 / E9):
 *   - H10 acquires source packs; T10 auditions and selects a maximum of 8
 *     real runtime SFX clips across Interface/Sci-fi/Digital Audio
 *   - Synthesized demo cues remain `owned`; do not attribute them to Kenney
 *   - Selected raw source files kept in `assets/src` (`ships=n`)
 *   - Optimized outputs in `assets/build` (`ships=y`)
 *   - Ogg support check in T10; if Safari needs fallback, transcode via
 *     asset pipeline; SFX ≤ 50 KB each, preload selected SFX, load music on demand
 */

export type SoundClip = {
  /** Unique identifier for this clip. */
  id: string;
  /** Name/label for the clip. */
  name: string;
  /** URL or path to the audio file. `null` for synthesized clips (no file). */
  url: string | null;
  /** Duration in seconds. */
  durationMs: number;
  /** Volume 0.0–1.0. */
  volume: number;
  /** Category: "menu", "telegraph", "cast", "hit", "countdown", "milestone" */
  category: "menu" | "telegraph" | "cast" | "hit" | "countdown" | "milestone";
  /** Whether this is a synthesized demo clip (owned) or selected source (CC0). */
  isSynthesized: boolean;
};

/** All V1 sound clips — selected runtime set (max 8) + synthesized cues. */
export const V1_SOUND_MAP: ReadonlyArray<SoundClip> = [
  // Menu hover/select/confirm (2 clips)
  {
    id: "menu-hover",
    name: "Menu hover",
    url: "/assets/sfx/menu-hover.ogg",
    durationMs: 80,
    volume: 0.15,
    category: "menu",
    isSynthesized: false,
  },
  {
    id: "menu-select",
    name: "Menu select",
    url: "/assets/sfx/menu-select.ogg",
    durationMs: 120,
    volume: 0.2,
    category: "menu",
    isSynthesized: false,
  },

  // Telegraph / cast / shield / cleanse (3 clips — one per type group)
  {
    id: "telegraph-flip",
    name: "Telegraph flip",
    url: "/assets/sfx/telegraph-flip.ogg",
    durationMs: 200,
    volume: 0.25,
    category: "telegraph",
    isSynthesized: false,
  },
  {
    id: "telegraph-blur",
    name: "Telegraph blur",
    url: "/assets/sfx/telegraph-blur.ogg",
    durationMs: 200,
    volume: 0.25,
    category: "telegraph",
    isSynthesized: false,
  },
  {
    id: "cast-shield",
    name: "Cast shield",
    url: "/assets/sfx/cast-shield.ogg",
    durationMs: 150,
    volume: 0.3,
    category: "cast",
    isSynthesized: false,
  },
  {
    id: "cast-cleanse",
    name: "Cast cleanse",
    url: "/assets/sfx/cast-cleanse.ogg",
    durationMs: 150,
    volume: 0.3,
    category: "cast",
    isSynthesized: false,
  },

  // Small hit tick (synthesized demo — owned)
  {
    id: "hit-tick",
    name: "Hit tick",
    url: null, // synthesized via Web Audio API
    durationMs: 50,
    volume: 0.35,
    category: "hit",
    isSynthesized: true,
  },

  // Countdown (synthesized demo — owned)
  {
    id: "countdown-3",
    name: "Countdown 3",
    url: null, // synthesized via Web Audio API
    durationMs: 300,
    volume: 0.4,
    category: "countdown",
    isSynthesized: true,
  },
  {
    id: "countdown-2",
    name: "Countdown 2",
    url: null, // synthesized via Web Audio API
    durationMs: 300,
    volume: 0.4,
    category: "countdown",
    isSynthesized: true,
  },
  {
    id: "countdown-1",
    name: "Countdown 1",
    url: null, // synthesized via Web Audio API
    durationMs: 300,
    volume: 0.4,
    category: "countdown",
    isSynthesized: true,
  },
  {
    id: "countdown-go",
    name: "Countdown GO",
    url: null, // synthesized via Web Audio API
    durationMs: 300,
    volume: 0.5,
    category: "countdown",
    isSynthesized: true,
  },

  // Combo milestone (synthesized demo — owned)
  {
    id: "combo-50",
    name: "Combo 50",
    url: null, // synthesized via Web Audio API
    durationMs: 400,
    volume: 0.3,
    category: "milestone",
    isSynthesized: true,
  },
  {
    id: "combo-100",
    name: "Combo 100",
    url: null, // synthesized via Web Audio API
    durationMs: 400,
    volume: 0.3,
    category: "milestone",
    isSynthesized: true,
  },
  {
    id: "combo-200",
    name: "Combo 200",
    url: null, // synthesized via Web Audio API
    durationMs: 400,
    volume: 0.3,
    category: "milestone",
    isSynthesized: true,
  },

  // Optional digital accent (if needed — fills specific missing cue)
  {
    id: "digital-accent",
    name: "Digital accent",
    url: "/assets/sfx/digital-accent.ogg",
    durationMs: 100,
    volume: 0.1,
    category: "telegraph",
    isSynthesized: false,
  },
];

/** Maximum number of runtime SFX clips (from §E8). */
export const V1_MAX_SFX_CLIP = 8;

/** Get only the non-synthesized (selected source) clips from the V1 sound map. */
export function getSelectedSfxClips(): ReadonlyArray<SoundClip> {
  return V1_SOUND_MAP.filter((clip) => !clip.isSynthesized);
}

/** Get only the synthesized (demo-owned) clips from the V1 sound map. */
export function getSynthesizedClips(): ReadonlyArray<SoundClip> {
  return V1_SOUND_MAP.filter((clip) => clip.isSynthesized);
}

/** Get clipped to the max SFX count (from §E8). */
export function getClippedSfxClips(clips: ReadonlyArray<SoundClip>): ReadonlyArray<SoundClip> {
  return clips.slice(0, V1_MAX_SFX_CLIP);
}