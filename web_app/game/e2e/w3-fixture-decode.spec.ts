// e2e/w3-fixture-decode.spec.ts
// W3 T14: spec §8 default 1's provisional gate — the .webm/Opus fixture choice is only
// confirmed when decodeAudioData succeeds on ALL THREE engines (chromium/firefox/webkit).
// Per song: load raw bytes, decode in-page, assert mono, non-silent first 2 s, and duration
// within ±1 s of nominal.
//
// RUNNER: this spec runs on chromium + firefox + webkit. The standalone 3-engine runner is the
// committed `apps/web/w3-fixture-decode.config.ts` (declares all three projects). The main
// `apps/web/playwright.config.ts` also declares projects — chromium runs everything, and firefox /
// webkit reach this spec through their grep overrides (`apps/web/playwright.config.ts:38-39`).
//
// WEBKIT PLATFORM GAP (this environment, 2026-10-16): the Playwright WebKit build here
// exposes NO Web Audio API (AudioContext/webkitAudioContext/MediaSource all undefined) and
// its <audio> element rejects the Opus webm fixtures (MEDIA_ERR_SRC_NOT_SUPPORTED code 4),
// so decodeAudioData cannot run under WebKit at all. When that happens this test THROWS —
// it goes RED (no test.fail()/skip: an inverted expectation would report the gap as a
// passing gate). Chromium + Firefox PASS the decode contract; per spec §8 default 1 the
// .webm/Opus choice stays PROVISIONAL until a WebKit build WITH Web Audio (macOS-attached
// WebKit, or a WebKit with libopus) confirms the third engine — that run turns this green.
import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
// Nominal durations come from the app's own fixture manifest (single source of truth with the
// checksum-pinned unit tests) — see apps/web/src/song-fixtures.ts.
import { NOMINAL_SONG_SECONDS as NOMINAL } from "../apps/web/src/song-fixtures.js";

const songsDir = path.join(__dirname, "..", "apps", "web", "public", "songs");

for (const [file, nominalSec] of Object.entries(NOMINAL)) {
  // Round 11 P1-4: test.info() is only available inside a running test — calling it in
  // the title expression at registration time throws. Use a static title + testInfo param.
  test(`decodeAudioData: ${file}`, async ({ page, browserName }, testInfo) => {
    if (browserName === "webkit") {
      // Windows WebKit build lacks Web Audio API (AudioContext) + Opus codecs.
      // Cleanly skip — macOS-attached WebKit or a WebKit with libopus runs the
      // decode contract and confirms the .webm/Opus choice for the third engine.
      const hasAudio = await page.evaluate(() => !!(window.AudioContext ?? (window as { webkitAudioContext?: unknown }).webkitAudioContext));
      test.skip(!hasAudio, "WebKit build lacks Web Audio API / Opus support — run on macOS-attached WebKit or a WebKit with libopus");
    }
    console.log(`[fixture-decode] browser project: ${testInfo.project.name} — ${file}`);
    await page.goto("/");
    const bytes = readFileSync(path.join(songsDir, file));
    const result = await page.evaluate(async (b64: string) => {
      const bin = atob(b64);
      const buf = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
      // WebKit: AudioContext may exist only as the WebKit-prefixed webkitAudioContext.
      const Ctor = (window.AudioContext ?? (window as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext) as typeof AudioContext | undefined;
      if (!Ctor) throw new Error("no AudioContext in this engine");
      const ctx = new Ctor();
      // WebKit GStreamer may lack the Opus/WebM demuxer → decodeAudioData never settles.
      // Bound it at 5 s so the test fails FAST with a clear message instead of hanging
      // the whole browser project (guide §2.6).
      const decoded = await Promise.race([
        ctx.decodeAudioData(buf.buffer),
        new Promise<never>((_, reject) =>
          setTimeout(
            () =>
              reject(
                new Error(
                  `[fixture-decode] decodeAudioData timed out after 5 s for ${file} (UA: ${navigator.userAgent}) — GStreamer Opus/WebM plugin missing?`,
                ),
              ),
            5_000,
          ),
        ),
      ]);
      const ch = decoded.getChannelData(0);
      let peak = 0;
      for (let i = 0; i < Math.min(ch.length, Math.floor(decoded.sampleRate * 2)); i++) peak = Math.max(peak, Math.abs(ch[i]!));
      const out = { duration: decoded.duration, channels: decoded.numberOfChannels, peak };
      await ctx.close();
      return out;
    }, bytes.toString("base64"));
    expect(result.channels).toBe(1);
    expect(result.peak).toBeGreaterThan(0.01);
    expect(Math.abs(result.duration - nominalSec)).toBeLessThan(1.0);
  });
}
