# W9 room picker — uploaded-audio / imported-beatmap activation gap — 2026-12-27

Status: **SOURCE GAP / PARTIAL PIPELINE / NOT RUN**. This is a source audit. No Worker integration tests, browser tests, Supabase upload/download, or live activation were run.

## What is implemented

- The shared pick-input contract supports four combinations: pool audio + pool beatmap, pool audio + imported beatmap, uploaded audio + pool beatmap, and uploaded audio + imported beatmap (`packages/shared/src/multiplayer/selection.ts`).
- The Worker persists canonical `Selection` objects in `round_selections`; uploaded objects have server-owned object key, verified audio hash and metadata.
- The Worker has `getRoundSelection()` and signed download URL handling for non-pool audio (`apps/worker/src/room/audio-intent.ts`, `room-do.ts`).
- The lobby picker has an upload-audio flow and relays progress to the opponent.

## Broken end-to-end path

1. **Picker progress completes, but Ready is falsely enabled for upload-only selection.** `apps/web/src/app/room/page.tsx` sets `hasPool = selectedPoolId !== null || uploadClaim !== null`; an uploaded claim therefore enables Ready even though `onReady()` immediately returns when `selectedPoolId === null`.
2. **Ready decoding is pool-only.** The lobby Ready path fetches `/songs/${slot.audioName}.webm`; it does not request or decode the uploaded audio via the existing signed-download path.
3. **Connection readiness is pool-only.** `apps/web/src/multiplayer/connection.ts` `ready()` requires `poolSlot(selectedPoolId)` and derives both hashes from that slot. It cannot send the uploaded selection's trusted metadata/hash.
4. **Durable Object readiness is pool-only.** `handleClientReady()` resolves `poolSlot(room.selected_pool_id)` and validates the ready frame against that pool slot. An upload selection leaves `selected_pool_id` null, so it cannot pass this gate.
5. **Activation planning is pool-only.** `apps/worker/src/room/selection.ts` `planActivation()` accepts a `PoolId`, loads `poolSlot()`, verifies only the bundled chart, and builds target timing from that slot. It does not resolve `beatmapSource === "import"` or an uploaded audio source.
6. **Canonical selection is missing from snapshots.** `packages/shared/src/protocol.ts` already defines `snapshot.room.selection` as `canonicalSelectionSchema.nullable()`, but `apps/worker/src/room-do.ts` serializes `selection: null` unconditionally. The client `RoomSnapshot` currently does not retain/consume the canonical selection. This also impairs reconnect/refresh restoration for non-pool selections.

## Recommended complete repair

- Create a safe, explicit snapshot selection descriptor; do not casually expose private `audioObjectKey` or other server-only storage details. Decide how imported chart bytes are re-served to both clients and how large payloads are bounded.
- Resolve canonical audio + beatmap source from `round_selections` in the DO; validate both hashes independently. Pool audio uses its generated manifest; uploaded audio must be `verified` and its audio hash must match the `audio_intents` row.
- Extend the activation planner to consume a validated canonical chart source, not just `PoolId`. For imported beatmaps, parse the exact persisted selection payload, validate the Beatmap schema, canonicalize/hash with the shared canonical contract, derive targets and chart end from that parsed chart, and fail closed on any drift.
- Implement a symmetric client preload path: bundled fetch for pool audio; signed download URL + hash validation + decode for upload audio. Both players must load the same audio identity before Ready is counted.
- Have `client_ready` submit selection ID plus trusted-source identifiers/hashes that the DO independently resolves; the client cannot assert its own selected hash. Maintain distinct audio and beatmap hashes.
- Add full two-client tests for all four selection variants, picker progress, client ready, both-ready activation, start_at, refresh/rejoin, one-side hash mismatch and stale selection replacement. Test uploaded-audio failure paths (expired signed URL, missing object, wrong digest, unsupported media, decode failure) and ensure neither player starts alone.

## Acceptance status

| Requirement | Status |
|---|---|
| Pool audio + pool chart Ready / activation | Existing pool flow; user tests required |
| Pool audio + imported chart | PARTIAL / NOT ACCEPTED |
| Uploaded audio + pool chart | Picker/upload partial; Ready/activation not supported |
| Uploaded audio + imported chart | Picker upload + chart pick schemas exist; Ready/activation not supported |
| Snapshot/reconnect canonical selection | Worker currently sends `selection: null`; client drops it |
| Two-client end-to-end validation of the four variants | NOT RUN |

**Release blocker:** do not mark T42/T40 multiplayer selection complete while the uploaded/imported branches cannot reach a symmetric Ready → activation → playback state. A pool-only run cannot prove the other three variants.
