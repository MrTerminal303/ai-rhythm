// W5 T7 — the ONE custom GLSL filter (§6.3 scanline). The five other effects
// (AdvancedBloom, RGBSplit, Blur, ColorMatrix-invert, noise/fog) come from
// pixi-filters@6 / pixi.js core — scanline is the single allowed custom shader
// (D18: ≤ 2 custom). This file ships as a named export the test imports
// (a .frag asset needs a bundler asset rule in the test runner — not worth
// that; the template string is the source of truth and the test asserts its
// invariants directly).
//
// Uniforms:
//   uTime       — song-domain time in ms (the caller passes chartTimeMs; the
//                 filter never advances it — C4: the audio clock is the sole
//                 time source, the Pixi Ticker is OFF).
//   uShimmer    — 0..1 envelope from effects.scanlineShimmer() × scaleForTier().
//   uScanlinePx — vertical period of the scanline pattern in device px
//                 (default 3: a subtle CRT-style band).
//
// GLSL ES 3.0 (pixi.js v8 default): `texture()`, `out vec4 finalColor`, and
// the built-in varying `vTextureCoord` (in vec2). NOTE: Pixi v8's
// `defaultFilterVert` only outputs `vTextureCoord` — it does NOT emit a
// `vColor` varying, so the fragment must not declare `in vec4 vColor`
// (a mismatched varying makes the shader fail to link: "Could not initialize
// shader" / "vColor does not match any vertex varying").
export const SCANLINE_FRAGMENT = /* glsl */ `#version 300 es
precision highp float;

in vec2 vTextureCoord;
out vec4 finalColor;

uniform sampler2D uTexture;   // provided by the filter system (the input)
uniform float uTime;
uniform float uShimmer;
uniform float uScanlinePx;

void main() {
  vec4 color = texture(uTexture, vTextureCoord);
  /* Item 7: resolution-stable pixel-space scanline period. The band period is
     derived from gl_FragCoord.y (device-space y) divided by the scanline
     pixel period uScanlinePx, not from the normalized vTextureCoord.y.
     This keeps the scanline band count identical across resolutions. */
  float bands = sin(gl_FragCoord.y / max(1.0, uScanlinePx) * 3.14159265) * 0.5 + 0.5;
  /* Shimmer: a slow brightness drift driven by song time, NOT wall-clock time.
     The same tNow always produces the same value (pure, C4). */
  float shimmer = 0.5 + 0.5 * sin(uTime * 0.002 + vTextureCoord.y * 6.28318);
  float amount = uShimmer * (0.08 + 0.12 * shimmer); /* subtle: 8-20% darkening */
  color.rgb *= mix(1.0, bands, amount);
  finalColor = color;
}`;

export const SCANLINE_UNIFORMS = {
  uTime: { value: 0, type: "f32" },
  uShimmer: { value: 0, type: "f32" },
  uScanlinePx: { value: 3, type: "f32" },
} as const;
