// apps/web/src/app/import/generate-ensomi-fixture.test.ts
// W7 T30 — the Ensomi acceptance gate, static validation half:
// the PUBLISHED Hesitation Snow fixture (apps/web/public/ensomi-r2/examples/
// hesitation-snow/{receipt.json,generated.osu}) round-trips through the app's
// own conversion path (parseOsu → candidateFromParsed → canonicalizeGeneratedChart)
// and the golden receipt fields + structural invariants all hold.
//
// Rows:
//   Golden receipt fields (brief Step 5) — star/band/seed/r2_seed/setting/
//     rows.K/r2.kappa/controls/mask firings/export, read from the fixture file.
//   Parser round-trip (brief Step 3) — semantic projection captured from the
//     parsed .osu must survive canonicalization: objects count, lanes 0–3,
//     finite non-negative times, holds kept as holds (end > start), timing
//     points + retained metadata preserved, chart duration consistent.
//   Hold overlap fixture (brief Step 8) — generated.osu natively contains 7
//     real holds, including hold lane 2 [139200..139644] with separate-lane
//     taps landing INSIDE its span — the exact case Step 8 wants, so the
//     fixture itself is the hold fixture (no synthesis).
//   Model-availability split (brief Step 7) — these tests use NO models: they
//     read text files, so they pass with or without model files present.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { canonicalJson, type Beatmap } from "@airhythm/shared";
import { canonicalizeGeneratedChart } from "./generate-boundary.js";
import { ensomiOsuToBeatmap } from "./generate-ensomi.js";
// beatmap-formats is aliased for tests (vitest.config.mjs) — the same import
// the adapter uses through its relative dynamic import.
import { parseOsu, candidateFromParsed } from "@airhythm/beatmap-formats";

const FIXTURE_DIR = new URL("../../../public/ensomi-r2/examples/hesitation-snow/", import.meta.url);
const receipt: Record<string, unknown> = JSON.parse(
  readFileSync(new URL("receipt.json", FIXTURE_DIR), "utf8"),
);
const rawOsu = readFileSync(new URL("generated.osu", FIXTURE_DIR), "utf8");

// The adapter's input is the WORKER's shiftTimeline-cleaned text (T29 R3). The
// worker's cleaning is (1) drop `//` provenance lines, (2) shift times only if
// minT < 0, (3) zero hitSample fields. For this fixture (2) and (3) are no-ops:
// the earliest time is 978 ms and every hitSample field is already 0 — so the
// faithful cleaned input is the raw text minus the `//` lines.
const osuText = rawOsu
  .split("\n")
  .filter((l) => !l.trim().startsWith("//"))
  .join("\n");

// ---- Step 5: golden receipt field expectations -----------------------------

describe("T30 golden receipt fields (hesitation-snow fixture)", () => {
  it("star 2.5, band 2, seed 0, r2_seed 954, setting P1", () => {
    expect(receipt.star).toBe(2.5);
    expect(receipt.band).toBe(2);
    expect(receipt.seed).toBe(0);
    expect(receipt.r2_seed).toBe(954);
    expect(receipt.setting).toBe("P1");
  });

  it("rows.K 897, r2.kappa [3,3,3], controls.ln.achieved_held_share golden", () => {
    expect((receipt.rows as Record<string, unknown>).K).toBe(897);
    expect((receipt.r2 as Record<string, unknown>).kappa).toEqual([3.0, 3.0, 3.0]);
    expect(
      ((receipt.controls as Record<string, unknown>).ln as Record<string, unknown>).achieved_held_share,
    ).toBe(0.0033444816053511705);
  });

  it("mask firings: reattack 459, quad 897, jack 19", () => {
    expect(receipt.mask_firings_total).toEqual({ reattack: 459, quad: 897, jack: 19 });
  });

  it("export: head_rows_equal true, replay_finalized true, objects 1214", () => {
    expect(receipt.export).toEqual({
      legal: true,
      head_rows_equal: true,
      replay_finalized: true,
      objects: 1214,
      bookmarks_ms: [],
    });
  });

  it("the .osu's object count matches export.objects (1214)", () => {
    const hitObjects = osuText.split(/\r?\n/).filter(
      (l) => /^\d+,\d+,\d+,/.test(l.trim()),
    );
    expect(hitObjects).toHaveLength(1214);
  });
});

// ---- Step 3: parser round-trip + structural invariants ---------------------

