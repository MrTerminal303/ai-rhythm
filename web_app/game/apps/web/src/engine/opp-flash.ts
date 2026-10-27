// W4 T14 — OppFlash: the opponent pane's cosmetic flash set (spec §5.7).
//
// The opponent highway renders the SAME beatmap at the SAME chartTime as the local
// player, driven additionally by the server's `opp_judge`/`opp_miss` frames. Those
// frames carry (noteId, kind[, grade]) but NOT a time — the time comes from a CHART
// LOOKUP (tap/head target at t, tail target at t+d), the one target-time rule, not a
// new one. A flash is alive from its `atMs` for 200 ms (hit) or 400 ms (miss — the
// durations the renderer's own-pane flash uses, so the two panes read the same
// rhythm), then culled.
//
// Cosmetic only: this class NEVER judges, NEVER scores, and reads nothing from the
// ack path. A flash for an unknown noteId/kind is dropped silently (the server may
// reference a target whose note no longer exists in this client's chart view —
// best-effort animation per §5.7).

import type { Beatmap, Grade, TargetKind } from "@airhythm/shared";

/** One flash the opponent pane draws: the target's chart time, resolved by the chart lookup.
 * Defined HERE (a leaf module: it imports only `@airhythm/shared`) so the renderer can take the
 * array structurally and neither module imports the other — no cycle either way. */
export interface OppFlashEntry {
  noteId: number;
  kind: TargetKind;
  atMs: number;
  /** true = the opponent MISSED this target: the flash draws its 400 ms window
   * (a hit's is 200 ms). The renderer reads this to pick the fade duration. */
  miss: boolean;
}

// W4 T14: the flash windows — the same 200 ms (hit) / 400 ms (miss) the solo renderer's
// own-pane flashes use (renderer-webgl.ts keeps them private, so they are restated here
// as OppFlash's cull windows; the two panes read the same rhythm).
const FLASH_HIT_MS = 200;
const FLASH_MISS_MS = 400;

/** The one target-time rule: tap/head resolve at the note's `t`, tail at `t + d`. */
function targetTimeAt(chart: Beatmap, noteId: number, kind: TargetKind): number | null {
  const note = chart.notes.find((n) => n.id === noteId);
  if (!note) return null; // unknown noteId — dropped silently
  if (kind === "tail") return note.type === "hold" ? note.t + (note.d ?? 0) : null;
  // "tap" and "head":
  return kind === "tap" ? (note.type === "tap" ? note.t : null) : (note.type === "hold" ? note.t : null);
}

export class OppFlash {
  /** The SAME shared chart the pane renders — the flash's `atMs` resolves through it. */
  private readonly chart: Beatmap;
  private readonly entries: (OppFlashEntry & { cullAtMs: number })[] = [];

  constructor(chart: Beatmap) {
    this.chart = chart;
  }

  /**
   * Resolve one opponent judgement/miss into a flash entry. The `atMs` comes from the
   * CHART LOOKUP (tap/head: t; tail: t+d) — the one target-time rule. An unknown
   * noteId/kind is DROPPED SILENTLY (no throw): the flash is cosmetic.
   */
  push(e: { noteId: number; kind: TargetKind; grade: Grade }): void {
    const atMs = targetTimeAt(this.chart, e.noteId, e.kind);
    if (atMs === null) return; // unknown noteId/kind — dropped, not thrown
    const windowMs = e.grade === "miss" ? FLASH_MISS_MS : FLASH_HIT_MS;
    this.entries.push({ noteId: e.noteId, kind: e.kind, atMs, miss: e.grade === "miss", cullAtMs: atMs + windowMs });
  }

  /**
   * The flashes drawn at `chartTimeMs`: alive from `atMs` until cull (hit 200 ms /
   * miss 400 ms), then dropped. A not-yet-due entry (chartTimeMs < atMs) is NOT a
   * flash yet — it is held for its own window and never drawn early.
   */
  active(chartTimeMs: number): OppFlashEntry[] {
    // cull in place: drop only the EXPIRED entries (chartTimeMs >= cullAtMs); an entry
    // before its atMs is kept — it simply is not yet active
    const out: OppFlashEntry[] = [];
    let n = 0;
    for (const e of this.entries) {
      if (chartTimeMs >= e.cullAtMs) continue; // expired — culled
      this.entries[n++] = e; // keep alive (whether already started or still pending)
      if (chartTimeMs >= e.atMs) out.push({ noteId: e.noteId, kind: e.kind, atMs: e.atMs, miss: e.miss });
    }
    this.entries.length = n;
    return out;
  }
}
