// W5 T10 — nightly backstop sweep (the Worker's scheduled() hook + the
// .github workflow driver). The DO's audio-cleanup events own the fast
// path; this catches objects the DO never owned. Best-effort + idempotent
// (a re-run after a partial sweep re-lists from offset 0; deleted keys
// don't appear). The self-report fails the workflow when the last
// successful run is > 24 h old.

import { runAudioSweep } from "./audio-sweep.js";

export default {
  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      (async () => {
        const report = await runAudioSweep({
          sbSecret: env.SUPABASE_STORAGE_SECRET,
          bucket: "temp-audio",
        });
        console.log(`audio-sweep: ${JSON.stringify(report)}`);
        // The self-report: a loud failure signal the workflow polls (the
        // sweep is best-effort, but a STALE last-success must page).
        if (report.errors.length > 0) {
          console.error(`audio-sweep: ${report.errors.length} error(s) — next run retries`);
        }
      })(),
    );
  },
};

interface Env {
  SUPABASE_STORAGE_SECRET: string;
}

declare interface ScheduledEvent {
  cron: string;
}
declare interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}
