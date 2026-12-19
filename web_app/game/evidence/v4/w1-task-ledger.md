# W1 Task Ledger (T1–T14) — 2026-11-24

| Task | Status | Notes |
|---|---|---|
| T1 | done | `evidence/v4/hardware.md` — dev box with WebGL on (D43 ceiling class) |
| T2 | done | PLAN.md 1136→701, ARCHIVE.md, DECISIONS D47-D54, EVIDENCE A4 moves, ASSETS ships col, spec v2 |
| T3 | done (code) | workflows off (files kept), unset-env path verified; live 0-requests e2e PENDING |
| T4 | ceiling | D52 A/B p95 unmeasurable on SwiftShader; draw-call + allocation signals recorded; D52 adoption PENDING GPU |
| T5 | (a) done, (b) PENDING | D57 three layers + filter boundary (blur/invert on highwayLayer only) + 3 new tests green; typecheck clean. (b) pooled-Sprite = BLOCKED on T4 D52 GPU measurement |
| T6 | done | 4 CC0 pool songs (Ascend/Starting Over/Lost Utopia/Extended, OGA RGMP-1/2) downloaded + measured (3:07–4:49) + encoded to Opus webm; LICENSES.md + ASSETS.csv rows added; check-assets 1745 OK; 545 tests green |
| T7 | done | 4 flux-v1 4-lane charts (NPS 6.12–6.97) at apps/web/fixtures/pool-*.json via packages/chartgen/scripts/gen-pool-charts.test.ts; H5 rating pending |
| T8 | done | gen-pool.ts SLOTS + PoolId widened 2→6; pool.generated.ts POOL.length===6; floor test POOL.length>=MIN_POOL_SONGS(6); CONTROLLER-VERIFIED: typecheck clean, shared 111 / beatmap-formats 62 / worker 492 / chartgen 101 all green |
| T9 | done (GO-conditional) | zimporter-pixi8@1.1.3 MIT; 3 new deps; CSP-safe; ~80KB flag-gated; CSP-unknown on dist/index.js flagged (NO-GO default = code-built HUD) |
| T10 | H10 done (packs landed) | UI-Sci-Fi + Interface Sounds + Sci-fi Sounds CC0 packs in assets/src/kenney/ (3 valid ZIPs); T10 bake/atlas work PENDING |
| T11 | done | click-to-start + real preload progress (onProgress → progress bar) + lobby atlas prefetch (typecheck+tests green). zStudio static HUD scene built as layout reference (duelbeat-hud-static); CRLF fix to zStudio ai-skills landed; zimporter export PENDING T9 GO-conditions |
| T12 | ceiling (D43) | BO3 + reconnect — no local Worker on dev box (bot: fetch failed); GPU 16.7 ms gate = ceiling row; unblocks on running Worker + GPU machine |
| T13 | ceiling (D43) | A1 5 ms + C7 16.7 ms unmeasurable under SwiftShader (recorded ceiling); 1080p = D48 target (T45 screenshots); unblocks on GPU machine |
| T14 | PENDING T12/T13 | fix wave — blocked on T12/T13 GPU runs (ceiling rows); no defects to fix yet on the dev box |
| CRNN-B | done (code, model pending) | Path B approved 2026-11-24 — `packages/chartgen/src/crnn-v1.ts` (pure inference: torchaudio-parity 3-scale log-mel, 1/48 beat grid, the np-head + ns autoregressive loop over injected ONNX bytes, base-4 decode, §13.4 cap enforcement → schema-valid Beatmap; 15 new unit tests green) + `apps/web/src/crnn/crnn.worker.ts` (D24/D26 ORT-web/wasm plumbing, 3 ORT sessions, cancel + progress). The 3 ONNX exports (`crnn-np.onnx` / `crnn-ns-step.onnx` / `crnn-emb.onnx`) are OPERATOR-side (Python/torch export from the 40 MB AutoOsu `.pt`, staged at /tmp/autoosu.pt) — NOT committed (license TBD, `ships: n`). Gates: chartgen 116 / shared 111 / beatmap-formats 66 / worker 492 + web typecheck clean. PENDING: the .onnx export + a live CRNN run on the dev box + H5-style chart rating of a CRNN pool chart |

---

## Stop points (operator blockers)

W1 is at the **stop point**: all tasks that do not require operator input are done or ceiling-recorded.

**To proceed, the operator needs to provide:**
1. **H3** — 4 pool songs (CC0/CC-BY, 3–5 min, clear beat) OR approve generated stopgap → unblocks T6 → T7 → T8
2. **H5** — chart rating (1–5) of the pool charts (after T7 generates them)
3. **H10** — download Kenney UI Pack – Sci-Fi + Kenney Interface/Sci-fi/Digital Audio CC0 packs → unblocks T10
4. **A running Worker** (localhost:8788 via `wrangler dev` or the deployed endpoint) + a GPU machine → unblocks T12/T13 (ceiling rows)
5. **T5(b)** — the D52 pooled-Sprite migration decision needs the T4 A/B p95 on a GPU machine
6. **T9 GO-conditions** — inspect zimporter-pixi8 dist/index.js for eval + pin 3 new deps → unblocks the zStudio export (T11 part 2)
