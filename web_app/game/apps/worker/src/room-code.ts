// W4 T5 — room code: 6 chars from an unambiguous uppercase alphabet (no 0/O/1/I/L).
// The code is the Durable Object's identity, so `isValidRoomCode` is a SHAPE guard
// only: no DB access, no DO lookup. The DB reservation (single insert) remains the
// collision authority — minting is never check-then-create.

export const ROOM_CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const ROOM_CODE_LENGTH = 6;

/**
 * Mint `ROOM_CODE_LENGTH` characters from `bytes` via REJECTION SAMPLING.
 * The accepted range is `b < 256 - (256 % alphabetLen)` (248 for this
 * 31-letter alphabet), so the surviving byte space is an exact multiple of
 * the alphabet length and `b % alphabetLen` maps it UNIFORMLY — the mod is
 * safe only BECAUSE of the rejection, never on the raw byte. (Indexing with
 * the bare byte, as this once did, reads past the 31-char alphabet for most
 * inputs and yields `undefined`, which `isValidRoomCode` then rejects.)
 * The caller must feed at least `ROOM_CODE_LENGTH` bytes (production passes
 * `crypto.getRandomValues(new Uint8Array(64))`); fewer bytes still yield a
 * full code by wrapping the input, which is the documented caller-side
 * floor, not a quality guarantee.
 */
export function mintRoomCode(bytes: Uint8Array): string {
  const limit = 256 - (256 % ROOM_CODE_ALPHABET.length);
  let out = "";
  let i = 0;
  while (out.length < ROOM_CODE_LENGTH) {
    const b = bytes[i % bytes.length]!; // noUncheckedIndexedAccess; the wrap + the documented caller floor (≥ 6 bytes, production 64) keep this defined
    i += 1;
    if (b < limit) out += ROOM_CODE_ALPHABET[b % ROOM_CODE_ALPHABET.length]!;
  }
  return out;
}

/**
 * The inbound guard. Exactly `ROOM_CODE_LENGTH` chars, each drawn from
 * `ROOM_CODE_ALPHABET`, compared case-SENSITIVELY (the alphabet is uppercase
 * only — no folding, so "abcdef" is rejected, not normalized).
 */
export function isValidRoomCode(code: string): boolean {
  if (code.length !== ROOM_CODE_LENGTH) return false;
  for (let i = 0; i < code.length; i += 1) {
    if (!ROOM_CODE_ALPHABET.includes(code[i]!)) return false;
  }
  return true;
}
