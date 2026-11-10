// W5 T3: the single source of truth for the ping/pong clock-sync sample
// count. `RoomConnection.syncClock` sends exactly this many pings per
// round and collects the same number of pongs; `e2e/w4-clock.spec.ts`
// asserts on it. All literal 8s in the pong path reference this export.

export const CLOCK_PING_SAMPLES = 8;
