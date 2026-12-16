// @vitest-environment jsdom
// W5 T11 — the PickPanel: turn-based picking (three working tabs + the
// DISABLED YouTube W10 tab), the watcher view ("Player is choosing…" + the
// shared progress bar), and the P1-6 R29 trust boundary: the `onPick`
// argument is the UNTRUSTED browser input (PickSelectionInput) and must
// contain NO selectionId, NO content hashes, NO upload objectKey, NO
// verified metadata — only the source keys the four schema variants allow.
//
// No jest-dom in this workspace: assertions read the DOM nodes directly
// (same discipline as terminal-notice.test.tsx). `toBeDisabled`/
// `toBeEnabled` semantics = the `disabled` property on the tab button.

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import { PickPanel, type PickPanelProps } from "./pick-panel.js";
import type { PickSelectionInput } from "@airhythm/shared";

// No automatic cleanup in this workspace's vitest config — unmount each render
// (same discipline as the page tests' explicit cleanup) so the shared document
// body never carries the previous render's tabs into the next query.
afterEach(() => cleanup());

function pickerProps(over: Partial<PickPanelProps> = {}): PickPanelProps {
  return {
    pickerSlot: "p1",
    mySlot: "p1",
    deadlineMs: null,
    remainingMs: null,
    pickDeadlineRemainingMs: null,
    onPick: vi.fn(),
    onProgress: vi.fn(),
    opponentProgress: null,
    ...over,
  };
}

