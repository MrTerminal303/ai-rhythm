// W5 T10 — the nightly backstop sweep. Best-effort, NOT a scheduler: it
// lists the `temp-audio/` bucket for objects older than
// AUDIO_RETENTION_ABANDONED_MS (24 h) and deletes them, idempotently +
// paginated. The DO's own audio-cleanup events own the fast path; this
// catches objects the DO never owned (crash before the cleanup event was
// armed, an operator-rolled schema, a DO that never booted post-restart).
// The scheduled handler logs a best-effort run summary; external monitoring
// must be configured separately if a missed-cron alert is required.

import { AUDIO_RETENTION_ABANDONED_MS } from "@airhythm/shared";

// W5 T20b F1 — the production default. `storageBase` (env-driven since
// b9a12e0) overrides it; a local e2e points it at the stub on 8795.
const DEFAULT_STORAGE_BASE = "https://airhythm.supabase.co/storage/v1";

interface SweepOptions {
  sbSecret: string;
  bucket: "temp-audio";
  nowMs?: number;
  fetchImpl?: typeof fetch;
  /** W5 T20b F1 — the Supabase Storage base URL (env-driven; defaults to
   *  the production URL so prod is unchanged). */
  storageBase?: string;
}

function sweepStorageBase(a: SweepOptions): string {
  return a.storageBase ?? DEFAULT_STORAGE_BASE;
}

export interface SweepReport {
  scanned: number;
  deleted: number;
  errors: string[];
  oldestObjectAgeMs: number | null;
}

const PAGE_SIZE = 100;

export async function runAudioSweep(a: SweepOptions): Promise<SweepReport> {
  const nowMs = a.nowMs ?? Date.now();
  const cutoffMs = nowMs - AUDIO_RETENTION_ABANDONED_MS;
  const report: SweepReport = { scanned: 0, deleted: 0, errors: [], oldestObjectAgeMs: null };
  const f = a.fetchImpl ?? globalThis.fetch;
  const base = sweepStorageBase(a);
  const candidates: string[] = [];

  // Complete the read-only listing before deleting anything. Deleting from an
  // earlier page while advancing an offset can shift later objects left and
  // make the next offset skip objects in the same run.
  let offset = 0;
  for (;;) {
    const listRes = await f(
      `${base}/object/list/${a.bucket}?limit=${PAGE_SIZE}&offset=${offset}`,
      { method: "POST", headers: { apikey: a.sbSecret, "Content-Type": "application/json" }, body: "{}" },
    );
    if (!listRes.ok) {
      report.errors.push(`list HTTP ${listRes.status}`);
      break;
    }

    const page = (await listRes.json()) as { name: string; lastModified?: string }[];
    if (page.length === 0) break;

    for (const obj of page) {
      report.scanned += 1;
      const modifiedAtMs = typeof obj.lastModified === "string" ? Date.parse(obj.lastModified) : Number.NaN;
      if (!Number.isFinite(modifiedAtMs)) {
        // Missing/invalid age is not proof that an object is abandoned.
        // Keep it and surface the metadata problem for operator review.
        report.errors.push(`list object ${obj.name}: missing or invalid lastModified`);
        continue;
      }

      const ageMs = Math.max(0, nowMs - modifiedAtMs);
      report.oldestObjectAgeMs = report.oldestObjectAgeMs === null
        ? ageMs
        : Math.max(report.oldestObjectAgeMs, ageMs);
      if (modifiedAtMs < cutoffMs) candidates.push(obj.name);
    }

    offset += page.length;
    if (page.length < PAGE_SIZE) break;
  }

  // Only mutate the bucket after the offset-based listing is complete.
  for (const name of candidates) {
    const delRes = await f(
      `${base}/object/${a.bucket}/${name}`,
      { method: "DELETE", headers: { apikey: a.sbSecret } },
    );
    if (delRes.status === 404 || delRes.status === 200 || delRes.status === 202 || delRes.status === 204) {
      report.deleted += 1;
    } else {
      // A 401/403/429/5xx is NOT a success. Stop so the next cron can retry
      // the remaining candidates without turning an error into a deletion.
      report.errors.push(`delete ${name}: HTTP ${delRes.status}`);
      break;
    }
  }

  return report;
}
