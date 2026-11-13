// W5 T7 — scanline GLSL invariants: the template string IS the source of truth
// (DECISIONS: inline template chosen over a .frag asset — a bundler asset rule
// in the vitest node-env runner costs more than it saves; logged per the brief's
// "(or an inline template string — decide at build, log in DECISIONS)").

import { describe, expect, it } from "vitest";
import { SCANLINE_FRAGMENT, SCANLINE_UNIFORMS } from "./scanline.js";

describe("scanline fragment shader", () => {
  it("is GLSL ES 3.0 (pixi.js v8 default): out vec4 finalColor, no gl_FragColor", () => {
    expect(SCANLINE_FRAGMENT).toContain("out vec4 finalColor;");
    expect(SCANLINE_FRAGMENT).not.toContain("gl_FragColor");
  });

  it("samples through texture() and the uTexture sampler (filter-system input)", () => {
    expect(SCANLINE_FRAGMENT).toContain("uniform sampler2D uTexture;");
    expect(SCANLINE_FRAGMENT).toContain("texture(uTexture, vTextureCoord)");
  });

  it("reads the built-in varyings vTextureCoord + vColor (default vertex shader)", () => {
    expect(SCANLINE_FRAGMENT).toContain("in vec2 vTextureCoord;");
    expect(SCANLINE_FRAGMENT).toContain("in vec4 vColor;");
  });

  it("is driven by uTime (song-domain ms, caller-supplied) — no gl_FragCoord time hack", () => {
    expect(SCANLINE_FRAGMENT).toContain("uniform float uTime;");
    // the shimmer term uses uTime, not a wall-clock accumulation
    expect(SCANLINE_FRAGMENT).toContain("sin(uTime");
  });

  it("the uniform group carries exactly the three declared uniforms, all f32", () => {
    expect(Object.keys(SCANLINE_UNIFORMS)).toEqual(["uTime", "uShimmer", "uScanlinePx"]);
    for (const u of Object.values(SCANLINE_UNIFORMS)) {
      expect(u.type).toBe("f32");
      expect(typeof u.value).toBe("number");
    }
  });
});
