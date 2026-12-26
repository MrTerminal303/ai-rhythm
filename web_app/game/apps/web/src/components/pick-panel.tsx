"use client";

// W5 T11 — the turn-based picker. Three working tabs (Upload audio / Upload
// beatmap / Pool) + the DISABLED YouTube tab (W10). The picker slot is the
// SERVER's truth (`snapshot.room.pickerSlot`): when `mySlot !== pickerSlot`
// the panel renders the watcher view ("Player is choosing…" + the shared
// progress bar) and NO tabs.
//
// P1-6 R29 — the trust boundary: `onPick` carries the UNTRUSTED browser input
// (PickSelectionInput) and NOTHING else. No selectionId, no content hashes,
// no upload objectKey, no verified metadata — the DO resolves the input into
// the canonical Selection from its own trusted state. The four emitted shapes
// are exactly the four `pickSelectionInputSchema` variants.

import { useState } from "react";
import { POOL, type PickSelectionInput } from "@airhythm/shared";
import { Dialog } from "./dialog.js";

export interface PickPanelProps {
  pickerSlot: "p1" | "p2";
  mySlot: "p1" | "p2" | null;
  /** W5 T20b F3 — the room's current phase (the snapshot's `room.phase`).
   *  When the room is in PREPARING (a pick has already committed a
   *  selection), the DO's `handlePick` phase guard refuses a fresh
   *  pool-pool pick with `stale_selection` — the picker view's Pool tab
   *  is the INITIAL pick only (PICKING → PREPARING). A PREPARING re-pick
   *  is the picker's own `submitPick` call (the upload-audio tab's
   *  `uploadPool` variant + the upload-beatmap tab's `poolImport` /
   *  `uploadImport` variants), NOT a fresh pool-pool click. The Pool tab
   *  is HIDDEN when `phase === "PREPARING"` (a committed selection is
   *  already active; a pool-pool re-pick is refused). */
  phase?: "LOBBY" | "PICKING" | "PICKING_FINAL" | "PREPARING" | "SYNC_START" | "PLAYING" | "ROUND_RESULT" | "MATCH_RESULT" | "EXPIRED" | null;
  deadlineMs: number | null;
  remainingMs: number | null;
  /** W5 T11 fix round 3 — the PICK-phase deadline readout, projected from the
   *  DO's `pickDeadlineMs` through the ClockAnchor (does NOT depend on the
   *  activation anchor, so it renders in LOBBY/PICKING). Null while
   *  unanchored / no deadline. */
  pickDeadlineRemainingMs: number | null;
  onPick: (selection: PickSelectionInput) => void;
  onProgress: (stage: "upload" | "download" | "decode", pct: number) => void;
  /** The Upload-audio tab's file-input callback: the page's `onUploadAudioFile`
   *  (requestUploadIntent → PUT → audioAcked → the upload claim). The spec's
   *  audio-verify rows drive it through `setInputFiles` on `pick-audio-file`. */
  onAudioFile?: (file: File | null) => void;
  opponentProgress: number | null;
  /** The uploaded audio's claim (uploadId + ext) — set by the Upload-audio
   *  tab's upload flow; the pick carries ONLY `uploadId` (the DO owns the
   *  objectKey + verified metadata). */
  uploadedAudio?: { uploadId: string; ext: "mp3" | "webm" } | null;
  /** True while the Upload-audio tab's upload is in flight (drives the
   *  shared progress bar the opponent sees). */
  uploading?: boolean;
  /** M-03: the playfield wrapper to `inert` while this overlay is open (the
   *  Dialog's `inertHost`) — the room page passes its own `playSurfaceRef`
   *  wrapper, never the raw `<main>`. */
  inertHost?: HTMLElement | { readonly current: HTMLElement | null } | null;
}

type Tab = "pool" | "upload-audio" | "upload-beatmap";

const TABS: ReadonlyArray<{ id: Tab; label: string }> = [
  { id: "upload-audio", label: "Upload audio" },
  { id: "upload-beatmap", label: "Upload beatmap" },
  { id: "pool", label: "Pool" },
];

