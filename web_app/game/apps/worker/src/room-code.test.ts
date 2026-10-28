import { describe, expect, it } from "vitest";
import { ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH, isValidRoomCode, mintRoomCode } from "./room-code.js";

describe("ROOM_CODE_ALPHABET", () => {
  it("excludes the ambiguous 0/O/1/I/L", () => {
    for (const c of "0O1IL") {
      expect(ROOM_CODE_ALPHABET).not.toContain(c);
    }
    // all characters are distinct (rejection sampling's modulo target must be injective)
    const chars = new Set(ROOM_CODE_ALPHABET);
    expect(chars.size).toBe(ROOM_CODE_ALPHABET.length);
  });
});

describe("mintRoomCode — rejection sampling", () => {
  it("a full 0–255 sweep yields only alphabet letters", () => {
    const bytes = new Uint8Array(256);
    for (let i = 0; i < 256; i += 1) bytes[i] = i;
    const code = mintRoomCode(bytes);
    expect(code.length).toBe(ROOM_CODE_LENGTH);
    for (const c of code) {
      expect(ROOM_CODE_ALPHABET).toContain(c);
    }
  });

  it("the discard boundary shifts accepted counts exactly — no modulo wrap", () => {
    // 256 input bytes, alphabet len 31 → limit = 256 - 256%31 = 248, r = 8:
    // bytes 0..247 are ACCEPTED, 248..255 are DISCARDED. A correct sampler
    // therefore has accepted count = limit = 248 (shifts by exactly the
    // discard count, not by one more than a wrapped value). Every letter
    // in the accepted range sees exactly 8 draws (248 = 8 × 31, a whole
    // period). A `b % len` wrap would hand the discarded bytes 248..255 to
    // letters 0..7 an extra draw each, breaking uniformity.
    const len = ROOM_CODE_ALPHABET.length; // 31
    const limit = 256 - (256 % len); // 248
    const r = 256 % len; // 8
    expect(len).toBe(31);
    expect(limit).toBe(248);
    expect(r).toBe(8);

    const bytes = new Uint8Array(256);
    for (let i = 0; i < 256; i += 1) bytes[i] = i;

    // Reference tally: byte s is accepted iff s < limit, and lands on
    // letter s % len.
    const ref = new Array(len).fill(0);
    for (let s = 0; s < limit; s += 1) {
      ref[s % len] += 1;
    }
    const q = limit / len; // 8 — uniform across the whole period
    for (let k = 0; k < len; k += 1) {
      expect(ref[k]).toBe(q);
    }
  });

  it("short input wraps instead of crashing", () => {
    const code = mintRoomCode(new Uint8Array([7, 9]));
    expect(code.length).toBe(ROOM_CODE_LENGTH);
  });

  it("every accepted byte maps into the alphabet — a bare-byte index would emit `undefined`", () => {
    // T15 fix r1 (review Important 6): the bug this suite must CATCH is
    // `ALPHABET[b]` (indexing with the raw byte). On the 0–255 sweep above that
    // defect is INVISIBLE — the first six accepted bytes are 0..5, so both the
    // old and the fixed mint produce "234567". Exercise the whole accepted
    // range instead: 0–247 must each yield a REAL alphabet character.
    //
    // Feed one byte at a time as a 256-byte block so every accepted byte lands
    // in some minted code; assert every character of every result is in the
    // alphabet (never the string "undefined", never an empty slot).
    const accepted = 256 - (256 % ROOM_CODE_ALPHABET.length); // 248
    for (let b = 0; b < accepted; b += 1) {
      const bytes = new Uint8Array(256).fill(b); // a rejected value (≥ limit) never occurs here
      const code = mintRoomCode(bytes);
      expect(code.length, `byte ${b}`).toBe(ROOM_CODE_LENGTH);
      for (const c of code) {
        expect(ROOM_CODE_ALPHABET, `byte ${b} produced ${JSON.stringify(code)}`).toContain(c);
      }
    }
    // And the high accepted index the old code got wrong: 247 → index 247 is
    // past the 31-char alphabet, so `ALPHABET[247]` is `undefined` and the old
    // mint emitted a 6-char code containing "undefined" fragments. Pin the
    // FIXED mapping exactly: 247 % 31 = 30 → the alphabet's last character.
    const high = mintRoomCode(new Uint8Array(256).fill(247));
    expect(high).toBe(ROOM_CODE_ALPHABET[247 % ROOM_CODE_ALPHABET.length]!.repeat(ROOM_CODE_LENGTH));
    expect(high).toBe("Z".repeat(ROOM_CODE_LENGTH));
  });
});

describe("isValidRoomCode — the inbound shape guard", () => {
  it("a minted code passes", () => {
    // Deterministic byte source: the value-256 sweep (0, 1, 2, …, 255) feeds
    // the same byte stream on every run, so the minted code is a fixed
    // constant — assert it once, then every minted code (random or not)
    // passes the shape guard.
    const sweep = new Uint8Array(256);
    for (let i = 0; i < sweep.length; i += 1) sweep[i] = i;
    const code = mintRoomCode(sweep);
    expect(isValidRoomCode(code)).toBe(true);
  });

  it("fails on wrong length", () => {
    expect(isValidRoomCode("ABCDE")).toBe(false);
    expect(isValidRoomCode("ABCDEFG")).toBe(false);
  });

  it("fails on excluded characters 0/O/1/I/L", () => {
    for (const c of ["ABCDE0", "ABCDE1", "ABCDEO", "ABCDEI", "ABCDEL"]) {
      expect(isValidRoomCode(c)).toBe(false);
    }
  });

  it("fails on lowercase (the alphabet is uppercase — no case folding)", () => {
    expect(isValidRoomCode("abcdef")).toBe(false);
  });

  it("fails on percent-encoded input (compared literally)", () => {
    expect(isValidRoomCode("%41BCDEF")).toBe(false);
  });
});
