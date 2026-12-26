/** Responsive geometry shared by the Pixi renderer and its browser diagnostics. */
export interface LaneLayout {
  x: number;
  width: number;
  laneWidth: number;
}

export interface DualLaneLayout {
  opponent: LaneLayout;
  own: LaneLayout;
  gap: number;
}

/** Keep this media rule in sync with the mobile UI CSS breakpoint. */
export function usesMobilePlayLayout(viewportWidth: number, coarsePointer: boolean): boolean {
  return viewportWidth <= 760 || (coarsePointer && viewportWidth <= 900);
}

export function soloLaneLayout(viewportWidth: number, mobile: boolean): LaneLayout {
  const width = mobile ? viewportWidth * 0.88 : Math.min(480, viewportWidth * 0.4);
  return { x: (viewportWidth - width) / 2, width, laneWidth: width / 4 };
}

export function dualLaneLayout(viewportWidth: number, mobile: boolean): DualLaneLayout {
  const paneWidth = viewportWidth * (mobile ? 0.42 : 0.3);
  const gap = viewportWidth * (mobile ? 0.06 : 0.08);
  const pairX = (viewportWidth - (2 * paneWidth + gap)) / 2;
  const laneWidth = paneWidth / 4;
  return {
    opponent: { x: pairX, width: paneWidth, laneWidth },
    own: { x: pairX + paneWidth + gap, width: paneWidth, laneWidth },
    gap,
  };
}