export function PickPanel(p: PickPanelProps) {
  // W5 F3 modal-block fix: the room leaves PICKING when the pick commits (phase → PREPARING).
  // The DO retains `pickerSlot` into PREPARING, so the page keeps this panel mounted; its Dialog
  // is a full-viewport `absolute inset-0` overlay (M-03) that intercepts pointer events on the
  // sibling `room-ready` button — Playwright's `locator.click` stalls with "intercepts pointer
  // events". Once the room is past PICKING/PICKING_FINAL the pick surface is closed: the whole
  // Dialog unmounts (not just the Pool tab), so the overlay is gone and `room-ready` is clickable.
  // `phase` undefined (unit-test default) renders mounted — preserves the no-phase rows.
  const phaseOpen = p.phase === undefined || p.phase === null || p.phase === "LOBBY" || p.phase === "PICKING" || p.phase === "PICKING_FINAL";
  const [tab, setTab] = useState<Tab>("pool");
  // W5 T11 fix round 1 — the Upload-beatmap tab's imported .osu text (the
  // `beatmapInline` the poolImport/uploadImport input variants carry).
  const [beatmapInline, setBeatmapInline] = useState<string | null>(null);
  // W5 T11 fix round 3 — the PICK-phase deadline readout. `remainingMs()`
  // reads `snapshot.startAt` (null until activation), so we read the DO's own
  // `pickDeadlineMs` through the ClockAnchor instead: the seconds readout does
  // not depend on the activation anchor and renders in LOBBY/PICKING.
  const remainingSeconds =
    p.remainingMs === null ? null : Math.max(0, Math.ceil(p.remainingMs / 1000));
  const pickDeadlineSeconds =
    p.pickDeadlineRemainingMs === null ? null : Math.max(0, Math.ceil(p.pickDeadlineRemainingMs / 1000));
  const isPicker = p.mySlot !== null && p.mySlot === p.pickerSlot;

  // -- watcher view -------------------------------------------------------
  if (!isPicker) {
    // F3 — `open={phaseOpen}` (NOT an early `return null`): the Dialog must stay
    // MOUNTED so its `useEffect` cleanup clears the M-03 `inert` attribute on
    // `lobbySurfaceRef` when the room leaves PICKING. An early return would
    // unmount the Dialog entirely and skip that cleanup, leaving the sibling
    // `room-ready` inert — the non-picker's click would be blocked.
    return (
      // The watcher view is the SAME Dialog (M-03): the picker is a modal the
      // opponent drives, so the room behind is inert for this player too.
      <Dialog open={phaseOpen} labelledBy="pick-watcher-title" data-testid="pick-panel" inertHost={p.inertHost}>
        <section className="mobile-pick-panel flex flex-col gap-3" style={{ width: "100%", maxWidth: 540 }}>
          <h2 id="pick-watcher-title" className="text-sm" style={{ color: "var(--text-dim)" }}>
            Player is choosing…
          </h2>
          <div
            data-testid="pick-watcher-progress"
            aria-label="Player is choosing"
            className="h-2 w-full overflow-hidden rounded-full"
            style={{ background: "var(--surface)" }}
          >
            <div
              className="db-pulse-rail h-full rounded-full"
              style={{
                width: p.opponentProgress === null ? "0%" : `${Math.max(0, Math.min(100, p.opponentProgress))}%`,
                background: "var(--you)",
                transition: "width 180ms cubic-bezier(0.22, 1, 0.36, 1)",
              }}
            />
          </div>
          {/* W5 T11 fix round 3 — the watcher sees the SAME read-only pick
               deadline readout as the picker (the seconds remaining the
               opponent has to pick). Hidden while null (unanchored / no
               deadline). */}
          {pickDeadlineSeconds !== null && (
            <span data-testid="pick-deadline" className="text-xs font-mono" style={{ color: "var(--energy)" }}>
              {pickDeadlineSeconds}
            </span>
          )}
        </section>
      </Dialog>
    );
  }

  // -- picker view --------------------------------------------------------
  // W5 T20b F3 — a PREPARING-phase pick is a RE-PICK (the room already holds a
  // committed selection). The DO's `handlePick` handler's phase guard
  // (`row.phase !== "PICKING" && row.phase !== "PICKING_FINAL"`) refuses a
  // fresh pool-pool pick with `stale_selection` when the room is in PREPARING.
  // The UI's re-pick path is the `upload-audio` tab's `submitPick` (the
  // `uploadPool` variant) + the `upload-beatmap` tab's submit (the `poolImport`
  // / `uploadImport` variants) — NOT a fresh pool-pool click. The Pool tab is
  // HIDDEN when `phase === "PREPARING"` (a committed selection is already
  // active; a pool-pool re-pick is refused by the DO).
  const isPreparing = p.phase === "PREPARING";
  // The Upload-audio tab's pick: the claim carries ONLY the source keys the
  // uploadPool variant allows (type/audioSource/uploadId/beatmapSource/
  // poolBeatmapKey). The default beatmap source is the pool entry "short".
  const canSubmitAudio = tab === "upload-audio" && p.uploadedAudio !== null && p.uploadedAudio !== undefined;
  const submitPick = (): void => {
    if (!canSubmitAudio || p.uploadedAudio == null) return;
    p.onPick({
      audioSource: "upload",
      uploadId: p.uploadedAudio.uploadId,
      beatmapSource: "pool",
      poolBeatmapKey: "short",
    });
  };

  return (
    // W5 T17 (M-03/M-07) — the pick overlay is a Dialog: focus-in, the opaque
    // panel, and the rest of the room inert. Escape is NOT wired (the picker
    // has no Escape action — the deadline owns the exit).
    <Dialog open={phaseOpen} labelledBy="pick-title" data-testid="pick-panel" inertHost={p.inertHost}>
    <section className="mobile-pick-panel flex flex-col gap-3 db-chamfer-sm" style={{ width: "100%", maxWidth: 540 }}>
      {/* Tab bar: three working tabs + the DISABLED YouTube tab (W10). */}
      <h2 id="pick-title" className="text-sm" style={{ color: "var(--text-dim)" }}>
        Pick a track
      </h2>
      <div role="tablist" aria-label="Pick a track" className="flex flex-wrap gap-1.5">
        {TABS.filter((t) => !(isPreparing && t.id === "pool")).map((t) => (
          <button
            key={t.id}
            role="tab"
            data-testid={`pick-tab-${t.id}`}
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className="db-chamfer-sm flex-1 border px-2 py-2 text-xs"
            style={{
              borderColor: tab === t.id ? "var(--you)" : "var(--line)",
              color: tab === t.id ? "var(--you)" : "var(--text)",
              background: tab === t.id ? "var(--surface)" : "var(--bg)",
              borderLeftWidth: tab === t.id ? "3px" : undefined,
              borderLeftColor: tab === t.id ? "var(--you)" : undefined,
            }}
          >
            {t.label}
          </button>
        ))}
        <button
          role="tab"
          data-testid="pick-tab-youtube"
          aria-selected={false}
          disabled
          className="db-chamfer-sm flex-1 border px-2 py-2 text-xs"
          style={{ borderColor: "var(--line)", color: "var(--text-dim)", background: "var(--bg)", opacity: 0.65 }}
        >
          YouTube <span style={{ color: "var(--text-dim)" }}>(W10)</span>
        </button>
      </div>

      {/* Pool tab — bundled entries (the W4 picker). W5 T20b F3: HIDDEN when
       *  the room is in PREPARING (a committed selection is already active;
       *  a fresh pool-pool click is refused by the DO's `handlePick` phase
       *  guard with `stale_selection` — the re-pick path is the upload-audio
       *  tab's `submitPick` + the upload-beatmap tab's submit). */}
      {tab === "pool" && !isPreparing && (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {POOL.map((slot) => (
            <button
              key={slot.id}
              data-testid={`pick-pool-${slot.id}`}
              onClick={() =>
                p.onPick({
                  audioSource: "pool",
                  poolAudioKey: slot.id,
                  beatmapSource: "pool",
                  poolBeatmapKey: slot.id,
                })
              }
              className="db-chamfer-sm border px-4 py-3 text-sm"
              style={{
                borderColor: "var(--line)",
                background: "var(--surface)",
                color: "var(--text)",
              }}
            >
              {slot.id}
            </button>
          ))}
        </div>
      )}

      {/* Upload-audio tab — the claim is recorded by the page's upload flow;
           the submit emits the uploadPool input shape (uploadId only). */}
      {tab === "upload-audio" && (
        <div className="flex flex-col gap-2">
          {/* The spec's audio-verify rows drive this input: tampered audio bytes
               go here → onAudioFile → onUploadAudioFile → audio_acked. */}
          <input
            data-testid="pick-audio-file"
            type="file"
            accept="audio/mpeg,audio/mp4,audio/webm,.mp3,.m4a,.webm,.ogg,.opus"
            className="text-xs"
            onChange={(e) => {
              if (!p.onAudioFile) return;
              const f = e.target.files?.[0];
              if (f) p.onAudioFile(f);
            }}
          />
          <button
            data-testid="pick-submit"
            onClick={submitPick}
            disabled={!canSubmitAudio}
            className="rounded-[10px] border px-4 py-3 text-sm"
            style={{
              borderColor: "var(--line)",
              background: "var(--surface)",
              color: canSubmitAudio ? "var(--you)" : "var(--text-dim)",
            }}
          >
            Pick uploaded audio
          </button>
          {p.uploading && (
            <div
              data-testid="pick-upload-progress"
              aria-label="Uploading audio"
              className="relative h-2 w-full"
              style={{ background: "var(--surface_alt)" }}
            >
              <div
                className="db-pulse-rail absolute left-0 h-full rounded-full"
                style={{
                  width: "40%",
                  background: "var(--you)",
                  transition: "width 180ms cubic-bezier(0.22, 1, 0.36, 1)",
                }}
              />
            </div>
          )}
        </div>
      )}

      {/* Upload-beatmap tab — parse + hash → beatmapInline. The audio source
           is set independently (the Pool tab's audio or an uploaded audio).
           P1-2 R10: audioSource ⊥ beatmapSource. W5 T11 fix round 1 — the
           submit button emits the import-variant pick (`beatmapInline`), then
           fires progress("decode", 100) through the shared relay. */}
      {tab === "upload-beatmap" && (
        <div className="flex flex-col gap-2 text-xs" style={{ color: "var(--text-dim)" }}>
          <span>Import a beatmap (.osu) + keep the current audio source.</span>
          <input
            data-testid="pick-upload-beatmap-file"
            type="file"
            accept=".osu"
            className="text-xs"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              f.text().then((t) => setBeatmapInline(t));
            }}
          />
          <button
            type="button"
            data-testid="pick-upload-beatmap-submit"
            disabled={beatmapInline === null}
            className="db-chamfer-sm border px-4 py-3 text-sm cursor-pointer"
            style={{
              borderColor: "var(--line)",
              background: "var(--surface)",
              color: beatmapInline !== null ? "var(--you)" : "var(--text-dim)",
            }}
            onClick={() => {
              if (beatmapInline === null) return;
              if (p.uploadedAudio != null) {
                p.onPick({
                  audioSource: "upload",
                  uploadId: p.uploadedAudio.uploadId,
                  beatmapSource: "import",
                  beatmapInline,
                });
              } else {
                p.onPick({
                  audioSource: "pool",
                  poolAudioKey: "short",
                  beatmapSource: "import",
                  beatmapInline,
                });
              }
              p.onProgress("decode", 100);
            }}
          >
            Submit beatmap
          </button>
        </div>
      )}

      {/* The pick deadline readout. W5 T11 fix round 3: read from the DO's
           `pickDeadlineMs` through the ClockAnchor (`pickDeadlineRemainingMs`),
           NOT from `startAt`/`remainingMs()` — the latter is null until the
           round ACTIVATES, so the pick countdown would never render in the
           room phase. The `remainingSeconds` (activation countdown) is still
           projected the same way; the picker's PICK-phase readout is
           `pickDeadlineSeconds` (seconds, clamped; hidden when null). */}
      {pickDeadlineSeconds !== null && (
        <span data-testid="pick-deadline" className="text-xs font-mono" style={{ color: "var(--energy)" }}>
          {pickDeadlineSeconds}
        </span>
      )}
    </section>
    </Dialog>
  );
}
