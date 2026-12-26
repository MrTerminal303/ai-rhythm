import { describe, expect, it } from "vitest";
import { AUDIO_RETENTION_ABANDONED_MS } from "@airhythm/shared";
import { runAudioSweep } from "./audio-sweep.js";

const NOW = Date.parse("2026-12-22T00:00:00.000Z");
const BASE = "https://storage.test/storage/v1";

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("runAudioSweep", () => {
  it("finishes offset pagination before deleting any object", async () => {
    const names = Array.from({ length: 101 }, (_, i) => `old-${i}`);
    const oldDate = new Date(NOW - AUDIO_RETENTION_ABANDONED_MS - 1_000).toISOString();
    const calls: string[] = [];

    const fetchImpl: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      if (init?.method === "POST") {
        calls.push(`list:${url.searchParams.get("offset")}`);
        const offset = Number(url.searchParams.get("offset"));
        return jsonResponse(names.slice(offset, offset + 100).map((name) => ({ name, lastModified: oldDate })));
      }
      const name = decodeURIComponent(url.pathname.split("/").at(-1) ?? "");
      calls.push(`delete:${name}`);
      return new Response(null, { status: 204 });
    };

    const report = await runAudioSweep({
      sbSecret: "test-secret",
      bucket: "temp-audio",
      nowMs: NOW,
      storageBase: BASE,
      fetchImpl,
    });

    expect(report.scanned).toBe(101);
    expect(report.deleted).toBe(101);
    expect(calls.slice(0, 2)).toEqual(["list:0", "list:100"]);
    expect(calls[2]).toBe("delete:old-0");
  });

  it("does not delete objects with missing or invalid modification time", async () => {
    const calls: string[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      if (init?.method === "POST") {
        return jsonResponse([
          { name: "missing-date" },
          { name: "invalid-date", lastModified: "not-a-date" },
        ]);
      }
      calls.push(url.pathname);
      return new Response(null, { status: 204 });
    };

    const report = await runAudioSweep({
      sbSecret: "test-secret",
      bucket: "temp-audio",
      nowMs: NOW,
      storageBase: BASE,
      fetchImpl,
    });

    expect(report.scanned).toBe(2);
    expect(report.deleted).toBe(0);
    expect(report.errors).toHaveLength(2);
    expect(calls).toHaveLength(0);
  });

  it("keeps objects newer than the retention cutoff", async () => {
    const youngDate = new Date(NOW - AUDIO_RETENTION_ABANDONED_MS + 1_000).toISOString();
    const deleted: string[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      if (init?.method === "POST") return jsonResponse([{ name: "young", lastModified: youngDate }]);
      deleted.push(url.pathname);
      return new Response(null, { status: 204 });
    };

    const report = await runAudioSweep({
      sbSecret: "test-secret",
      bucket: "temp-audio",
      nowMs: NOW,
      storageBase: BASE,
      fetchImpl,
    });

    expect(report.scanned).toBe(1);
    expect(report.deleted).toBe(0);
    expect(deleted).toHaveLength(0);
  });
});
