// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { workerHttpOrigin, workerWsUrl } from "./worker-origin.js";

describe("worker-origin", () => {
  it("workerWsUrl swaps scheme and appends /room/<code>/ws", () => {
    vi.stubEnv("NEXT_PUBLIC_WORKER_ORIGIN", "http://worker.local:8080");
    expect(workerHttpOrigin()).toBe("http://worker.local:8080");
    expect(workerWsUrl("ABCDEF")).toBe("ws://worker.local:8080/room/ABCDEF/ws");
  });

  it("https origin maps to wss", () => {
    vi.stubEnv("NEXT_PUBLIC_WORKER_ORIGIN", "https://worker.example.com");
    expect(workerWsUrl("ZZZ")).toBe("wss://worker.example.com/room/ZZZ/ws");
  });

  it("malformed env (path present) throws rather than yielding a half-URL", () => {
    vi.stubEnv("NEXT_PUBLIC_WORKER_ORIGIN", "https://worker.example.com/basepath");
    expect(() => workerWsUrl("ABCDEF")).toThrow();
  });

  it("non-http(s) scheme throws", () => {
    vi.stubEnv("NEXT_PUBLIC_WORKER_ORIGIN", "ftp://worker.example.com");
    expect(() => workerHttpOrigin()).toThrow();
  });

  it("unset env throws", () => {
    vi.stubEnv("NEXT_PUBLIC_WORKER_ORIGIN", "");
    expect(() => workerHttpOrigin()).toThrow();
  });

  it("reads the env as a static member expression (Next inlining rule)", () => {
    // Same source-shape assertion as auth.test.ts: `vi.stubEnv` mutates the real
    // process.env, so a computed read would pass tests while shipping a bundle
    // where the lookup hits an empty object.
    const source = readFileSync(path.resolve(process.cwd(), "src", "multiplayer", "worker-origin.ts"), "utf8");
    expect(source).toContain("process.env.NEXT_PUBLIC_WORKER_ORIGIN");
    expect(source).not.toContain("process.env[");
  });
});
