// P2-12 R29 — pure move of noteY() from renderer-webgl.ts.
// The function is byte-identical to the W4 version: it takes the visual offset in px
// (derived by the caller from the ms setting at the current scroll speed), so no
// renderer-internal state is captured here.
//
// `downscroll` mirrors the result about the hit line so notes approach the judgement
// line from ABOVE. Both directions meet exactly at the hit line.
//
// W4 fix r1: the returned y is the note's LEADING EDGE (not its centre). The caller
// draws the note body ABOVE the returned y in upscroll, or BELOW it in downscroll.
//
// `visualOffsetPx` shifts the whole playfield toward the player's perceptual line
// WITHOUT touching judging: positive moves notes DOWN (they appear later), negative
// moves them UP. Presentation only — it must never reach the input path (C10).

export function noteY(
  noteT: number,
  chartTimeMs: number,
  hitLineY: number,
  scrollPxPerMs: number,
  downscroll = false,
  visualOffsetPx = 0,
): number {
  const y = hitLineY - (noteT - chartTimeMs) * scrollPxPerMs;
  const mirrored = downscroll ? 2 * hitLineY - y : y;
  // Under downscroll the playfield is flipped, so a downward screen shift is an upward
  // timeline shift: negate the offset to keep "positive = notes appear later" true in both
  // scroll directions.
  return mirrored + (downscroll ? -visualOffsetPx : visualOffsetPx);
}
