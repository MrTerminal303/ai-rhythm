# ensomi-test-fixtures (T30 evidence)

The T30 fixture set is NOT a copy — the gate suite reads the PUBLISHED fixture in place,
so there is exactly one source of truth and no drift:

- `apps/web/public/ensomi-r2/examples/hesitation-snow/receipt.json`
- `apps/web/public/ensomi-r2/examples/hesitation-snow/generated.osu`

Recorded identities (2026-12-10):

| File | Bytes | SHA-256 |
|------|-------|---------|
| receipt.json | 4400 | `1988a4cb16bc68880f5dd1278f73aeb2144a5de3b5595b4b1e1cfa498c80f4f0` |
| generated.osu | 33207 | `c5138bafe7bc13d4cb74688f83d2908fd96c77a7713a1853da2602a7493a08c6` |

## Fixture properties pinned by the gate suite

- 1214 objects = 1207 taps + 7 holds; lane histogram [310, 307, 311, 286].
- Hold overlap case (brief Step 8): hold lane 2 [139200..139644] with separate-lane taps
  lane 1 @139311 and lane 0 @139533 inside the span.
- Timing: single point t=978, bpm 135, meter 4. Metadata: "Hesitation Snow -version 2024-
  (Cut Ver.)" / fripSide / Ensomi / "Ensomi P1 s0". Derived durationMs 153868.
- The raw `.osu` carries the provenance comment `// rows=46b6ca378701 r2=e67f388d2f10
  seed=0` INSIDE `[TimingPoints]`; the app parser rejects it by design — the suite
  models the worker's shiftTimeline cleaning (strip `//` lines; shift and sample-zero
  are no-ops here: minT = 978, sample fields already 0).

## Audio sidecar

ABSENT: no `.ogg`/`.wav`/`.mp3` anywhere under `public/ensomi-r2`; the receipt names
`audio.ogg` and carries NO `durationSeconds` / `audioSha256` fields. Step 10 recorded
NOT_RUN/absent (never invented). If an audio fixture is later added, place it at
`apps/web/public/ensomi-r2/examples/hesitation-snow/audio.ogg` and record its SHA-256 +
decoded duration HERE and in `evidence/v4/ensomi-gate.md`.

Demo-upload candidate for a controller-run Step 9 (not part of this fixture set):
`apps/web/public/audio/click-track.wav` — 1,323,044 bytes, 22050 Hz mono 16-bit,
30000 ms, SHA-256 `345381510c49304d9b6f8fa19180d73831e2a6102c5e4178ec51f1837b25534f`.
