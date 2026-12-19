# T1 Hardware record (PLAN-4week H1)

**Date:** 2026-11-24. **Operator:** PCMan (MrTerminal).

**Ruling (H1, operator):** the dev box IS the hardware-qualified box for this run — "dev box with webgl on". No separate GPU PC + 2nd machine booked; the 3 half-days are the operator's own schedule on this box.

## Machine

| Field | Value |
| --- | --- |
| OS | win32 10.0.19045 (x64) |
| Hostname | DESKTOP-0E2T1RF |
| CPUs | 4 × Intel(R) Core(TM) i3-6100 CPU @ 3.70GHz |
| Memory | 16 GB total |

## WebGL status

- Operator: **WebGL ON** (dev box).
- Known ceiling (D41/D43): under software WebGL (SwiftShader/ANGLE software) p95 frame interval ~150 ms, p99 ~517 ms — the C7 16.7 ms two-highway gate and the HUD ≤1.0 ms/frame p95 gate are **perf gates, not ceiling rows**: they record "measurement pending" on the dev box and unblock on a real-GPU machine (D43 policy: gates never widened green).
- w4-round jank ceiling (D41): clock-sync round lands ~35 s after start_at under SwiftShader — w4-bot (headless, WS-only) is the DO-correctness gate; w4-round is the GPU smoke test.

## T12/T13/T28/T46 impact

| Task | Original (H1 GPU PC) | This run (dev box, WebGL on) |
| --- | --- | --- |
| T12 | BO3 + reconnect on GPU PC + 2nd machine | BO3 + reconnect on this box; software-WebGL ceiling applies — record pass/fail + D43 mitigation row where the gate is a perf gate |
| T13 | A1 clock-pair, C7, 1080p on GPU PC | 1080p run OK; A1/C7 record raw numbers + "ceiling: software WebGL" bucket (D43) |
| T28 | GPU skills + HUD e2e + HUD p95 | HUD p95 = "measurement pending on qualifying hardware" row; functional e2e runs headless (w4-bot class) |
| T46 | Final perf production build | C7 p95 gate = "measurement pending" (unblocks-on: a GPU machine); low-graphics tier ≥45 fps dev-box gate still runs |

**Decision:** T12/T13 run on this box with WebGL on; any perf-gate row that cannot pass under SwiftShader is recorded **ceiling-recorded** (D43 bucket: A1, w4-round, C10, C7, HUD-p95 — PERF gates only, never functional tests). If the operator later gets a real GPU PC, re-run the ceiling-bucket rows; the numbers are what unlock those rows.