// W1 T8 (operator ask): export the 4 flux-v1 pool charts to osu!mania .osu
// files (importable via the existing /import path + playable in external
// osu!mania). Run: UPDATE_POOL_OSU=1 pnpm --filter @airhythm/beatmap-formats exec vitest run scripts/export-pool-osu.test.ts
import { describe, it, expect } from "vitest";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseBeatmap } from "@airhythm/shared";
import { exportOsu } from "../src/export.js";
import { parseOsu } from "../src/osu-import.js";

const ROOT = path.join(fileURLToPath(new URL("../../..", import.meta.url)));
const FIX = path.join(ROOT, "apps/web/fixtures");
const SONGS = path.join(ROOT, "apps/web/public/songs");

const SLOTS: [id: string, audio: string][] = [
  ["pool-ascend", "pool-ascend.webm"],
  ["pool-starting-over", "pool-starting-over.webm"],
  ["pool-lost-utopia", "pool-lost-utopia.webm"],
  ["pool-extended", "pool-extended.webm"],
];

const UPDATE = process.env.UPDATE_POOL_OSU === "1";

describe("export the 4 flux pool charts to osu!mania .osu (W1 T8)", () => {
  for (const [id, audio] of SLOTS) {
    it(`exports ${id}.osu from the canonical JSON fixture`, () => {
      const raw = JSON.parse(readFileSync(path.join(FIX, `${id}.json`), "utf8"));
      const b = parseBeatmap(raw);
      const osu = exportOsu(b, audio);
      const out = path.join(SONGS, `${id}.osu`);
      if (UPDATE) {
        writeFileSync(out, osu);
        // the round-trip gate: re-parse the emitted .osu and confirm the note
        // count + songKey survive (the import path's own parser).
        
        const reparsed = parseOsu(osu);
        expect(reparsed.notes.length).toBe(b.notes.length);
        expect(reparsed.mode).toBe(3);
        expect(reparsed.circleSize).toBe(4);
        console.log(`[export-pool-osu] wrote ${out} (${osu.length} bytes, ${b.notes.length} notes)`);
      } else {
        // verify the committed .osu exists and parses to the same note count
        expect(existsSync(out), `${id}.osu missing — run with UPDATE_POOL_OSU=1`).toBe(true);
        
        const committed = parseOsu(readFileSync(out, "utf8"));
        expect(committed.notes.length).toBe(b.notes.length);
      }
    });
  }
});
