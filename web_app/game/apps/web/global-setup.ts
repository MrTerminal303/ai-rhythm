// W5 F3 fix — GPU fail-fast gate (2026-11-20).
//
// Playwright `globalSetup` is a PATH STRING (not an imported function). This
// module exports the default setup function: launch Chromium with the same
// args as the config, read UNMASKED_RENDERER_WEBGL, and throw if the box is
// not on D3D11 (SwiftShader / no WebGL). Stops the run in ~5 s instead of
// letting a software-GL box burn 1+ h on the /play render-loop rows.

import { chromium, type FullConfig } from "@playwright/test";

export default async function globalSetup(_config: FullConfig): Promise<void> {
  const b = await chromium.launch({
    channel: "chromium",
    args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"],
  });
  const p = await b.newPage();
  const r = await p.evaluate(() => {
    const gl = document.createElement("canvas").getContext("webgl2");
    const dbg = gl?.getExtension("WEBGL_debug_renderer_info");
    return gl
      ? String(dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : "ok")
      : "NO WEBGL";
  });
  await b.close();
  console.log("[gpu-gate]", r);
  if (!/Direct3D11|D3D11/i.test(r)) {
    throw new Error(
      `[gpu-gate] GPU not on D3D11: ${r}\n` +
        "The e2e suite requires hardware GL via D3D11.\n" +
        "If this box is on SwiftShader, run only the @floor subset:\n" +
        "  pnpm exec playwright test --grep @floor --workers=1\n" +
        "Full-suite / @complete rows need a GPU box (D8).",
    );
  }
}
