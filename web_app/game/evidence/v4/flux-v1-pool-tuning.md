# flux-v1 pool tuning (operator ask 2026-11-24)

**Complaints (all 4 pool songs):** (1) notes don't meet the beat, (2) too many notes / too
fast, (3) no perceptible holds. **Plus:** commit the pool charts as osu!mania `.osu`
(importable), not the flux-v1 JSON.

## Root causes (in packages/chartgen)
- **Beat miss:** `onsetsFromFlux` peak-picks raw spectral flux → notes land on envelope
  peaks, NEVER snapped to the beat grid. `detectBeat` only set the timing BPM, it did not
  quantize the notes.
- **Too dense:** `DEFAULT_TARGET_NPS = 7` + `CHORD_PROBABILITY = 0.2` is the §13.4 *cap*,
  not a pool-appropriate default.
- **No holds:** `HOLD_DURATION_MS = 300` is shorter than one beat (~460 ms @130 BPM), so
  holds read as taps.

## Fixes (flux-v1.ts + the pool gen path)
1. **Beat-snap** — new `snapOnsetsToBeat(onsets, beatMs)`: each onset snaps to the nearest
   quarter/eighth/sixteenth of the detected beat (only when within ¼ beat — never drags a
   free onset onto a distant grid line). Wired into `generateCandidateFromFlux`. This is the
   step every real auto-chart (AutoOsu/TCP/MALer) adds.
2. **Lower pool NPS** — `POOL_TARGET_NPS = 4.5` (was 7). The §13.4 cap (7) still bounds all
   generation; 4.5 is the pool's casual target.
3. **No pool chords** — `POOL_CHORD_PROBABILITY = 0` (new `chordProbability` option threaded
   through `GenerateOptions` → `ResolvedGenerateOptions` → `assignLanes`).
4. **Beat-quantized holds** — `HOLD_DURATION_MS` is now `HOLD_BEATS × beatMs` (1 beat, ≥250
   ms floor), so a hold spans a real musical duration (~460 ms @130 BPM), not a fixed 300 ms.
5. **Post-snap dedupe** — beat-snap can merge nearby onsets onto one grid line; the
   zero-chord pool drops a later same-time note in an adjacent lane (snap artifact, not an
   intended chord), and a final-chart jack-cap pass drops a 3rd+ consecutive same-lane tap
   (keeps §13.4 valid on the final chart, not just the draft).

## Result (regenerated + re-exported)
| chart | NPS (notes/dur) | notes | holds |
|---|---|---|---|
| ascend | 2.92 | 663 | 103 |
| starting-over | 2.85 | 826 | 118 |
| lost-utopia | 2.96 | 553 | 78 |
| extended | 2.64 | 522 | 84 |

(NPS before: 6.12–6.97. Now ~2.6–3.0 — casual. Holds 78–118, each ~1 detected beat.)

## osu!mania export
- The 4 pool slots now commit as `apps/web/public/songs/pool-*.osu` (v14 mania, Mode 3,
  CircleSize 4, `AudioFilename: pool-*.webm`), generated via `exportOsu` from the same
  canonical fixtures (`packages/beatmap-formats/scripts/export-pool-osu.test.ts`).
- `gen-pool.ts` SLOTS flipped the 4 pool slots to `kind: "osu"` → regenerated
  `pool.generated.ts` (POOL.length === 6).
- Importable via the existing `/import` page + playable in external osu!mania (note: the
  audio is Opus-in-WebM; rename to `.ogg`/re-encode to mp3 for osu! builds that don't accept webm).

## Gates (controller-verified)
- `pnpm -r typecheck` 0 errors.
- shared 111 / beatmap-formats 66 / chartgen 101 — all pass.
- gen-pool drift + pool floor (6) + osu-export round-trip — green.

## CRNN/ONNX note
The osu! CRNN (AutoOsu / mania-gen) CAN run in-browser via onnxruntime-web WASM (the W3 D26
spike proved the plumbing: 17.98 s for a 4-min song). But there's no committed mania `.onnx`
in the repo (only the W3 toy spike model) — you'd export an AutoOsu/mania-gen checkpoint to
ONNX off-repo first. Recommended: keep flux-v1 (now tuned) as the V1 default (D54); defer
CRNN to V1.1.
