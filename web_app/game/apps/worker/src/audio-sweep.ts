// W5 T10 — the nightly backstop sweep. Best-effort, NOT a scheduler: it
// lists the `temp-audio/` bucket for objects older than
// AUDIO_RETENTION_ABANDONED_MS (24 h) and deletes them, idempotently +
// paginated. The DO's own audio-cleanup events own the fast path; this
// catches objects the DO never owned (crash before the cleanup event was
// armed, an operator-rolled schema, a DO that never booted post-restart).
// The self-report fails loudly when a run is > 24 h old (the cron missed).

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

  let offset = 0;
  // Pagination: the Storage LIST API's `offset` cursor (idempotent — a
  // re-run after a partial sweep re-lists from 0, and already-deleted
  // keys simply don't appear).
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
      const ageMs = obj.lastModified !== undefined ? nowMs - new Date(obj.lastModified).getTime() : null;
      if (ageMs !== null && report.oldestObjectAgeMs === null) report.oldestObjectAgeMs = ageMs;
      if (ageMs !== null && ageMs < AUDIO_RETENTION_ABANDONED_MS) continue; // still young
      const delRes = await f(
        `${base}/object/${a.bucket}/${obj.name}`,
        { method: "DELETE", headers: { apikey: a.sbSecret } },
      );
      if (delRes.status === 404 || delRes.status === 200 || delRes.status === 202 || delRes.status === 204) {
        report.deleted += 1;
      } else {
        // A 401/403/429/5xx is NOT a success (the G2/P1-6 R10 classifier):
        // report + stop the page, let the next run retry.
        report.errors.push(`delete ${obj.name}: HTTP ${delRes.status}`);
        return report;
      }
    }
    offset += PAGE_SIZE;
    if (page.length < PAGE_SIZE) break;
  }
  void cutoffMs;
  return report;
}