// ---------------------------------------------------------------------------
// The three working tabs + the DISABLED YouTube (W10) tab
// ---------------------------------------------------------------------------
describe("PickPanel tabs", () => {
  it("the picker sees three working tabs and a DISABLED YouTube tab labelled W10", () => {
    render(<PickPanel {...pickerProps()} />);
    expect((screen.getByRole("tab", { name: /Upload audio/ }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole("tab", { name: /Upload beatmap/ }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole("tab", { name: /Pool/ }) as HTMLButtonElement).disabled).toBe(false);
    const yt = screen.getByRole("tab", { name: /YouTube/ }) as HTMLButtonElement;
    expect(yt.disabled).toBe(true);
    expect(yt.textContent).toContain("W10");
  });
});

// ---------------------------------------------------------------------------
// The watcher view: the non-picker sees "Player is choosing…" + the shared
// progress bar, and NO tabs
// ---------------------------------------------------------------------------
describe("PickPanel watcher view", () => {
  it("the non-picker sees 'Player is choosing…' and no tabs", () => {
    render(<PickPanel {...pickerProps({ mySlot: "p2", pickerSlot: "p1", opponentProgress: 40 })} />);
    expect(screen.getByText(/Player is choosing/)).toBeTruthy();
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
  });

  it("the non-host picker (p2) sees the picker view when pickerSlot === mySlot (BO3 round 2)", () => {
    // W5 T11 fix round 1 — the host-gate inversion: the picker renders when
    // pickerSlot === mySlot (the SERVER's truth), NOT when mySlot === p1.
    // In BO3/BO5 round 2 the DO alternates picker_slot to p2, so p2 (the
    // non-host) must see the picker, not a watcher.
    render(<PickPanel {...pickerProps({ mySlot: "p2", pickerSlot: "p2" })} />);
    expect(screen.getByRole("tab", { name: /Upload audio/ })).toBeTruthy();
    expect(screen.queryByText(/Player is choosing/)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// P1-6 R29 — the emitted picker value: the `onPick` argument carries ONLY the
// source keys the four pickSelectionInputSchema variants allow (NO
// selectionId, NO content hashes, NO upload objectKey, NO verified
// metadata).
// ---------------------------------------------------------------------------
describe("PickPanel trust boundary (P1-6 R29)", () => {
  it("pool tab: onPick emits the poolPool input shape with no trusted fields", () => {
    const onPick = vi.fn();
    const { unmount } = render(<PickPanel {...pickerProps({ onPick })} />);
    fireEvent.click(screen.getByRole("tab", { name: /Pool/ }));
    fireEvent.click(screen.getByTestId("pick-pool-short"));
    expect(onPick).toHaveBeenCalledTimes(1);
    const input = onPick.mock.calls[0]![0] as PickSelectionInput;
    expect(input).toEqual({
      audioSource: "pool",
      poolAudioKey: "short",
      beatmapSource: "pool",
      poolBeatmapKey: "short",
    });
    expect("selectionId" in input).toBe(false);
    expect("audioContentHash" in input).toBe(false);
    expect("beatmapContentHash" in input).toBe(false);
    expect("audioObjectKey" in input).toBe(false);
    unmount();
  });

  it("upload-audio tab: onPick emits the uploadPool input shape (uploadId only)", () => {
    const onPick = vi.fn();
    const { unmount } = render(
      <PickPanel
        {...pickerProps({ onPick, uploadedAudio: { uploadId: "up-1", ext: "mp3" } })}
      />,
    );
    fireEvent.click(screen.getByRole("tab", { name: /Upload audio/ }));
    fireEvent.click(screen.getByTestId("pick-submit"));
    expect(onPick).toHaveBeenCalledTimes(1);
    const input = onPick.mock.calls[0]![0] as PickSelectionInput;
    expect(input).toEqual({
      audioSource: "upload",
      uploadId: "up-1",
      beatmapSource: "pool",
      poolBeatmapKey: "short",
    });
    expect("objectKey" in input).toBe(false);
    expect("audioMetadata" in input).toBe(false);
    expect("audioContentHash" in input).toBe(false);
    unmount();
  });

  it("the pick submit is disabled with no uploaded audio + no selectionId", () => {
    render(<PickPanel {...pickerProps()} />);
    fireEvent.click(screen.getByRole("tab", { name: /Upload audio/ }));
    expect((screen.getByTestId("pick-submit") as HTMLButtonElement).disabled).toBe(true);
  });

  it("upload-beatmap tab: submit emits the import variant with beatmapInline + progress(decode,100)", () => {
    const onPick = vi.fn();
    const onProgress = vi.fn();
    const { unmount } = render(
      <PickPanel {...pickerProps({ onPick, onProgress })} />,
    );
    fireEvent.click(screen.getByRole("tab", { name: /Upload beatmap/ }));
    const file = screen.getByTestId("pick-upload-beatmap-file") as HTMLInputElement;
    // Simulate a .osu file read into beatmapInline.
    const fakeFile = new File(["[Events]\n150,100,100,0,0"], "chart.osu", { type: "text/plain" });
    fireEvent.change(file, { target: { files: [fakeFile] } });
    // Wait for the async f.text() to settle.
    return new Promise<void>((resolve) =>
      setTimeout(() => {
        const btn = screen.getByTestId("pick-upload-beatmap-submit") as HTMLButtonElement;
        expect(btn.disabled).toBe(false);
        fireEvent.click(btn);
        expect(onPick).toHaveBeenCalledTimes(1);
        const input = onPick.mock.calls[0]![0] as PickSelectionInput;
        expect(input).toMatchObject({
          audioSource: "pool",
          poolAudioKey: "short",
          beatmapSource: "import",
          beatmapInline: "[Events]\n150,100,100,0,0",
        });
        expect("selectionId" in input).toBe(false);
        expect("audioContentHash" in input).toBe(false);
        expect(onProgress).toHaveBeenCalledWith("decode", 100);
        unmount();
        resolve();
      }, 10),
    );
  });

  it("onProgress is forwarded for upload stages only (the shared progress relay)", () => {
    const onProgress = vi.fn();
    const { unmount } = render(
      <PickPanel
        {...pickerProps({ onProgress, uploadedAudio: { uploadId: "up-1", ext: "webm" }, uploading: true })}
      />,
    );
    fireEvent.click(screen.getByRole("tab", { name: /Upload audio/ }));
    // Item 5 — the upload-progress track is full width; the fill (the inner
    // element) rides at 40%. The outer bar keeps w-full (the "track w-full +
    // inner 40%" spec), so the width assertion targets the fill now.
    const fill = (screen.getByTestId("pick-upload-progress") as HTMLElement).firstElementChild as HTMLElement;
    expect(fill.style.width).toBe("40%");
    unmount();
  });
});

// ---------------------------------------------------------------------------
// W5 T20b F3 — the PREPARING-phase re-pick guard: the Pool tab is HIDDEN when
// the room is in PREPARING (a committed selection is already active; a fresh
// pool-pool click is refused by the DO's `handlePick` phase guard with
// `stale_selection`). The re-pick path is the upload-audio tab's `submitPick`
// + the upload-beatmap tab's submit (NOT a fresh pool-pool click).
// ---------------------------------------------------------------------------
describe("PickPanel PREPARING-phase re-pick guard (W5 T20b F3)", () => {
  it("the Pool tab is HIDDEN when phase === PREPARING (a committed selection is active)", () => {
    // The whole Dialog unmounts when the room leaves PICKING/PICKING_FINAL, so
    // the Pool tab is among the tabs that are NOT rendered (the picker's
    // re-pick path — the upload-audio tab's submit + the upload-beatmap tab's
    // submit — lives in the pick-panel, which is closed once the pick is
    // committed; re-picks happen on /play, not in the lobby).
    const { unmount } = render(
      <PickPanel {...pickerProps({ onPick: vi.fn(), phase: "PREPARING" })} />,
    );
    expect(screen.queryByRole("tab", { name: /Pool/ })).toBeNull();
    // The other tabs are NOT rendered either (the whole panel is unmounted).
    expect(screen.queryByRole("tab", { name: /Upload audio/ })).toBeNull();
    expect(screen.queryByRole("tab", { name: /Upload beatmap/ })).toBeNull();
    unmount();
  });

  it("the Pool tab is VISIBLE when phase === PICKING (the initial pick)", () => {
    const { unmount } = render(
      <PickPanel {...pickerProps({ onPick: vi.fn(), phase: "PICKING" })} />,
    );
    expect(screen.getByRole("tab", { name: /Pool/ })).toBeTruthy();
    unmount();
  });

  it("the Pool tab is VISIBLE when phase is absent (the default)", () => {
    const { unmount } = render(<PickPanel {...pickerProps({ onPick: vi.fn() })} />);
    expect(screen.getByRole("tab", { name: /Pool/ })).toBeTruthy();
    unmount();
  });

  it("the whole pick-panel Dialog UNMOUNTS when phase === PREPARING (the modal must not block room-ready)", () => {
    // W5 F3 modal-block fix: the DO retains pickerSlot into PREPARING, so the
    // room page keeps the panel mounted — its full-viewport `aria-modal`
    // overlay intercepts pointer events on the sibling `room-ready` button
    // (Playwright: "intercepts pointer events"). Once past PICKING the pick
    // surface is closed: no `role="dialog"`, no `pick-panel` testid at all,
    // so a sibling Ready click can land.
    const { unmount } = render(
      <PickPanel {...pickerProps({ onPick: vi.fn(), phase: "PREPARING" })} />,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByTestId("pick-panel")).toBeNull();
    // The picker tabs are gone too (the upload-audio/beatmap re-pick surface is
    // closed once the pick is committed).
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
    unmount();
  });

  it("the pick-panel Dialog STAYS mounted for the picker when phase === PICKING_FINAL", () => {
    const { unmount } = render(
      <PickPanel {...pickerProps({ onPick: vi.fn(), phase: "PICKING_FINAL" })} />,
    );
    expect(screen.getByTestId("pick-panel")).toBeTruthy();
    unmount();
  });
});

// ---------------------------------------------------------------------------
// The deadline readout (W5 T11 fix round 3): the picker's PICK-phase readout
// is the DO's `pickDeadlineMs` through the ClockAnchor
// (`pickDeadlineRemainingMs`), NOT `remainingMs` (which reads `startAt` and is
// null until the round ACTIVATES — so the pick countdown never rendered in the
// room phase). Seconds, clamped; hidden when null. The watcher sees the SAME
// read-only readout.
// ---------------------------------------------------------------------------
describe("PickPanel deadline", () => {
  it("renders the picker's remaining-seconds readout from pickDeadlineRemainingMs", () => {
    const { unmount } = render(<PickPanel {...pickerProps({ pickDeadlineRemainingMs: 85_000 })} />);
    expect(screen.getByTestId("pick-deadline").textContent).toBe("85");
    unmount();
  });

  it("renders the watcher's read-only readout from pickDeadlineRemainingMs", () => {
    const { unmount } = render(
      <PickPanel {...pickerProps({ mySlot: "p2", pickDeadlineRemainingMs: 85_000 })} />,
    );
    expect(screen.getByTestId("pick-deadline").textContent).toBe("85");
    unmount();
  });

  it("hides the readout while pickDeadlineRemainingMs is null (unanchored)", () => {
    render(<PickPanel {...pickerProps({ pickDeadlineRemainingMs: null })} />);
    expect(screen.queryByTestId("pick-deadline")).toBeNull();
  });
});
