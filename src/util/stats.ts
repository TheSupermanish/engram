/**
 * Small, dependency-free statistics helpers for the eval harnesses.
 *
 * The cognitive (LoCoMo-Plus) deltas (~+2.5pt) are SMALLER than the documented LLM-judge
 * run-to-run noise (~2.6pt), so a bare point estimate is not falsifiable. `bootstrapCI` puts a
 * confidence interval on a paired delta; if the interval spans 0 the delta is indistinguishable
 * from noise. Deterministic (seeded mulberry32) so a given input+seed always yields the same CI —
 * this is what makes the number reproducible and offline-testable.
 */

/** Deterministic PRNG (mulberry32). Same seed → same stream. Avoids Math.random for reproducibility. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface CI {
  mean: number;
  lo: number;
  hi: number;
  /** true when the 95% interval does NOT include 0 → delta is distinguishable from noise. */
  significant: boolean;
}

/**
 * Percentile bootstrap 95% CI over the mean of `xs` (typically a per-case paired delta array,
 * e.g. jOn - jOff). Resamples with replacement `B` times using a seeded PRNG.
 */
export function bootstrapCI(xs: number[], B = 2000, seed = 12345): CI {
  const n = xs.length;
  if (n === 0) return { mean: 0, lo: 0, hi: 0, significant: false };
  const mean = xs.reduce((s, v) => s + v, 0) / n;
  const rng = mulberry32(seed);
  const means: number[] = new Array(B);
  for (let b = 0; b < B; b++) {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += xs[Math.floor(rng() * n)] ?? 0;
    means[b] = sum / n;
  }
  means.sort((a, b) => a - b);
  const lo = means[Math.floor(0.025 * B)] ?? means[0]!;
  const hi = means[Math.ceil(0.975 * B) - 1] ?? means[B - 1]!;
  return { mean, lo, hi, significant: lo > 0 || hi < 0 };
}