describe("T30 generated.osu round-trip (parseOsu → candidate → canonicalize)", () => {
  const parsed = parseOsu(osuText);

  it("parseOsu reads Mode 3 / CircleSize 4 with zero fatal rejections", () => {
    expect(parsed.mode).toBe(3);
    expect(parsed.circleSize).toBe(4);
    expect(parsed.keys).toBe(4);
    expect(parsed.notes).toHaveLength(1214); // nothing dropped silently
    // zero fatal feature-drops: every line of the fixture is understood
    const dropped = parsed.warnings.filter((w) => w.code !== "storyboard-dropped");
    expect(dropped).toEqual([]);
  });

  it("captures the semantic projection: 1207 taps + 7 holds, timing, metadata", () => {
    const taps = parsed.notes.filter((n) => n.type === "tap");
    const holds = parsed.notes.filter((n) => n.type === "hold");
    expect(taps).toHaveLength(1207);
    expect(holds).toHaveLength(7);
    // timing: one point at 978 ms, 444.444… ms/beat → BPM 135
    expect(parsed.timing).toHaveLength(1);
    expect(parsed.timing[0]!.t).toBe(978);
    expect(parsed.timing[0]!.bpm).toBeCloseTo(135, 5);
    expect(parsed.timing[0]!.meter).toBe(4);
    // retained metadata survives the parse
    expect(parsed.meta.title).toBe("Hesitation Snow -version 2024- (Cut Ver.)");
    expect(parsed.meta.artist).toBe("fripSide");
    expect(parsed.meta.creator).toBe("Ensomi");
    expect(parsed.meta.difficulty).toBe("Ensomi P1 s0");
  });

  it("the 7 parsed holds all have end > start", () => {
    const holds = parsed.notes.filter((n) => n.type === "hold");
    expect(holds).toHaveLength(7);
    for (const h of holds) {
      expect(h.d).toBeDefined();
      expect(h.d!).toBeGreaterThan(0);
    }
  });

  it("canonicalizes through the REAL conversion path into a valid Beatmap", async () => {
    // The same songKey/duration convention the adapter applies: duration from
    // the source audio — the fixture's receipt/PREVIEWS say the song is 2.8 min
    // (~168 s); use a value ≥ the last object so the schema's superRefine holds.
    // candidateFromParsed derives durationMs = lastEvent+1; the adapter OVERRIDES
    // with the audio duration. For the static gate the derived value IS the
    // honest one (no audio here to take it from) — assert both stages.
    const candidate = candidateFromParsed(parsed, "file:" + "f".repeat(64)) as {
      song: { durationMs: number };
    };
    // last note t=153867 (two taps); derived duration = last event + 1
    expect(candidate.song.durationMs).toBe(153868);

    const beatmap: Beatmap = canonicalizeGeneratedChart(candidate);
    expect(beatmap.version).toBe(1);
    expect(beatmap.keys).toBe(4);
    expect(beatmap.notes).toHaveLength(1214); // every object retained
    expect(beatmap.gen.source).toBe("import");
  });

  it("structural invariants: lanes 0–3, finite non-negative times, tier filled", async () => {
    const candidate = candidateFromParsed(parsed, "file:" + "f".repeat(64));
    const beatmap = canonicalizeGeneratedChart(candidate);
    const lanes = new Set(beatmap.notes.map((n) => n.lane));
    for (const l of lanes) expect(l).toBeGreaterThanOrEqual(0);
    expect(lanes.size).toBe(4); // all four lanes actually used
    for (const n of beatmap.notes) {
      expect(Number.isFinite(n.t)).toBe(true);
      expect(n.t).toBeGreaterThanOrEqual(0);
      expect(n.tier).toBe("primary");
      if (n.type === "hold") {
        expect(n.d).toBeDefined();
        expect(n.t + n.d!).toBeLessThanOrEqual(beatmap.song.durationMs);
      }
    }
    expect(beatmap.timing).toHaveLength(1);
    expect(beatmap.timing[0]!.t).toBe(978);
    // metadata survives canonicalization
    expect(beatmap.meta.title).toBe("Hesitation Snow -version 2024- (Cut Ver.)");
    expect(beatmap.meta.artist).toBe("fripSide");
    // pulses were derived and survive
    expect(beatmap.pulses.length).toBeGreaterThan(0);
  });

  it("holds are NOT dropped or converted into taps by the round-trip", async () => {
    const candidate = candidateFromParsed(parsed, "file:" + "f".repeat(64));
    const beatmap = canonicalizeGeneratedChart(candidate);
    const holds = beatmap.notes.filter((n) => n.type === "hold");
    expect(holds).toHaveLength(7); // exactly the source's holds survive
    // the specific hand-verified hold from the brief-context: lane 2, t=139200, end=139644
    const overlapHold = holds.find((n) => n.t === 139200);
    expect(overlapHold).toBeDefined();
    expect(overlapHold!.lane).toBe(2);
    expect(overlapHold!.d).toBe(444);
    // taps count unchanged (no hold→tap conversion)
    expect(beatmap.notes.filter((n) => n.type === "tap")).toHaveLength(1207);
  });

  it("the full adapter path (ensomiOsuToBeatmap) accepts the cleaned fixture .osu", async () => {
    // The adapter's real entry: worker-cleaned .osu text → Beatmap. The
    // cleaning here is exactly the worker's (comment strip; shift/sample-zero
    // are provably no-ops for this fixture — minT 978, sample fields 0).
    const beatmap = await ensomiOsuToBeatmap(osuText, "file:" + "f".repeat(64), 200_000);
    expect(beatmap.notes).toHaveLength(1214);
    expect(beatmap.song.durationMs).toBe(200_000);
    // deterministic: same input → same canonical JSON
    const again = await ensomiOsuToBeatmap(osuText, "file:" + "f".repeat(64), 200_000);
    expect(canonicalJson(again)).toBe(canonicalJson(beatmap));
  });

  it("the lane histogram matches the source .osu exactly after the round-trip", async () => {
    // Histogram computed from the PARSED projection (source) vs the canonicalized
    // beatmap (stored form) — the round-trip must not move a note's lane.
    const candidate = candidateFromParsed(parsed, "file:" + "f".repeat(64));
    const beatmap = canonicalizeGeneratedChart(candidate);
    const hist = (notes: { lane: number }[]): number[] => {
      const h = [0, 0, 0, 0];
      for (const n of notes) h[n.lane]!++;
      return h;
    };
    expect(hist(beatmap.notes)).toEqual(hist(parsed.notes));
  });
});

