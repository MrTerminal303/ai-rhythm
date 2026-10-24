import { expect, it } from "vitest";
import { roundSeedHex } from "./seed.js";

const SEED = "00112233445566778899aabbccddeeff";

it("is deterministic and lower-case hex", async () => {
  expect(await roundSeedHex(SEED, "r-1")).toMatch(/^[0-9a-f]{64}$/);
  expect(await roundSeedHex(SEED, "r-1")).toBe(await roundSeedHex(SEED, "r-1"));
});

it("pins the exact digest for one fixed input pair (W6 must not re-derive it)", async () => {
  expect(await roundSeedHex(SEED, "r-1")).toBe("2f3e5317c74468851b76d24587acb12db61a83a73ac7d8c49c721f42efc3c3ae");
});

it("different roundIds produce different seeds", async () => {
  expect(await roundSeedHex(SEED, "r-1")).not.toBe(await roundSeedHex(SEED, "r-2"));
});
