"use client";

import { useEffect, useRef } from "react";

export type LaneTouchHandler = (lane: number, timeStampMs: number) => void;

export interface MobileLaneControlsProps {
  activeLanes: readonly number[];
  disabled?: boolean;
  onLaneDown: LaneTouchHandler;
  onLaneUp: LaneTouchHandler;
}

const LANE_ACCENTS = ["#5ce1e6", "#9b8cff", "#ff5c93", "#ffc857"] as const;
const LANE_NAMES = ["LEFT", "MID-L", "MID-R", "RIGHT"] as const;
const LANE_ARIA_NAMES = ["LEFT", "CENTER LEFT", "CENTER RIGHT", "RIGHT"] as const;

/**
 * Four large multi-touch pads for phone gameplay. Pointer capture keeps a hold
 * alive when a finger drifts outside its pad; pointercancel/lostcapture are
 * treated as releases so a hold can never remain stuck after the browser takes
 * over a gesture. The parent owns judgement/audio-clock conversion.
 */
export function MobileLaneControls({
  activeLanes,
  disabled = false,
  onLaneDown,
  onLaneUp,
}: MobileLaneControlsProps): React.JSX.Element {
  const pointers = useRef(new Map<number, number>());
  const laneOwners = useRef(new Map<number, number>());
  const callbacks = useRef({ onLaneDown, onLaneUp });
  callbacks.current = { onLaneDown, onLaneUp };

  const finishPointer = (pointerId: number, timeStampMs: number): void => {
    const lane = pointers.current.get(pointerId);
    if (lane === undefined) return;
    pointers.current.delete(pointerId);
    if (laneOwners.current.get(lane) === pointerId) laneOwners.current.delete(lane);
    callbacks.current.onLaneUp(lane, timeStampMs);
  };

  useEffect(() => () => {
    // Navigation/unmount safety: release every pointer still owned by this pad.
    const now = typeof performance !== "undefined" ? performance.now() : 0;
    for (const lane of pointers.current.values()) callbacks.current.onLaneUp(lane, now);
    pointers.current.clear();
    laneOwners.current.clear();
  }, []);

  return (
    <section className="mobile-lane-dock" aria-label="Touch gameplay controls" data-testid="mobile-lane-dock">
      <div className="mobile-lane-dock__meta" aria-hidden="true">
        <span>TOUCH / HOLD</span>
        <span>4-LANE INPUT</span>
      </div>
      <div className="mobile-lane-dock__pads">
        {LANE_ACCENTS.map((accent, lane) => {
          const active = activeLanes.includes(lane);
          return (
            <button
              key={lane}
              type="button"
              className={`mobile-lane-pad${active ? " is-active" : ""}`}
              data-testid={`mobile-lane-${lane}`}
              data-lane={lane}
              aria-label={`Lane ${lane + 1}, ${LANE_ARIA_NAMES[lane]}; touch and hold`}
              aria-pressed={active}
              aria-disabled={disabled}
              disabled={disabled}
              style={{ "--lane-accent": accent } as React.CSSProperties}
              onContextMenu={(event) => event.preventDefault()}
              onPointerDown={(event) => {
                event.preventDefault();
                if (disabled || pointers.current.has(event.pointerId) || laneOwners.current.has(lane)) return;
                pointers.current.set(event.pointerId, lane);
                laneOwners.current.set(lane, event.pointerId);
                try {
                  event.currentTarget.setPointerCapture(event.pointerId);
                } catch {
                  // Some test/browser implementations do not expose pointer capture.
                }
                callbacks.current.onLaneDown(lane, event.timeStamp);
              }}
              onPointerUp={(event) => {
                event.preventDefault();
                finishPointer(event.pointerId, event.timeStamp);
              }}
              onPointerCancel={(event) => finishPointer(event.pointerId, event.timeStamp)}
              onLostPointerCapture={(event) => finishPointer(event.pointerId, event.timeStamp)}
            >
              <span className="mobile-lane-pad__index">0{lane + 1}</span>
              <span className="mobile-lane-pad__name">{LANE_NAMES[lane]}</span>
              <span className="mobile-lane-pad__bar" aria-hidden="true" />
            </button>
          );
        })}
      </div>
    </section>
  );
}
