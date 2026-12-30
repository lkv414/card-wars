// Seeded PRNG port (docs/STRUCTURE.md: RNG through a port, seed lives in match state).
// sfc32 — 128-bit state, period > 2^128, fast pure integer arithmetic, fully deterministic.

export interface RngState {
  s: number;
  b?: number;
  c?: number;
  d?: number;
}

function splitMix32(state: { x: number }): number {
  state.x = (state.x + 0x9e3779b9) >>> 0;
  let z = state.x;
  z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
  z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
  return (z ^ (z >>> 16)) >>> 0;
}

function hydrateIfNeeded(state: RngState): void {
  if (state.b !== undefined && state.c !== undefined && state.d !== undefined) return;
  const sm = { x: state.s >>> 0 };
  state.s = splitMix32(sm);
  state.b = splitMix32(sm);
  state.c = splitMix32(sm);
  state.d = splitMix32(sm);
  for (let i = 0; i < 12; i++) {
    stepSfc32(state);
  }
}

function stepSfc32(state: RngState): number {
  const a = state.s >>> 0;
  const b = state.b! >>> 0;
  const c = state.c! >>> 0;
  const d = state.d! >>> 0;
  const t = (a + b + d) >>> 0;
  state.d = (d + 1) >>> 0;
  state.s = (b ^ (b >>> 9)) >>> 0;
  state.b = (c + (c << 3)) >>> 0;
  state.c = (((c << 21) | (c >>> 11)) + t) >>> 0;
  return t;
}

export function createRngState(
  seed: number,
  extraEntropy?: readonly [number, number, number],
): RngState {
  let state: RngState;
  if (extraEntropy) {
    state = {
      s: seed >>> 0,
      b: extraEntropy[0] >>> 0,
      c: extraEntropy[1] >>> 0,
      d: extraEntropy[2] >>> 0,
    };
  } else {
    const sm = { x: seed >>> 0 };
    state = {
      s: splitMix32(sm),
      b: splitMix32(sm),
      c: splitMix32(sm),
      d: splitMix32(sm),
    };
  }
  for (let i = 0; i < 16; i++) {
    stepSfc32(state);
  }
  return state;
}

export function rngUint32(state: RngState): number {
  hydrateIfNeeded(state);
  return stepSfc32(state);
}

export function rngNext(state: RngState): number {
  return rngUint32(state) / 4294967296;
}

/** Unbiased uniform integer in [0, maxExclusive) using rejection sampling. */
export function rngInt(state: RngState, maxExclusive: number): number {
  if (maxExclusive <= 1) return 0;
  const limit = Math.floor(0x100000000 / maxExclusive) * maxExclusive;
  let u = rngUint32(state);
  while (u >= limit) {
    u = rngUint32(state);
  }
  return u % maxExclusive;
}

/** Fisher-Yates on a copy; the input array is not modified. */
export function shuffle<T>(state: RngState, items: readonly T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = rngInt(state, i + 1);
    const a = out[i]!;
    const b = out[j]!;
    out[i] = b;
    out[j] = a;
  }
  return out;
}

export function pickRandom<T>(state: RngState, items: readonly T[]): T | undefined {
  if (items.length === 0) return undefined;
  return items[rngInt(state, items.length)];
}
