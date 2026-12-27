"use client";

// W5 T2 — the terminal notice a room-connection fatal error leaves the user on.
// A fatal code (FATAL_ERROR_CODES: `hash_mismatch`, `room_full`) means the
// connection is over — the socket was closed by the DO. The notice is the
// page's terminal state: no retry path, one action ("Leave room").

import type { ErrorCode } from "@airhythm/shared";

export interface TerminalNoticeProps {
  code: ErrorCode;
  onLeave?: () => void;
}

// Exact copy (W5 brief): one line per fatal code.
const COPY: Record<ErrorCode, string> = {
  unknown_type: "",
  bad_batch: "",
  seq_conflict: "",
  stale_seq: "",
  seq_gap: "",
  not_host: "",
  no_selection: "",
  stale_selection: "",
  round_closed: "",
  not_owner: "",
  wrong_phase: "",
  hash_mismatch: "The song data did not match. Leave and rejoin.",
  room_full: "This room is full.",
};

export function TerminalNotice({ code, onLeave }: TerminalNoticeProps) {
  return (
    <div
      role="alert"
      data-testid="terminal-notice"
      className="flex flex-col items-center gap-4 db-hud-panel db-chamfer p-6"
      style={{ borderTopColor: "var(--judge-miss)", borderTopWidth: "3px" }}
    >
      <p data-testid="terminal-notice-copy" style={{ color: "var(--text)" }}>
        {COPY[code] ?? "Something went wrong."}
      </p>
      <button
        type="button"
        data-testid="terminal-notice-leave"
        onClick={onLeave}
        className="db-chamfer-sm border px-6 py-3 text-sm"
        style={{ borderColor: "var(--line)", background: "var(--surface)", color: "var(--text-dim)" }}
      >
        Leave room
      </button>
    </div>
  );
}