// ---- Step 8: the hold-overlap case ----------------------------------------

describe("T30 Step 8 — hold + separate-lane tap during the hold", () => {
  it("the fixture natively contains taps INSIDE hold lane 2's [139200..139644] span", () => {
    const parsed = parseOsu(osuText);
    const hold = parsed.notes.find((n) => n.type === "hold" && n.t === 139200)!;
    expect(hold.lane).toBe(2);
    expect(hold.d).toBe(444); // span [139200, 139644)
    const during = parsed.notes.filter(
      (n) => n.type === "tap" && n.t >= 139200 && n.t <= 139644,
    );
    // the hand-verified overlap: lane 1 @139311 inside the span, plus lane 0
    // @139533 (also inside), lane 3 @139200 and @139644 (span endpoints)
    expect(during.map((n) => [n.lane, n.t])).toContainEqual([1, 139311]);
    expect(during.map((n) => [n.lane, n.t])).toContainEqual([0, 139533]);
    // none of the overlapping taps share the hold's lane
    expect(during.every((n) => n.lane !== 2)).toBe(true);
  });

  it("after canonicalization the hold keeps its span and the taps keep their own lanes", async () => {
    const parsed = parseOsu(osuText);
    const candidate = candidateFromParsed(parsed, "file:" + "f".repeat(64));
    const beatmap = canonicalizeGeneratedChart(candidate);
    const hold = beatmap.notes.find((n) => n.type === "hold" && n.t === 139200)!;
    expect(hold.type).toBe("hold"); // NOT converted to a tap
    expect(hold.lane).toBe(2);
    expect(hold.d).toBe(444); // end 139644 = start + 444 > start
    const tap = beatmap.notes.find((n) => n.type === "tap" && n.t === 139311)!;
    expect(tap.lane).toBe(1); // its own lane, untouched by the hold
    const tap2 = beatmap.notes.find((n) => n.type === "tap" && n.t === 139533)!;
    expect(tap2.lane).toBe(0);
  });
});

// ---- Step 10 note: duration sidecar ---------------------------------------
// The receipt has NO durationSeconds/audioSha256 fields (checked 2026-12-09) —
// there is no sidecar to validate for this fixture; the gate form records
// NOT_RUN/absent for the sidecar row. What T30 CAN validate (the T31-A Step 6
// reassignment) is the adapter's durationMs-vs-notes behavior, covered by
// generate-ensomi.test.ts's duration tests and the adapter path above.

// ---- Step 7: model-availability split --------------------------------------
// These tests import no @ensomi/runtime model code and read no model files —
// they pass with or without r2/model.pt etc. The LIVE generation gate (needs
// models + audio) is recorded separately in evidence/v4/ensomi-gate.md.
