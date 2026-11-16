// W5 T19 (item 11) — the ONE flash-window source of truth. The opponent
// pane's cull windows (opp-flash.ts) and the renderer's own-pane flash fades
// (renderer-webgl.ts / renderer-pixi.ts) both use 200 ms (hit) / 400 ms
// (miss); the constants are restated in two places, which is the defect this
// module collapses. Import from here — do not restate the values.

/** The hit flash fades out over 200 ms from the transition frame. */
export const HIT_FLASH_MS = 200;
/** The missed flash fades out over 400 ms (the HUD MISS red read). */
export const MISS_FLASH_MS = 400;
