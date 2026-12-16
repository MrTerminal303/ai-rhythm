// Task 14 — the calibration page's visual flash window (ms) before each beat.
// Its own module because Next's App Router type-checks page.tsx exports down
// to the route contract (default/metadata/…), so the page cannot export it.
export const FLASH_LEAD_MS = 60;
